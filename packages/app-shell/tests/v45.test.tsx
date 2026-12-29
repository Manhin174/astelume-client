// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { WebPlatformAdapter } from '@astelume/platform-bridge'
import { AppShell } from '../src'
import { APPEARANCE_KEY, useAppearance } from '../src/appearance'
import { filterSettings, sections } from '../src/settings/settingsIndex'
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'

beforeEach(() => {
  history.replaceState(null, '', '/#settings')
  localStorage.clear()
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
})
afterEach(cleanup)

async function app() {
  const transport = vi.fn(async () => new Response(null, { status: 503 }))
  render(<AppShell adapter={new WebPlatformAdapter('web', transport)} />)
  await screen.findByRole('searchbox', { name: '搜索设置项' }, { timeout: 5000 })
  return userEvent.setup()
}
const tab = (name: string) => screen.getByRole('tab', { name })
const search = () => screen.getByRole('searchbox', { name: '搜索设置项' })

describe('settings center', () => {
  it('keeps five distinct groups with searchable Chinese and English controls', () => {
    expect(sections.map((s) => s.name)).toEqual([
      '外观与动效',
      '对话、语音与预算',
      '网关与账号',
      '数据、备份与同步',
      '诊断与维护',
    ])
    for (const [query, id] of [
      ['预算', 'budget'],
      ['BUDGET', 'budget'],
      ['记忆', 'memory'],
      ['Memory', 'memory'],
      ['口令', 'backup'],
      ['同步', 'sync'],
      ['代理', 'probe'],
      ['字号', 'font'],
      ['font size', 'font'],
      ['动效', 'motion'],
      ['退出', 'account'],
      ['logout', 'account'],
      ['自检', 'health'],
      ['HTTPS', 'sync'],
    ] as const)
      expect(filterSettings(query, false).show(id), query).toBe(true)
    expect(filterSettings('proxy', false).show('desktop')).toBe(false)
    expect(filterSettings('代理', true).show('desktop')).toBe(true)
    expect(filterSettings('口令', false).results.map((x) => x.id)).toEqual(['backup', 'sync'])
    expect(filterSettings('not a control', false).results).toHaveLength(0)
  })

  it('filters across sections, focuses a result, clears back to the original section with drafts intact', async () => {
    const user = await app()
    expect(screen.getAllByRole('tab')).toHaveLength(5)
    expect(tab('外观与动效')).toHaveAttribute('aria-selected', 'true')
    await user.click(tab('对话、语音与预算'))
    const prompt = await screen.findByLabelText('全局自定义指令')
    fireEvent.change(prompt, { target: { value: 'private draft' } })
    const fields = document.querySelectorAll('.budget-form .budget-grid input')
    expect(fields).toHaveLength(4)
    expect(
      readFileSync(new FileURL('../src/settings/profiles.css', import.meta.url), 'utf8'),
    ).toMatch(/\.budget-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/)
    fireEvent.change(search(), { target: { value: 'private draft' } })
    expect(screen.getByText(/没有匹配的设置/)).toBeVisible()
    fireEvent.change(search(), { target: { value: '字号' } })
    expect(document.querySelector('#setting-font')).toHaveAttribute('data-match', 'true')
    expect(screen.getByRole('group', { name: '对话字号' })).toBeVisible()
    expect(screen.queryByRole('group', { name: '界面密度' })).toBeNull()
    await user.click(screen.getByRole('button', { name: '清空搜索' }))
    expect(search()).toHaveFocus()
    expect(prompt).toBeVisible()
    expect(prompt).toHaveValue('private draft')
    fireEvent.change(search(), { target: { value: 'logout' } })
    fireEvent.keyDown(search(), { key: 'Enter' })
    await vi.waitFor(() => expect(document.querySelector('#setting-account')).toHaveFocus())
    expect(tab('网关与账号')).toHaveAttribute('aria-selected', 'true')
    expect(document.querySelectorAll('.settings-gateway .profiles')).toHaveLength(1)
    expect(screen.queryByRole('button', { name: '退出登录' })).toBeNull()
    await user.click(tab('诊断与维护'))
    expect(
      await screen.findByRole('button', { name: '一键系统健康自检' }, { timeout: 5000 }),
    ).toBeVisible()
    expect(screen.getByRole('button', { name: '运行无计费检测' })).toBeVisible()
    expect(screen.queryByText('桌面客户端')).toBeNull()
    fireEvent.keyDown(tab('诊断与维护'), { key: 'ArrowUp' })
    expect(tab('数据、备份与同步')).toHaveFocus()
    const data = within(screen.getByRole('tabpanel'))
    expect(
      await data.findByRole('button', { name: '导出加密全库备份' }, { timeout: 5000 }),
    ).toBeVisible()
    expect(
      await data.findByRole('heading', { name: '跨设备端到端加密同步' }, { timeout: 5000 }),
    ).toBeVisible()
    expect(data.queryByRole('switch', { name: '加密备份' })).toBeNull()
    expect(data.getAllByRole('heading', { level: 2 }).map((n) => n.textContent)).toEqual([
      '快速导出',
      '本机迁移与完整备份',
      '跨设备端到端加密同步',
    ])
  })

  it('applies motion immediately, persists it alongside old palette choices and syncs the website theme', async () => {
    localStorage.setItem(APPEARANCE_KEY, JSON.stringify({ reasoningNebula: false }))
    const user = await app()
    const root = document.documentElement
    expect(root.dataset.motion).toBe('fluid')
    const purple = screen.getByRole('switch', { name: '星云紫光' })
    expect(purple).not.toBeChecked()
    await user.click(screen.getByRole('button', { name: '极简' }))
    expect(root.dataset.motion).toBe('minimal')
    expect(JSON.parse(localStorage.getItem(APPEARANCE_KEY)!)).toMatchObject({
      motion: 'minimal',
      reasoningNebula: false,
    })
    await user.click(screen.getByRole('button', { name: '烟熏陶黑' }))
    expect(localStorage.getItem('astelume.theme')).toBe('dark')
    act(() =>
      window.dispatchEvent(
        new StorageEvent('storage', { key: 'astelume.theme', newValue: 'light' }),
      ),
    )
    expect(root.dataset.theme).toBe('light')
    await user.click(screen.getByRole('button', { name: '流畅' }))
    expect(root.dataset.motion).toBe('fluid')
    expect(JSON.parse(localStorage.getItem(APPEARANCE_KEY)!)).toMatchObject({ motion: 'fluid' })
  })

  it('honors a live system motion override without rewriting the fluid preference', () => {
    const callbacks = new Set<() => void>()
    const mq = {
      matches: true,
      addEventListener: (_: string, fn: () => void) => callbacks.add(fn),
      removeEventListener: (_: string, fn: () => void) => callbacks.delete(fn),
    }
    vi.stubGlobal('matchMedia', (name: string) =>
      name.includes('reduced-motion') ? mq : { matches: false },
    )
    const { result, unmount } = renderHook(() => useAppearance())
    expect(result.current.appearance).toMatchObject({ motion: 'fluid', reasoningNebula: true })
    expect(document.documentElement.dataset.motion).toBe('minimal')
    mq.matches = false
    act(() => callbacks.forEach((fn) => fn()))
    expect(document.documentElement.dataset.motion).toBe('fluid')
    unmount()
    expect(callbacks.size).toBe(0)
  })
})

it('anchors the reasoning dialog to a fixed edge, freezes the capsule and never stores a drag preview', async () => {
  history.replaceState(null, '', '/')
  const user = userEvent.setup()
  render(
    <AppShell
      adapter={new WebPlatformAdapter('web', async () => new Response(null, { status: 503 }))}
    />,
  )
  await screen.findByText('你好，今天想探索什么？', {}, { timeout: 5000 })
  const trigger = screen.getByRole('button', { name: /^思考 ·/ })
  const rect = vi.fn(() => ({
    left: 120,
    right: 215,
    top: 610,
    bottom: 654,
    width: 95,
    height: 44,
  }))
  Object.assign(trigger, { getBoundingClientRect: rect })
  await user.click(trigger)
  const dialog = await screen.findByRole('dialog', { name: '思考设置' })
  const local = within(dialog)
  const slider = local.getByRole('slider')
  expect(dialog.style.left).toBe('120px')
  expect(slider.parentElement).toHaveAttribute('data-nebula', 'true')
  await user.click(local.getByRole('switch', { name: '解锁网关扩展' }))
  await user.click(local.getByRole('checkbox', { name: /Ultra/ }))
  expect(local.getByRole('group', { name: '档位勾选' })).toBeVisible()
  expect(local.getByRole('button', { name: '档位勾选 · 3' })).toBeVisible()
  expect(
    dialog.textContent +
      Array.from(dialog.querySelectorAll('[aria-label]'), (el) =>
        el.getAttribute('aria-label'),
      ).join(''),
  ).not.toContain('CCS')
  const before = trigger.textContent
  const memory = localStorage.getItem('astelume.reasoning.memory.v1')
  Object.assign(slider, { getBoundingClientRect: () => ({ width: 244, left: 10, height: 44 }) })
  fireEvent.pointerDown(slider, { pointerId: 1, button: 0, clientX: 54 })
  rect.mockReturnValue({ left: 290, right: 438, top: 401, bottom: 445, width: 148, height: 44 })
  const previousTop = dialog.style.bottom
  for (const clientX of [112, 135, 164, 179, 200, 221]) {
    fireEvent.pointerMove(slider, { pointerId: 1, clientX })
    window.dispatchEvent(new Event('resize'))
    expect(dialog.style.left).toBe('120px')
    expect(dialog.style.bottom).toBe(previousTop)
    expect(trigger.textContent).toBe(before)
    expect(localStorage.getItem('astelume.reasoning.memory.v1')).toBe(memory)
  }
  expect(slider).toHaveAttribute('aria-valuetext', 'Ultra · 网关扩展')
  fireEvent.pointerUp(slider, { pointerId: 1, clientX: 221 })
  await waitFor(() => expect(trigger).toHaveAttribute('data-value', 'ultra'))
  expect(dialog.style.left).toBe('120px')
  expect(localStorage.getItem('astelume.reasoning.memory.v1')).toContain('ultra')
})
