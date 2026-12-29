import { useEffect, useRef, useState } from 'react'
import { redactPrivate, type CallableTool } from '@astelume/core-sdk'
import type { MountedTool, FolderMount } from '@astelume/platform-bridge'
import { useShell } from '../context'

export type ToolChoice = MountedTool & { server: string }
// Neither a server hint alone nor a name alone grants automatic execution.
const readNames = new Set([
  'read_file',
  'read_text_file',
  'list_directory',
  'list_files',
  'get_file_info',
  'search_docs',
  'lookup_documentation',
  'list_resources',
])
export const isReadOnly = (tool: MountedTool) => tool.readOnly === true && readNames.has(tool.name)
type Approval = {
  id: string
  conversation: string
  tool: ToolChoice
  args: string
  decide: (allow: boolean) => void
}
export function useTools(scope: string, conversation: string, project?: string) {
  const { gateway, adapter } = useShell()
  const service = adapter.capabilities.mcp.service
  const [mounts, setMounts] = useState<Record<string, ToolChoice[]>>({})
  const [pending, setPending] = useState<Approval[]>([])
  const [workspace, setWorkspace] = useState<{ conversation: string; source?: string }>()
  useEffect(() => setWorkspace(undefined), [conversation, scope])
  const [folders, setFolders] = useState<Record<string, FolderMount>>({})
  const lifetime = useRef(0)
  const revoked = useRef(new Set<string>())
  const approvals = useRef(new Set<Approval>())
  const current = useRef({ mounts, folders })
  current.current = { mounts, folders }
  useEffect(() => {
    revoked.current.clear()
    setMounts({})
    setFolders({})
    setPending([])
    return () => {
      lifetime.current++
      for (const a of approvals.current) a.decide(false)
      for (const [id, tools] of Object.entries(current.current.mounts))
        for (const t of tools) void service?.allow(id, t.handle, false).catch(() => {})
      for (const f of Object.values(current.current.folders))
        void adapter.desktop?.folders?.release(f.id).catch(() => {})
    }
  }, [scope, adapter, service])
  function detach(key: string) {
    revoked.current.add(key)
    for (const a of approvals.current) if (a.conversation === key) a.decide(false)
    for (const t of current.current.mounts[key] ?? [])
      void service?.allow(key, t.handle, false).catch(() => {})
    const folder = current.current.folders[key]
    if (folder) void adapter.desktop?.folders?.release(folder.id).catch(() => {})
    setMounts((old) => {
      const next = { ...old }
      delete next[key]
      return next
    })
    setFolders((old) => {
      const next = { ...old }
      delete next[key]
      return next
    })
  }
  const choices = mounts[conversation] ?? []
  async function mount(tool: ToolChoice, enabled: boolean) {
    if (!service) throw new Error()
    if (enabled && (choices.length >= 32 || choices.some((c) => c.name === tool.name)))
      throw new Error('工具名称重复或超过 32 个，请先解除同名工具')
    const token = lifetime.current
    await service.allow(conversation, tool.handle, enabled)
    if (token !== lifetime.current || revoked.current.has(conversation)) {
      if (enabled) await service.allow(conversation, tool.handle, false)
      return
    }
    setMounts((old) => ({
      ...old,
      [conversation]: enabled
        ? [...(old[conversation] ?? []), tool]
        : (old[conversation] ?? []).filter((t) => t.handle !== tool.handle),
    }))
  }
  function approval(tool: ToolChoice, args: string, signal?: AbortSignal) {
    return new Promise<boolean>((resolve) => {
      const id = crypto.randomUUID()
      const card = { id, conversation, tool, args, decide }
      let settled = false
      const abort = () => decide(false)
      const timeout = setTimeout(abort, 240000)
      function decide(allow: boolean) {
        if (settled) return
        settled = true
        approvals.current.delete(card)
        clearTimeout(timeout)
        signal?.removeEventListener('abort', abort)
        setPending((old) => old.filter((p) => p.id !== id))
        resolve(allow && !signal?.aborted)
      }
      signal?.addEventListener('abort', abort, { once: true })
      if (signal?.aborted || revoked.current.has(conversation)) abort()
      else {
        approvals.current.add(card)
        setPending((old) => [...old, card])
      }
    })
  }
  function definitions(): CallableTool[] {
    if (!service || gateway.demo) return []
    const epoch = lifetime.current
    const granted = (t: ToolChoice) =>
      epoch === lifetime.current &&
      !revoked.current.has(conversation) &&
      current.current.mounts[conversation]?.some((c) => c.handle === t.handle)
    return choices.map((t) => ({
      name: t.name,
      parameters: t.inputSchema,
      description: t.description,
      execute: async (args, signal) => {
        const denied = { failed: true, text: '用户未授权本次操作' }
        if (!granted(t) || signal?.aborted) return denied
        const raw = JSON.stringify(args, null, 2)
        if (gateway.containsSecret(raw) || redactPrivate(raw) !== raw)
          return { failed: true, text: '工具参数含敏感内容，未执行' }
        if (!isReadOnly(t) && !(await approval(t, raw, signal))) return denied
        signal?.throwIfAborted()
        if (!granted(t)) return denied
        try {
          let outcome = await service.call(conversation, t.handle, args)
          if (outcome.status === 'approval') {
            // Rust owns the risk decision and binds the original arguments to
            // this ticket. If its classification is stricter, ask before use.
            const allow =
              !!granted(t) &&
              (!isReadOnly(t) || (await approval(t, raw, signal))) &&
              !signal?.aborted &&
              !!granted(t)
            outcome = await service.decide(conversation, outcome.ticket, allow)
          }
          if (outcome.status !== 'result') return denied
          return {
            failed: outcome.failed,
            text: gateway.redact(redactPrivate(outcome.text)).slice(0, 12000),
          }
        } catch {
          throw new Error('MCP 调用状态待核对，未自动重试')
        }
      },
    }))
  }
  const projectKey = project ? 'project:' + project : ''
  const folder = folders[conversation] ?? folders[projectKey]
  async function bind(toProject: boolean, workspace = false) {
    const bridge = adapter.desktop?.folders
    if (!bridge) return
    const key = toProject ? projectKey : conversation
    if (!key) return
    const token = lifetime.current
    const value = await bridge.mount(workspace)
    if (!value) return
    if (token !== lifetime.current || revoked.current.has(key)) {
      await bridge.release(value.id)
      return
    }
    const old = folders[key]
    if (old) await bridge.release(old.id)
    setFolders((previous) => ({ ...previous, [key]: value }))
  }
  function updateFiles(id: string, changes: [string, boolean][]) {
    setFolders((previous) =>
      Object.fromEntries(
        Object.entries(previous).map(([key, value]) => {
          if (value.id !== id) return [key, value]
          const names = new Set(value.files)
          for (const [path, present] of changes) {
            if (present) names.add(path)
            else names.delete(path)
          }
          return [key, { ...value, files: [...names].sort() }]
        }),
      ),
    )
  }
  async function unbind() {
    if (!folder) return
    await adapter.desktop?.folders?.release(folder.id)
    setFolders((previous) =>
      Object.fromEntries(Object.entries(previous).filter(([, v]) => v.id !== folder.id)),
    )
  }
  return {
    choices,
    definitions,
    mount,
    detach,
    pending: pending.filter((p) => p.conversation === conversation),
    folder,
    workspace: workspace?.conversation === conversation ? workspace : undefined,
    openWorkspace: (source?: string) => setWorkspace({ conversation, source }),
    closeWorkspace: () => setWorkspace(undefined),
    updateFiles,
    bind,
    unbind,
    projectMount: !!folder && folder === folders[projectKey],
  }
}
