// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { WebPlatformAdapter } from '@astelume/platform-bridge'
import type { Transport } from '@astelume/core-sdk'
import { APPEARANCE_KEY, AppShell } from '../src'

beforeEach(() => {
  localStorage.clear()
  history.replaceState(null, '', '/')
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
})
afterEach(cleanup)
async function setup(
  hash = '',
  transport: Transport = vi.fn(async () => new Response(null, { status: 503 })),
) {
  history.replaceState(null, '', '/' + hash)
  const adapter = new WebPlatformAdapter('web', transport)
  const copy = vi.spyOn(adapter.shell, 'copyText').mockResolvedValue(undefined)
  const user = userEvent.setup()
  render(<AppShell adapter={adapter} />)
  if (!hash) await screen.findByText('你好，今天想探索什么？', {}, { timeout: 4000 })
  else await waitFor(() => expect(document.querySelector('.content-page h1')).toBeTruthy())
  return { adapter, copy, user, transport }
}
const button = (name: string) => screen.getByRole('button', { name })
const nav = (label: string) =>
  within(screen.getByRole('navigation')).getByRole('button', { name: label })
describe('Workbench', () => {
  it('keeps the local example explicit, separates Thinking and copies structured code', async () => {
    const { copy, user, transport } = await setup()
    expect(screen.getByText('本地演示模式')).toBeVisible()
    expect(
      screen.getAllByRole('button', {
        name: /架构设计审查|前端组件原型|多模型对比评测|代码深度 Debug/,
      }),
    ).toHaveLength(4)
    await user.click(screen.getByText('流式响应与事件解析'))
    const thinking = await screen.findByText('推理过程 · Thinking', {}, { timeout: 4000 })
    const details = thinking.closest('details')!
    expect(details.open).toBe(false)
    await user.click(thinking)
    expect(details.open).toBe(true)
    expect(details).toHaveTextContent('按空行拆分')
    // The renderer is intentionally loaded on the first non-plain answer.
    await user.click(await screen.findByRole('button', { name: '复制代码' }, { timeout: 5000 }))
    expect(copy).toHaveBeenCalledWith(expect.stringContaining('delta.reasoning_content'))
    expect(screen.getByText('已复制')).toBeVisible()
    const capsule = button('思考 · 预算 Budget')
    expect(capsule).toHaveAttribute('data-value', 'budget')
    await user.click(capsule)
    await user.click(await screen.findByRole('switch', { name: '手动预算' }))
    fireEvent.keyDown(screen.getByRole('slider', { name: '推理等级' }), { key: 'Home' })
    expect(capsule).toHaveAttribute('data-value', 'off')
    expect(transport).not.toHaveBeenCalled()
  })
  it('supports search, stop and persisted partial output without network', async () => {
    const { user, adapter, transport } = await setup()
    const search = screen.getByLabelText('搜索会话')
    await user.type(search, '路由')
    expect(await screen.findByText('设计一套模型路由策略')).toBeVisible()
    expect(screen.queryByText('比较三种推理协议')).toBeNull()
    await user.clear(search)
    await user.click(screen.getAllByRole('button', { name: '新建对话' })[0]!)
    await user.type(screen.getByLabelText('消息输入框'), '如何测试')
    await user.click(button('发送消息'))
    await screen.findByText('推理过程 · Thinking')
    await user.click(button('停止生成'))
    expect(await screen.findByText('已停止生成')).toBeVisible()
    const records = await adapter.localDb.listConversations()
    expect(records[0]?.messages[1]?.state).toBe('stopped')
    expect(records[0]?.messages[1]?.reasoningContent).toBeTruthy()
    expect(transport).not.toHaveBeenCalled()
  })
  it('streams only the live prompt to the chosen model, never demo history', async () => {
    const transport = vi.fn<Transport>(async (url) => {
      if (url.endsWith('/api/pricing'))
        return Response.json({
          data: [
            {
              model_name: 'live-model',
              vendor_name: 'Example',
              supported_endpoint_types: ['openai'],
            },
          ],
        })
      if (url.endsWith('/v1/chat/completions'))
        return new Response(
          'data: {"choices":[{"delta":{"reasoning_content":"计划","content":"实时回答"}}]}\n\ndata: [DONE]\n\n',
        )
      return Response.json({})
    })
    const { user, adapter } = await setup('#settings', transport)
    await user.click(screen.getByRole('tab', { name: '网关与账号' }))
    const key = 'sk-as' + 'test-credential9f2a'
    await user.type(await screen.findByLabelText('推理密钥 · API Key'), key)
    await user.click(button('保存设置'))
    await screen.findByText('已保存到当前会话，关闭后密钥将清除')
    expect(transport).not.toHaveBeenCalled()
    expect(JSON.parse((await adapter.secureStore.loadGatewayProfile())!)).toMatchObject({
      apiKey: key,
      baseUrl: 'https://astelume.cc.cd',
    })
    await user.click(nav('AI 对话工作台'))
    await screen.findByRole('button', { name: '选择模型 live-model' }, { timeout: 4000 })
    expect(screen.queryByText('本地演示模式')).toBeNull()
    await user.type(screen.getByLabelText('消息输入框'), '新问题')
    await user.click(button('发送消息'))
    expect(await screen.findByText('实时回答')).toBeVisible()
    const calls = transport.mock.calls.filter(([, init]) => init.method === 'POST')
    expect(calls).toHaveLength(1)
    expect(JSON.parse(String(calls[0]![1].body))).toMatchObject({
      model: 'live-model',
      messages: [{ role: 'user', content: '新问题' }],
    })
    expect(JSON.stringify(localStorage)).not.toContain(key)
  })
})

describe('Model Plaza', () => {
  it('keeps separate columns and expanders, masks missing ratio, copies without opening a drawer', async () => {
    const { user, copy } = await setup('#models')
    const card = screen.getByRole('article', { name: 'claude-sonnet-4-5' })
    const neighbor = screen.getByRole('article', { name: 'gpt-5.1-codex' })
    expect(card.closest('.model-column')).not.toBe(neighbor.closest('.model-column'))
    await user.click(within(card).getByRole('button', { name: '复制 ID' }))
    expect(copy).toHaveBeenCalledWith('claude-sonnet-4-5')
    expect(screen.queryByRole('dialog')).toBeNull()
    const estimate = within(card).getByRole('button', { name: '分组成本估算器' })
    await user.click(estimate)
    expect(within(neighbor).getByRole('button', { name: '分组成本估算器' })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
    await user.click(within(card).getByRole('button', { name: 'vip' }))
    expect(within(card).getByLabelText('估算金额')).toHaveTextContent('—')
    await user.click(within(card).getByRole('button', { name: '模型详情' }))
    expect(await screen.findByRole('dialog', { name: '模型详情' })).toBeVisible()
    expect(within(screen.getByRole('dialog')).getByLabelText('估算金额')).not.toHaveTextContent(
      'NaN',
    )
  })
  it('applies filters, changes view and transfers selection to the workbench', async () => {
    const { user } = await setup('#models')
    await user.click(
      within(screen.getByRole('group', { name: '供应商' })).getByRole('button', {
        name: /^OpenAI\s+2$/,
      }),
    )
    expect(screen.queryByRole('article', { name: 'claude-sonnet-4-5' })).toBeNull()
    await user.click(button('表格视图'))
    expect(screen.getByRole('table')).toBeVisible()
    await user.click(
      within(screen.getByRole('row', { name: /gpt-5\.2/ })).getByRole('button', {
        name: '在工作台试用',
      }),
    )
    expect(await screen.findByRole('button', { name: '选择模型 gpt-5.2' })).toBeVisible()
  })
})

it('selects the local tool, refreshes the masked diff and copies script only', async () => {
  const { copy, user } = await setup('#connect')
  expect(await screen.findByLabelText('配置差异预览')).toHaveTextContent('ANTHROPIC_BASE_URL')
  expect(screen.getByText('仅修改网关字段，保留现有 MCP 与插件配置')).toBeVisible()
  await user.click(screen.getByRole('button', { name: /Codex CLI/ }))
  expect(await screen.findByLabelText('配置差异预览')).toHaveTextContent(
    'model_providers.astelume.base_url',
  )
  await user.click(button('Bash'))
  await user.click(button('复制安全备份写入脚本'))
  expect(copy).toHaveBeenCalledWith(expect.stringContaining('python3 -I'))
  expect(copy.mock.calls[0]![0]).not.toContain('9f2a')
  await user.click(button('备份历史'))
  expect(screen.getByRole('dialog')).toHaveTextContent('.sha256')
})

it('shows a seven-day ledger, creates, disables, and revokes a local demo key', async () => {
  const { user } = await setup('#keys')
  expect(screen.getByText('可用余额')).toBeVisible()
  expect(within(screen.getByRole('figure')).getAllByRole('button')).toHaveLength(7)
  await user.click(button('按 Token'))
  expect(button('按 Token')).toHaveAttribute('aria-pressed', 'true')
  await user.click(button('新建密钥'))
  expect(screen.getByRole('dialog', { name: '新建密钥' })).toBeVisible()
  await user.type(screen.getByLabelText('密钥名称'), 'local-test')
  await user.click(button('创建密钥'))
  await user.click(await screen.findByRole('button', { name: '完成' }))
  await user.click(screen.getByRole('switch', { name: '停用 local-test' }))
  expect(screen.getByRole('switch', { name: '启用 local-test' })).toHaveAttribute(
    'aria-checked',
    'false',
  )
  await user.click(button('吊销 local-test'))
  await user.click(button('确认吊销'))
  await waitFor(() => expect(screen.queryByText('local-test')).toBeNull())
})

it('persists theme, transparency and density, then runs a read-only probe', async () => {
  const transport = vi.fn<Transport>(async () => Response.json({ success: true }))
  const { user } = await setup('#settings', transport)
  await user.click(button('烟熏陶黑'))
  await user.click(screen.getByRole('switch', { name: '减弱透明效果' }))
  await user.click(button('紧凑'))
  expect(document.documentElement.dataset).toMatchObject({
    theme: 'dark',
    density: 'compact',
    reducedTransparency: 'true',
  })
  expect(JSON.parse(localStorage.getItem(APPEARANCE_KEY)!)).toEqual({
    theme: 'dark',
    density: 'compact',
    accent: 'cobalt',
    fontSize: 'standard',
    reducedTransparency: true,
    reasoningNebula: true,
    motion: 'fluid',
  })
  await user.click(screen.getByRole('tab', { name: '诊断与维护' }))
  await user.click(await screen.findByRole('button', { name: '运行无计费检测' }))
  expect(await screen.findByText('无密钥，未测试')).toBeVisible()
  expect(transport.mock.calls.map(([url]) => url)).toEqual(['https://astelume.cc.cd/api/status'])
  await user.click(screen.getByRole('tab', { name: '网关与账号' }))
  fireEvent.change(screen.getByLabelText('网关地址 · Base URL'), {
    target: { value: 'https://example.org/?token=test' },
  })
  await user.click(screen.getByRole('tab', { name: '诊断与维护' }))
  await user.click(button('运行无计费检测'))
  expect(screen.getByRole('alert')).toHaveTextContent('无法连接')
  expect(transport).toHaveBeenCalledOnce()
})
