// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { listPrice, sampleCatalog, type ChatMessage } from '@astelume/core-sdk'
import { WebPlatformAdapter, type Plan } from '@astelume/platform-bridge'
import { ShellContext, type useShell } from '../src/context'
import ModelComparison from '../src/models/ModelComparison'
import { NetPlan, planStatus } from '../src/network/NetPlan'
import { syncInputError } from '../src/network/AccountSync'
import { Xboard } from '../src/keys/Xboard'
import { Transcript } from '../src/workbench/Message'
import { MarkdownBody } from '../src/workbench/MarkdownBody'
import type { Chat } from '../src/workbench/useConversations'
import { tableData } from '../src/workbench/artifacts'
import { exportFile } from '../src/exportFile'

afterEach(cleanup)

function fixture() {
  return {
    adapter: new WebPlatformAdapter(),
    gateway: {
      catalog: sampleCatalog,
      hasCredential: (text: string) => text.includes('opaque-login'),
    },
    notify: vi.fn(),
    tryModel: vi.fn(),
    copy: vi.fn(),
  } as unknown as ReturnType<typeof useShell>
}

it('compares three providers, distinguishes zero from unknown, and hands off the selected group without sending', () => {
  const ctx = fixture()
  const items = [
    { model: sampleCatalog.models[0]!, group: 'vip' },
    { model: sampleCatalog.models[1]!, group: 'default' },
    { model: sampleCatalog.models[3]!, group: 'vip' },
  ]
  render(
    <ShellContext.Provider value={ctx}>
      <ModelComparison
        items={items}
        view={listPrice}
        select={vi.fn()}
        close={vi.fn()}
        showWarnings={false}
      />
    </ShellContext.Provider>,
  )
  const dialog = within(screen.getByRole('dialog', { name: '模型对比' }))
  expect(dialog.getAllByRole('article')).toHaveLength(3)
  expect(dialog.getByLabelText('claude-sonnet-4-5 预估金额')).toHaveTextContent('—')
  expect(dialog.getByLabelText('deepseek-reasoner 预估金额')).toHaveTextContent('¥0')
  const estimated = dialog.getByLabelText('gpt-5.2 预估金额')
  expect(estimated).toHaveTextContent('¥0.312')
  const field = dialog.getByLabelText('输入 Token')
  for (const invalid of ['-1', '1.5', '100000001', '']) {
    fireEvent.change(field, { target: { value: invalid } })
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(estimated).toHaveTextContent('—')
  }
  fireEvent.change(field, { target: { value: '1000' } })
  expect(estimated).toHaveTextContent('¥0.204')
  fireEvent.click(dialog.getByRole('button', { name: '恢复默认' }))
  expect(estimated).toHaveTextContent('¥0.312')
  const card = within(dialog.getByRole('article', { name: 'gpt-5.2' }))
  expect(card.getByText('400K')).toBeVisible()
  expect(card.getByText('OpenAI')).toBeVisible()
  expect(card.getByText('缓存创建 / 1M')).toBeVisible()
  expect(ctx.tryModel).not.toHaveBeenCalled()
  fireEvent.click(card.getByRole('button', { name: '选用该模型开聊' }))
  expect(ctx.tryModel).toHaveBeenCalledExactlyOnceWith(items[1]!.model, 'default')
})

it.each([
  '=1',
  '+4',
  '-2',
  '@m',
  '\ttext',
  '\rtext',
  '\ntext',
  ' \u200b=2',
  '\ufeff-2',
  '\u0000+1',
  '＝1',
  '＠x',
])('guards CSV and TSV prefixes before quoting and flattening %j', (value) => {
  expect(tableData([[value]], true)).toBe('"\'%s"'.replace('%s', value))
  expect(tableData([[value]], false)).toBe("'" + value.replace(/[\r\n\t]+/g, ' '))
})
it('keeps rows, quotes and CJK intact, masks known credentials and protects every exported cell', () => {
  const data = [
    ['部署', 'a,b"c'],
    [
      'x\ty\r\nz',
      'https://sub.astelume.cc.cd/hub-api/subscription/' + 'b'.repeat(64) + '/universal',
    ],
    ['opaque-login', 'sk-abc'],
  ]
  const csv = tableData(data, true, fixture().gateway.hasCredential)
  expect(csv).toContain('"部署","a,b""c"\r\n"x\ty\r\nz"')
  expect(csv).not.toMatch(/opaque-login|sk-abc|bbb|subscription/)
  expect(
    tableData(data, false, fixture().gateway.hasCredential)
      .split('\n')
      .map((row) => row.split('\t').length),
  ).toEqual([2, 2, 2])
})
it('copies just the active rendered table, without tool labels, raw links or duplicate TeX output', async () => {
  const ctx = fixture()
  const content =
    '| A | B |\n|---|---|\n|**甲**|[标题](https://example.test)|\n|$x^2$|opaque-login|\n\n| C |\n|---|\n|乙|'
  render(
    <ShellContext.Provider value={ctx}>
      <MarkdownBody content={content} />
    </ShellContext.Provider>,
  )
  await waitFor(() => expect(document.querySelector('annotation')).toHaveTextContent('x^2'))
  fireEvent.click(screen.getAllByRole('button', { name: '复制 TSV' })[0]!)
  expect(ctx.copy).toHaveBeenCalledExactlyOnceWith(
    'A\tB\n甲\t标题\nx^2\t[已隐藏凭据]',
    expect.any(String),
  )
})

it('never activates script, data, credential links, raw HTML or native task controls', () => {
  const ctx = fixture()
  const content = [
    '[script](JaVaScRiPt:run) [data](data:text/html,x) [hidden](https://example.test/%2573id%253Dfixture)',
    '[user](https://@example.test) [allowed](https://example.test/document)',
    '<script>run()</script><img src=x onerror=run()>',
    '- [x] task',
  ].join('\n\n')
  const { container } = render(
    <ShellContext.Provider value={ctx}>
      <MarkdownBody content={content} />
    </ShellContext.Provider>,
  )
  expect([...container.querySelectorAll('a')].map((a) => a.href)).toEqual([
    'https://example.test/document',
  ])
  expect(container.querySelector('script,iframe,img,input,select,[onerror]')).toBeNull()
})
it('rejects imported path components or credential-bearing download names before opening the picker', async () => {
  const { adapter } = fixture()
  adapter.shell.saveExport = vi.fn(async () => true)
  for (const name of [
    '../x.md',
    '..\\x.json',
    'C:alternate.md',
    'file\u202Ecod.md',
    'sk-private.md',
  ])
    await expect(exportFile(adapter, name, 'safe', 'text/plain')).rejects.toThrow()
  expect(adapter.shell.saveExport).not.toHaveBeenCalled()
})

const now = Date.UTC(2026, 10, 15)
const plan: Plan = {
  origin: 'https://sub.astelume.cc.cd',
  name: '月度',
  quota: 10,
  used: 3,
  expiresAt: now / 1000 + 3 * 86400,
  resetAt: null,
  snapshot: true,
}
it('computes remaining traffic and warns only inside the final 72 hours, including expiry', () => {
  expect(planStatus(plan, now)).toMatchObject({ remaining: 7, percent: 70, soon: false })
  expect(planStatus(plan, now + 1).soon).toBe(true)
  expect(planStatus(plan, now + 3 * 86400 * 1000).expiry).toMatch(/已到期/)
  expect(planStatus({ ...plan, used: 12 }, now).percent).toBe(0)
  expect(planStatus({ ...plan, used: 0 }, now).percent).toBe(100)
  expect(planStatus({ ...plan, expiresAt: null }, now)).toMatchObject({
    expiry: '到期时间待确认',
    soon: false,
  })
  for (const quota of [0, -1, null, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])
    expect(planStatus({ ...plan, quota }, now)).toMatchObject({ remaining: null, percent: null })
})
it('keeps the plan entry on the official network page even if the plan has another origin', () => {
  render(
    <ShellContext.Provider value={fixture()}>
      <NetPlan plan={{ ...plan, origin: 'https://custom.test' }} />
    </ShellContext.Provider>,
  )
  const link = screen.getByRole('link', { name: '续费 / 升级 / 重置订阅' })
  expect(link).toHaveAttribute('href', 'https://astelume.cc.cd/account/network/')
  expect(link).toHaveAttribute('referrerpolicy', 'no-referrer')
  expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '70')
  expect(document.body.textContent).not.toContain('custom.test')
})
it('rejects pasted feed links before a site is displayed and clears session-only authorization before waiting', async () => {
  const ctx = fixture()
  const service = ctx.adapter.capabilities.xboard.service!
  service.plan = vi.fn(async () => plan)
  Object.assign(ctx.gateway, { settings: { apiKey: '', token: '' } })
  render(
    <ShellContext.Provider value={ctx}>
      <Xboard />
    </ShellContext.Provider>,
  )
  fireEvent.click(screen.getByRole('button', { name: '配置 Xboard' }))
  const field = screen.getByLabelText('Xboard 站点')
  fireEvent.paste(field, {
    clipboardData: { getData: () => 'https://sub.astelume.cc.cd/s/private-feed' },
  })
  expect(field).toHaveValue('')
  expect(screen.getByRole('alert')).toHaveTextContent('勿粘贴订阅链接')
  fireEvent.change(field, { target: { value: 'https://plans.test' } })
  const credential = screen.getByLabelText(/独立授权值/)
  fireEvent.input(credential, { target: { value: 'private-authorization' } })
  expect(credential).toHaveAttribute('type', 'password')
  expect(document.body.innerHTML).not.toMatch(/private-feed|private-authorization/)
  fireEvent.click(screen.getByRole('button', { name: '授权并读取' }))
  expect(credential).toHaveValue('')
  await screen.findByRole('progressbar')
  expect(service.plan).toHaveBeenCalledTimes(1)
})
it('never echoes a pasted key and distinguishes it from a malformed or known secret short code', () => {
  for (const prefix of ['sk-', 'Sk-', 'SK-', 'sK-', ' Bearer sk-']) {
    const error = syncInputError(prefix.padEnd(32, 'x'), () => false)
    expect(error).toContain('API 密钥')
    expect(error).not.toContain('xxx')
  }
  expect(syncInputError('z'.repeat(32), () => true)).toMatch(/格式/)
  expect(syncInputError('z'.repeat(32), () => false)).toBeUndefined()
})
it('defers distant rich answers, always mounts the current jump and tail, and preserves revealed work', async () => {
  const watched = new Set<Element>()
  let reveal!: (entries: { target: Element; isIntersecting: boolean }[]) => void
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: typeof reveal) {
        reveal = callback
      }
      observe(el: Element) {
        watched.add(el)
      }
      unobserve(el: Element) {
        watched.delete(el)
      }
    },
  )
  const ctx = fixture()
  const messages = Array.from({ length: 64 }, (_, i): ChatMessage => ({
    id: 'm' + i,
    role: 'assistant',
    content: '**历史 ' + i + '**',
    state: 'complete',
    createdAt: new Date(0).toISOString(),
  }))
  const chat = { current: { messages }, voice: {}, price: vi.fn(), busy: false } as unknown as Chat
  const open = vi.fn()
  const renderRows = (target?: string) => (
    <ShellContext.Provider value={ctx}>
      <Transcript chat={chat} items={[]} open={open} target={target} />
    </ShellContext.Provider>
  )
  const view = render(renderRows('m2'))
  expect(watched.size).toBe(57)
  const first = view.container.querySelector('[data-message-id="m0"]')!
  expect(first).toHaveClass('history-preview')
  expect(view.container.querySelector('[data-message-id="m2"]')).not.toHaveClass('history-preview')
  expect(view.container.querySelector('[data-message-id="m63"]')).not.toHaveClass('history-preview')
  act(() => reveal([{ target: first, isIntersecting: true }]))
  await waitFor(() =>
    expect(
      view.container.querySelector('[data-message-id="m0"] .markdown strong'),
    ).toHaveTextContent('历史 0'),
  )
  view.rerender(renderRows('m4'))
  expect(view.container.querySelector('[data-message-id="m0"] .markdown strong')).toBeTruthy()
  expect(watched.has(first)).toBe(false)
  view.unmount()
  expect(watched.size).toBe(0)
})
