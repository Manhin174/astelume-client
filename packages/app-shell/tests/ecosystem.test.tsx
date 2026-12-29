// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { EcosystemSwitcher } from '../src/GatewayActions'

const openExternal = vi.fn(async (_url: string) => {})
const notify = vi.fn()
const adapter = { runtime: 'web', shell: { openExternal } }
vi.mock('../src/context', () => ({ useShell: () => ({ adapter, notify }) }))
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const urls = [
  'https://astelume.cc.cd/',
  'https://astelume.cc.cd/dashboard/overview',
  'https://sub.astelume.cc.cd/',
  'https://astelume.cc.cd/account/',
  'https://astelume.cc.cd/downloads/client/',
]

it.each(['web', 'pwa', 'tauri-desktop', 'tauri-android'])(
  'switches sites on %s only on explicit action',
  async (runtime) => {
    adapter.runtime = runtime
    const native = runtime.startsWith('tauri-')
    const user = userEvent.setup()
    render(<EcosystemSwitcher compact />)
    const toggle = screen.getByRole('button', { name: '生态切换' })
    await user.click(toggle)
    const sites = screen.getByRole('navigation', { name: '生态切换' })
    expect(Array.from(sites.children, (el) => el.textContent)).toEqual([
      '生态总站',
      'API 中转',
      'AI 工作台',
      '全球网络',
      '统一账户',
      '客户端下载',
    ])
    const current = within(sites).getByText('AI 工作台')
    expect(current).toHaveAttribute('aria-current', 'page')
    expect(current.closest('a,button')).toBeNull()
    await user.click(current)
    expect(openExternal).not.toHaveBeenCalled()
    if (native) {
      expect(within(sites).queryByRole('link')).toBeNull()
      for (const [i, url] of urls.entries()) {
        if (toggle.getAttribute('aria-expanded') === 'false') await user.click(toggle)
        const menu = screen.getByRole('navigation')
        await user.click(within(menu).getAllByRole('button')[i]!)
        expect(openExternal).toHaveBeenNthCalledWith(i + 1, url)
        expect(toggle).toHaveFocus()
      }
      expect(openExternal).toHaveBeenCalledTimes(5)
      expect(notify).not.toHaveBeenCalled()
    } else {
      expect(sites).toBeVisible()
      const links = screen.getAllByRole('link')
      expect(links.map((el) => el.getAttribute('href'))).toEqual(urls)
      expect(links[2]).toHaveAttribute('rel', 'noopener noreferrer')
      expect(links[2]).toHaveAttribute('referrerpolicy', 'no-referrer')
      await user.tab()
      await user.keyboard('{Escape}')
      expect(toggle).toHaveFocus()
      expect(toggle).toHaveAttribute('aria-expanded', 'false')
      await user.click(toggle)
      await user.click(document.body)
      expect(screen.queryByRole('navigation')).toBeNull()
    }
  },
)
