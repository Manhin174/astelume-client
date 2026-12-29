import type { Page } from '@playwright/test'
import { workspace } from './workspace'

// Generated independently. No production response or pricing snapshot is bundled.
const brands = [
  'OpenAI',
  'Anthropic',
  'Google',
  'DeepSeek',
  'xAI',
  'Qwen',
  'Zhipu',
  'Moonshot',
  'MiniMax',
  'Hunyuan',
  'Doubao',
  'Meta',
  'Mistral',
  'Cohere',
  'Perplexity',
]
const vendors = Array.from({ length: 44 }, (_, i) => ({
  id: i + 1,
  name: brands[i] ?? 'Lab ' + (i + 1),
  description: '本地测试厂商 · ' + (i + 1),
}))
const normal = Array.from({ length: 29 }, (_, i) => 'pool-' + (i + 1))
const groups = ['base', 'saving', ...normal, '慎用归档', 'overpriced']
const ratios = Object.fromEntries(
  groups.map((g, i) => [
    g,
    g === 'overpriced' ? 5 : g === '慎用归档' ? 0.01 : i === 1 ? 0.25 : 1 + i / 100,
  ]),
)
const description = Object.fromEntries(
  groups.map((g, i) => [g, i === 1 ? '日常低成本推理' : '本地分组 ' + (i + 1)]),
)
const longExpression =
  'len <= 272000 ? tier("standard", p * 2 + c * 8 + cr * 0.2 + cc * 2.5 + cc1h * 4 + cc12h * 8) : tier("extended", p * 4 + c * 12 + cr * 0.4 + cc * 5 + cc1h * 8 + cc12h * 16)'
const ids = [
  'atlas',
  'claude-fable-5-pro',
  'gemini-4-carbon',
  'deepseek-reasoner',
  'gpt-6-research',
  'qwen3-vl',
  'gpt-5.6-pro',
  'claude-mythos-5-preview',
]
export function directory(version = 'fixture-r1') {
  return {
    data: Array.from({ length: 93 }, (_, i) => {
      const task = i >= 90
      const model_name =
        ids[i] ??
        (task
          ? ['gpt-image-2-lab', 'grok-imagine-video-draft', 'grok-video-extended'][i - 90]
          : 'model-lab-' + i)
      const routes = i === 0 ? groups : ['base', 'saving', normal[i % normal.length]]
      return {
        model_name,
        vendor_id: (i % vendors.length) + 1,
        description:
          i === 0
            ? '为复杂问题提供长上下文分析，适合代码审查与多轮工具调用。'
            : i === 1
              ? '面向工程团队的编程与重构助手。'
              : task
                ? '本地任务示例'
                : '结合文本、文件与视觉信息整理项目材料。',
        tags:
          i === 0
            ? '1.1M,推理,多模态,文件,工具'
            : i === 89
              ? '256K,已弃用'
              : task
                ? ''
                : i === 2
                  ? '1M,多模态,音频'
                  : '256K,工具,开源权重',
        supported_endpoint_types:
          i === 0
            ? ['openai', 'openai-response']
            : i === 1
              ? ['anthropic']
              : i === 2
                ? ['gemini']
                : task
                  ? [i === 90 ? 'image-generation' : 'openai-video']
                  : ['openai'],
        enable_groups: routes,
        ...(i < 81
          ? {
              quota_type: 0,
              billing_mode: 'tiered_expr',
              billing_expr: i === 0 ? longExpression : 'tier("base",p * 3 + c * 10 + cr * 0.3)',
            }
          : task
            ? {
                quota_type: 1,
                model_price: 0.8,
                billing_usage_schema: { duration: 'number' },
                billing_usage_examples: [
                  { label: i === 90 ? '1024px' : '480p 8s', facts: { count: 1 } },
                ],
              }
            : { quota_type: 0, model_ratio: 2, completion_ratio: 2, cache_ratio: 0.2 }),
      }
    }),
    vendors,
    group_ratio: ratios,
    usable_group: description,
    auto_groups: ['base', 'saving'],
    pricing_version: version,
  }
}

export async function largeWorkspace(page: Page) {
  const consoleErrors: string[] = []
  page.on('console', (event) => {
    if (event.type() === 'error') consoleErrors.push(event.text())
  })
  const headers = { 'Access-Control-Allow-Origin': '*' }
  const requests: string[] = []
  let version = 'fixture-r1'
  await page.route('https://workbench.test/api/*', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    requests.push(path)
    if (
      request.headers()['authorization'] ||
      request.headers()['cookie'] ||
      request.method() !== 'GET'
    )
      throw Error('Public pricing should never receive authentication or writes')
    if (path === '/api/status')
      return route.fulfill({
        headers,
        json: {
          data: {
            price: 4,
            usd_exchange_rate: 8,
            quota_per_unit: 500000,
            display_in_currency: true,
          },
        },
      })
    if (path === '/api/pricing') return route.fulfill({ headers, json: directory(version) })
    throw Error('Unexpected path ' + path)
  })
  const state = await workspace(
    page,
    () => '## 本地演示\n\n可以从**边界条件**开始，逐项检查。\n\n~~~ts\nconst limit = 24\n~~~',
  )
  return {
    ...state,
    consoleErrors,
    requests,
    changeVersion: () => {
      version = 'fixture-r2'
    },
  }
}
