// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { choose } from './controls'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  DEFAULT_GATEWAY,
  inspectMcp,
  type HostEvent,
  type RemoteTask,
  TOOL_TARGETS,
  type Conversation,
  type ToolConfig,
} from '@astelume/core-sdk'
import { TauriPlatformAdapter } from '@astelume/platform-bridge'
import { AppShell } from '../src'
import { QuickAsk } from '../src/QuickAsk'
import type { QuickPrompt } from '@astelume/platform-bridge/quick'
import type { ConversationChange } from '@astelume/platform-bridge'

beforeEach(() => {
  history.replaceState(null, '', '/')
  localStorage.clear()
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
})
afterEach(cleanup)

function nativeFixture() {
  const history = new Map<string, Conversation>()
  const saved = { baseUrl: DEFAULT_GATEWAY, apiKey: 'test-inference', token: '', userId: '' }
  const backup = {
    id: 'snapshot',
    tool: 'cline',
    createdAt: '2026-12-20T10:00:00Z',
    checksum: 'b'.repeat(64),
    existed: true,
  }
  const call = vi.fn(async (command: string, args?: Record<string, unknown>) => {
    switch (command) {
      case 'astelume_primary_profile':
        return JSON.stringify(saved)
      case 'astelume_secret_get':
        return null
      case 'astelume_db_summaries':
        return { items: [...history.values()], nextCursor: null }
      case 'astelume_db_get':
        return history.get(String(args?.id))
      case 'astelume_db_apply': {
        const delta = args?.change as ConversationChange
        history.set(delta.id, {
          ...delta.metadata!,
          revision: delta.revision + 1,
          messages: delta.upserts,
        })
        return delta.revision + 1
      }
      case 'astelume_tools_scan':
        return {
          tools: TOOL_TARGETS.map((t) => ({
            ...t,
            state: t.id === 'cline' ? 'detected' : 'missing',
          })),
          shortcut: 'Alt+Space',
        }
      case 'astelume_tools_apply': {
        const config = args?.config as ToolConfig
        if (args?.previewOnly)
          return {
            revision: config.tool + '-rev',
            changed: true,
            credential: 'manual',
            lines: ['+ ' + config.tool + ' provider'],
          }
        return backup
      }
      case 'astelume_tools_list_backups':
        return [backup]
      case 'astelume_tools_rollback':
        return
      case 'astelume_probe_gateway':
        return { authenticated: true, statusCode: 200, modelsCode: 200, latencyMs: 10 }
      default:
        throw new Error('Unexpected command ' + command)
    }
  })
  const adapter = new TauriPlatformAdapter(
    'tauri-desktop',
    call as ConstructorParameters<typeof TauriPlatformAdapter>[1],
  )
  let transfer: ((id: string) => void) | undefined
  adapter.shell.onTransfer = async (callback) => {
    transfer = callback
    return () => {}
  }
  const openInMain = vi.fn(
    async (p: QuickPrompt, answer: string, reasoning: string, stopped: boolean) => {
      const date = new Date().toISOString()
      history.set(p.id, {
        id: p.id,
        model: p.model,
        protocol: p.protocol,
        temperature: 0.7,
        revision: 1,
        source: 'demo',
        schemaVersion: 2,
        title: p.question,
        systemPrompt: '',
        updatedAt: date,
        reasoning: { mode: 'default' },
        messages: [
          { id: 'a', role: 'user', content: p.question, createdAt: date },
          {
            id: 'b',
            role: 'assistant',
            content: answer,
            createdAt: date,
            reasoningContent: reasoning,
            state: stopped ? 'stopped' : 'complete',
          },
        ],
      })
    },
  )
  localStorage.setItem('astelume.demo.enabled', 'true')
  return { adapter, call, history, openInMain, transfer: (id: string) => transfer?.(id) }
}

it('keeps Cline separate inside the combined row and submits only the reviewed revision', async () => {
  const { adapter, call } = nativeFixture()
  history.replaceState(null, '', '/#connect')
  const user = userEvent.setup()
  render(<AppShell adapter={adapter} />)
  // The connection page is loaded through an asynchronous route chunk.
  const row = await screen.findByRole('button', { name: /Cursor \/ Cline/ }, { timeout: 5000 })
  await user.click(row)
  await user.click(screen.getByRole('button', { name: 'Cline' }))
  await waitFor(() => expect(within(row).getByText('已检测')).toBeVisible())
  expect(row).toHaveTextContent('~/.cline/data/settings/models.json')
  expect(await screen.findByLabelText('配置差异预览')).toHaveTextContent('+ cline provider')
  expect(document.body.textContent).not.toContain('test-inference')
  await user.click(screen.getByRole('button', { name: '备份并一键写入配置' }))
  // This profile has a real credential but no directory. A sample ledger group must never be written.
  expect(call).toHaveBeenCalledWith('astelume_tools_apply', {
    config: { baseUrl: DEFAULT_GATEWAY, keyId: 'gateway.primary', group: 'auto', tool: 'cline' },
    previewOnly: false,
    revision: 'cline-rev',
  })
  await waitFor(() =>
    expect(call).toHaveBeenCalledWith('astelume_probe_gateway', {
      baseUrl: DEFAULT_GATEWAY,
      apiKey: 'test-inference',
    }),
  )
  expect(await screen.findByText(/鉴权通过/)).toBeVisible()
  await user.click(screen.getByRole('button', { name: '备份历史' }))
  await user.click(await screen.findByRole('button', { name: '回滚备份' }))
  expect(screen.getByRole('dialog')).toHaveTextContent('当前文件会先备份')
  await user.click(screen.getByRole('button', { name: '确认恢复' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(call).toHaveBeenCalledWith('astelume_tools_rollback', { id: 'snapshot' })
})

it('starts MCP read-only, asks separately for a scoped probe, write and rollback', async () => {
  const { adapter } = nativeFixture()
  const report = {
    ...inspectMcp({
      mcpServers: {
        tool: { command: 'ignored', env: { SECRET: 'private-fixture' } },
        docs: { url: 'https://docs.test/mcp' },
      },
    }),
    source: 'codex',
    status: 'available',
    revision: 'v1',
    snapshots: [{ id: 'backup', createdAt: '2026-12-20T10:00:00Z' }],
  } as const
  const scan = vi.fn(async () => [{ ...report, snapshots: [...report.snapshots] }])
  const apply = vi.fn().mockResolvedValue(report)
  const probe = vi
    .fn()
    .mockResolvedValue({ status: 401, elapsedMs: 10, timedOut: false, snapshotId: 'backup' })
  const rollback = vi.fn().mockResolvedValue(report)
  adapter.capabilities.mcp.service = {
    scan,
    apply,
    probe,
    rollback,
    snapshot: vi.fn(),
    tools: vi.fn(),
    allow: vi.fn(),
    call: vi.fn(),
    decide: vi.fn(),
  }
  history.replaceState(null, '', '/#mcp')
  const user = userEvent.setup()
  render(<AppShell adapter={adapter} />)
  const click = async (name: string) => user.click(await screen.findByRole('button', { name }))
  const stdio = await screen.findByLabelText('选择 tool', {}, { timeout: 5000 })
  expect(document.body.textContent).not.toContain('private-fixture')
  await user.click(stdio)
  expect(screen.getByRole('button', { name: '探测所选服务' })).toBeDisabled()
  await user.click(screen.getByLabelText('选择 docs'))
  await click('探测所选服务')
  expect(screen.getByRole('dialog')).toHaveTextContent('https://docs.test/mcp')
  await click('取消')
  expect(probe).not.toHaveBeenCalled()
  await click('探测所选服务')
  await click('确认授权单次探测')
  const request = { source: 'codex', revision: 'v1', confirmed: true }
  expect(await screen.findByText(/docs · HTTP 401/)).toBeVisible()
  expect(probe.mock.calls).toEqual([[request, 'docs']])
  await click('移除所选服务')
  expect(apply).not.toHaveBeenCalled()
  await click('确认移除服务')
  expect(apply.mock.calls).toEqual([[request, { action: 'remove', name: 'docs' }]])
  await choose(user, screen.getByLabelText('选择本机快照'), 'backup')
  await click('回滚配置')
  expect(rollback).not.toHaveBeenCalled()
  await click('确认回滚 MCP 配置')
  expect(rollback.mock.calls).toEqual([[request, 'backup']])
}, 15000)

it('replays an event cursor and reconciles one interrupted signed approval without resending it', async () => {
  const { adapter } = nativeFixture()
  const step = {
    approval_id: 'uuid',
    action: 'apply_patch',
    status: 'pending',
    intent_hash: 'c'.repeat(64),
    summary: 'local change',
    expires_at: Math.floor(Date.now() / 1000) + 60,
    diff: '-old\n+new',
    result: null,
  } as const
  const task: RemoteTask = {
    task_id: 'task',
    agent: 'local',
    workspace: 'demo',
    path: 'src/main.ts',
    description: 'test',
    mode: 'workspace-write',
    approvals: [step],
  }
  const decide = vi.fn().mockRejectedValue(new Error('disconnected'))
  const reconcile = vi.fn().mockResolvedValue({
    ...task,
    approvals: [{ ...step, status: 'completed', result: 'reconciled' }],
  })
  const stop = vi.fn()
  let receive: (events: HostEvent[]) => void = () => {}
  const watch = vi.fn((_host: string, _cursor: number, onEvents: (e: HostEvent[]) => void) => {
    receive = onEvents
    return { done: new Promise<void>(() => {}), stop }
  })
  adapter.capabilities.remote.service = {
    hosts: async () => [
      {
        id: 'host',
        device_id: 'device',
        label: 'test',
        address: 'ws://127.0.0.1:8976/astelume/v1',
      },
    ],
    pair: vi.fn(),
    revoke: vi.fn(),
    forget: vi.fn(),
    submit: vi.fn(),
    cancel: vi.fn(),
    decide,
    reconcile,
    watch,
    overview: async () => ({
      agents: ['local'],
      sessions: [],
      workspaces: ['demo'],
      devices: [],
      tasks: [task],
    }),
  }
  history.replaceState(null, '', '/#remote')
  const user = userEvent.setup()
  render(<AppShell adapter={adapter} />)
  const click = async (name: string) =>
    user.click(await screen.findByRole('button', { name }, { timeout: 5000 }))
  await click('连接并观察')
  const item = { seq: 1, time: 10, session_id: 'demo', kind: 'status', summary: 'first event' }
  await act(async () => receive([item, item]))
  expect(screen.getAllByText('first event')).toHaveLength(1)
  await click('核对并批准')
  expect(screen.getByRole('dialog')).toHaveTextContent('src/main.ts')
  expect(decide).not.toHaveBeenCalled()
  await click('签署一次授权')
  expect(await screen.findByText(/审批结果待核对/)).toBeVisible()
  expect(screen.getByRole('button', { name: '核对并批准' })).toBeDisabled()
  await click('断开连接')
  expect(stop).toHaveBeenCalledTimes(1)
  await click('连接并观察')
  expect(watch.mock.calls[1]?.[1]).toBe(1)
  await act(async () => receive([item]))
  expect(await screen.findByText('reconciled')).toBeVisible()
  expect(reconcile).toHaveBeenCalledWith('host', 'uuid')
  expect(decide).toHaveBeenCalledTimes(1)
  expect(decide).toHaveBeenCalledWith('host', step, 'approve')
  expect(localStorage.getItem('astelume.approval.host.device')).toBe('""')
}, 15000)

it('saves Quick Ask before transfer and reopens that conversation in the main workbench', async () => {
  const fixture = nativeFixture()
  const user = userEvent.setup()
  const bridge = {
    status: async () => ({ gateway: null }),
    cancel: vi.fn(),
    stream: vi.fn(),
    transfer: fixture.openInMain,
  }
  const overlay = render(<QuickAsk bridge={bridge} />)
  expect(await screen.findByText('快速提问')).toBeVisible()
  expect(screen.queryByRole('navigation')).toBeNull()
  await user.type(screen.getByLabelText('消息输入框'), '从浮窗继续')
  await user.click(screen.getByRole('button', { name: '发送消息' }))
  await screen.findByText('推理过程 · Thinking')
  await user.click(screen.getByRole('button', { name: '停止生成' }))
  await screen.findByText('已停止生成')
  await user.click(screen.getByRole('button', { name: '转入主窗口继续' }))
  await waitFor(() => expect(fixture.openInMain).toHaveBeenCalledOnce())
  const [{ id }] = fixture.openInMain.mock.calls[0]!
  expect(fixture.call).not.toHaveBeenCalled()
  expect(bridge.stream).not.toHaveBeenCalled()
  expect(fixture.history.get(id)?.messages[0]?.content).toBe('从浮窗继续')
  overlay.unmount()
  history.replaceState(null, '', '/#keys')
  render(<AppShell adapter={fixture.adapter} />)
  await screen.findByText('可用余额')
  await waitFor(() =>
    expect(fixture.call.mock.calls.some(([cmd]) => cmd === 'astelume_db_get')).toBe(true),
  )
  await act(async () => {
    fixture.transfer(id)
  })
  await waitFor(() => expect(location.hash).toBe('#workbench'))
  expect(screen.getByText('已停止生成')).toBeVisible()
})
