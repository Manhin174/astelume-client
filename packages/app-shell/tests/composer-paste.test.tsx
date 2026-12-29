// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { fireEvent, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { WebPlatformAdapter } from '@astelume/platform-bridge'
import { parsePricing, modelGroups, withTextFiles } from '@astelume/core-sdk'
import { AppShell } from '../src'
import { clipboardFiles, messageFiles, pastedSnippet } from '../src/workbench/paste'
import { routeBadge } from '../src/workbench/GroupOptions'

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
const source = Array.from({ length: 24 }, (_, i) => 'const v' + i + ': number = ' + i).join('\r\n')
const image = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0])], 'shot.png', {
  type: 'image/png',
})
const items = [{ kind: 'file', type: 'image/png', getAsFile: () => image }]
async function setup() {
  const transport = vi.fn()
  const user = userEvent.setup()
  render(<AppShell adapter={new WebPlatformAdapter('web', transport)} />)
  await screen.findByText('本地演示模式', {}, { timeout: 4000 })
  return { user, transport, field: screen.getByLabelText('消息输入框') }
}
it('folds on either threshold and sends every original character exactly once as a normal attachment', () => {
  expect(pastedSnippet('x'.repeat(1799), [])).toBeUndefined()
  expect(pastedSnippet('x\n'.repeat(22) + 'x', [])).toBeUndefined()
  expect(pastedSnippet('x'.repeat(1800), [])?.snippet).toEqual({ language: '纯文本', lines: 1 })
  const file = pastedSnippet(source, [])!
  expect(file.snippet).toEqual({ language: 'TypeScript', lines: 24 })
  const files = messageFiles([file])
  expect(files[0]).not.toHaveProperty('snippet')
  expect(withTextFiles('解释一下', files).split(source)).toHaveLength(2)
  expect(() => pastedSnippet(source, Array(8).fill(file))).toThrow('最多')
  expect(() => pastedSnippet('光'.repeat(180000), [])).toThrow('512 KB')
})
it('preserves the question, expands and removes long pasted code without sending', async () => {
  const { field, user, transport } = await setup()
  await user.type(field, '解释一下')
  expect(
    fireEvent.paste(field, { clipboardData: { files: [], items: [], getData: () => source } }),
  ).toBe(false)
  const button = await screen.findByRole(
    'button',
    { name: /代码片段 1.*TypeScript.*24 行/ },
    { timeout: 4000 },
  )
  expect(button).toHaveAttribute('aria-expanded', 'false')
  expect(field).toHaveValue('解释一下')
  await user.click(button)
  expect(screen.getByLabelText('代码片段 1 全文')).toHaveTextContent('const v23')
  await user.click(screen.getByLabelText('移除 代码片段 1'))
  expect(screen.queryByText('代码片段 1')).toBeNull()
  expect(transport).not.toHaveBeenCalled()
})
it('accepts clipboard image items and drag/drop, with one thumbnail per file', async () => {
  const { field, user, transport } = await setup()
  expect(clipboardFiles({ files: [image], items } as unknown as DataTransfer)).toEqual([image])
  fireEvent.paste(field, { clipboardData: { files: [], items } })
  expect(await screen.findByAltText('shot.png', {}, { timeout: 5000 })).toHaveAttribute(
    'src',
    expect.stringMatching(/^data:image\/png/),
  )
  await user.click(screen.getByLabelText('移除 shot.png'))
  const dataTransfer = { types: ['Files'], files: [image] }
  fireEvent.dragEnter(field, { dataTransfer })
  expect(screen.getByText('松开以添加图片或文本文件')).toBeVisible()
  fireEvent.drop(field, { dataTransfer })
  expect(screen.queryByText('松开以添加图片或文本文件')).toBeNull()
  expect(await screen.findByLabelText('放大预览 shot.png')).toBeEnabled()
  expect(transport).not.toHaveBeenCalled()
})
it('quotes one real tier and its matching multiplier, excluding unsafe and unknown group rates', () => {
  const catalog = parsePricing(
    {
      data: [
        {
          model_name: 'atlas',
          model_ratio: 37.5,
          billing_mode: 'tiered_expr',
          billing_expr: 'tier("base", p * 2 + c * 5)',
          enable_groups: ['a', 'b', 'c', 'unknown'],
        },
      ],
      group_ratio: { a: 0.25, b: 2, c: 6 },
    },
    { quota_display_type: 'CNY', usd_exchange_rate: 7 },
  )
  const groups = modelGroups(catalog.models[0])
  expect(routeBadge(groups)).toBe('¥3.5/M 起 · 0.250×')
  expect(routeBadge(groups, 'b')).toBe('¥28/M · 2.000×')
  expect(routeBadge(groups, 'c')).toBe('待确认')
  expect(routeBadge(groups, 'unknown')).toContain('待确认')
})
