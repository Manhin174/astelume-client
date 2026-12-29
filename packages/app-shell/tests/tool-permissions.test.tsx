// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useTools, type ToolChoice, isReadOnly } from '../src/workbench/useTools'

const f = vi.hoisted(() => ({
  service: { allow: vi.fn(), call: vi.fn(), decide: vi.fn() },
  folders: { mount: vi.fn(), release: vi.fn() },
}))
vi.mock('../src/context', () => ({
  useShell: () => ({
    adapter,
    gateway: {
      demo: false,
      redact: (v: string) => v,
      containsSecret: (v: string) => v.includes('private-fixture'),
    },
  }),
}))
const adapter = { capabilities: { mcp: { service: f.service } }, desktop: { folders: f.folders } }
const tool: ToolChoice = {
  handle: 'test',
  name: 'search_docs',
  inputSchema: { type: 'object' },
  readOnly: true,
  server: 'test-server',
  description: 'fixture',
}
function setup() {
  f.service.allow.mockResolvedValue(undefined)
  f.service.call.mockResolvedValue({ status: 'approval', ticket: 'once' })
  f.service.decide.mockResolvedValue({ status: 'result', failed: false, text: 'ok' })
  f.folders.release.mockResolvedValue(undefined)
  return renderHook(({ scope, id }) => useTools(scope, id, 'project'), {
    initialProps: { scope: 'demo', id: 'thread' },
  })
}
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})
it('defers to a more restrictive native decision even on an explicitly mounted known read', async () => {
  const { result } = setup()
  await act(() => result.current.mount(tool, true))
  const fn = result.current.definitions()[0]!
  let task!: ReturnType<typeof fn.execute>
  await act(async () => {
    task = fn.execute({ q: 'article' })
  })
  expect(result.current.pending).toHaveLength(1)
  expect(f.service.decide).not.toHaveBeenCalled()
  const approve = result.current.pending[0]!.decide
  await act(async () => {
    approve(true)
    approve(true)
    await task
  })
  expect(f.service.decide).toHaveBeenCalledExactlyOnceWith('thread', 'once', true)
  expect(result.current.pending).toHaveLength(0)
  const blocked = await fn.execute({ q: 'private-fixture' })
  expect(blocked.failed).toBe(true)
  expect(f.service.call).toHaveBeenCalledTimes(1)
})
it('aborting or removing a conversation invalidates an approval, and stale callbacks cannot dispatch', async () => {
  const { result, rerender } = setup()
  const unknown = { ...tool, name: 'change_state' }
  expect(isReadOnly(unknown)).toBe(false)
  await act(() => result.current.mount(unknown, true))
  const fn = result.current.definitions()[0]!
  const controller = new AbortController()
  let task!: ReturnType<typeof fn.execute>
  act(() => {
    task = fn.execute({ value: 1 }, controller.signal)
  })
  const first = result.current.pending[0]!
  act(() => controller.abort())
  first.decide(true)
  expect((await task).failed).toBe(true)
  act(() => {
    task = fn.execute({ value: 2 })
  })
  const second = result.current.pending[0]!
  rerender({ scope: 'demo', id: 'other' })
  expect(result.current.pending).toHaveLength(0)
  expect(result.current.definitions()).toHaveLength(0)
  act(() => result.current.detach('thread'))
  second.decide(true)
  expect((await task).failed).toBe(true)
  expect((await fn.execute({})).failed).toBe(true)
  expect(f.service.call).not.toHaveBeenCalled()
  expect(f.service.allow).toHaveBeenLastCalledWith('thread', 'test', false)
})
it('revokes mounts that finish after a workspace switch and never binds them to the new context', async () => {
  const { result, rerender } = setup()
  let enable!: () => void, finish!: () => void
  f.service.allow.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        enable = resolve
      }),
  )
  f.folders.mount.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ id: 'old-folder', name: 'a', files: [], truncated: false })
      }),
  )
  const pending = [result.current.mount(tool, true), result.current.bind(true)]
  rerender({ scope: 'live', id: 'next' })
  await act(async () => {
    enable()
    finish()
    await Promise.all(pending)
  })
  expect(result.current.folder).toBeUndefined()
  expect(result.current.choices).toHaveLength(0)
  expect(f.folders.release).toHaveBeenCalledExactlyOnceWith('old-folder')
  expect(f.service.allow).toHaveBeenLastCalledWith('thread', 'test', false)
})
it('releases a project folder when that project is deleted', async () => {
  const { result, rerender } = setup()
  f.folders.mount.mockResolvedValue({
    id: 'local-folder',
    name: 'p',
    files: ['a'],
    truncated: false,
  })
  await act(() => result.current.bind(true))
  rerender({ scope: 'demo', id: 'another' })
  expect(result.current.projectMount).toBe(true)
  act(() => result.current.detach('project:project'))
  expect(result.current.folder).toBeUndefined()
  expect(f.folders.release).toHaveBeenCalledExactlyOnceWith('local-folder')
})
