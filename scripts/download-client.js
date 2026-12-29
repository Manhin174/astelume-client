import { bindOpticalEffects } from '../packages/ui-kit/src/effects'

// Runs in the generated page's head, before the stylesheet. No requests.
const html = document.documentElement
const dark = window.matchMedia?.('(prefers-color-scheme: dark)')
const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')
function preference(name, values, fallback) {
  try {
    const value = localStorage.getItem('astelume.' + name)
    if (values.includes(value)) return value
  } catch {
    // Storage may be blocked for a local copy.
  }
  return fallback
}
let localTheme
function apply() {
  const theme =
    localTheme || preference('theme', ['light', 'dark'], dark?.matches ? 'dark' : 'light')
  const motion = reduced?.matches
    ? 'minimal'
    : preference('motion', ['full', 'soft', 'minimal'], 'full')
  if (html.dataset.motion !== motion) html.dataset.motion = motion
  html.dataset.theme = theme
  html.dataset.accent = preference('accent', ['cobalt', 'pine', 'slate', 'amber'], 'cobalt')
  document
    .querySelector('meta[name=theme-color]')
    ?.setAttribute('content', theme === 'dark' ? '#0e121b' : '#f4f7fc')
  document.querySelector('#theme')?.setAttribute('aria-pressed', String(theme === 'dark'))
}
html.dataset.enhanced = 'true'
apply()
dark?.addEventListener?.('change', apply)
reduced?.addEventListener?.('change', apply)
window.addEventListener('storage', (event) => {
  if (
    event.key !== null &&
    !['astelume.theme', 'astelume.motion', 'astelume.accent'].includes(event.key)
  )
    return
  if (event.key === null || event.key === 'astelume.theme') localTheme = undefined
  apply()
})
document.addEventListener('DOMContentLoaded', () => {
  const toggle = document.querySelector('#menu')
  const header = document.querySelector('header')
  const toast = document.querySelector('#toast')
  const menu = (open) => toggle.setAttribute('aria-expanded', String(open))
  toggle.addEventListener('click', () => menu(toggle.getAttribute('aria-expanded') !== 'true'))
  document.addEventListener('click', (event) => {
    if (!toggle.contains(event.target)) menu(false)
  })
  header.addEventListener('focusout', (event) => {
    if (event.relatedTarget && !header.contains(event.relatedTarget)) menu(false)
  })
  header.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && toggle.getAttribute('aria-expanded') === 'true') {
      menu(false)
      toggle.focus()
    }
  })
  document.querySelector('#theme').addEventListener('click', () => {
    localTheme = html.dataset.theme === 'dark' ? 'light' : 'dark'
    try {
      localStorage.setItem('astelume.theme', localTheme)
    } catch {
      // Still switch for this window.
    }
    apply()
  })

  let timer
  let attempt = 0
  document.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-copy]')
    if (!button) return
    const id = ++attempt
    const value = button.dataset.copy
    clearTimeout(timer)
    toast.classList.remove('show')
    toast.textContent = ''
    try {
      await navigator.clipboard.writeText(value)
      if (attempt !== id) return
      toast.textContent = '已复制 PowerShell SHA-256 校验命令'
    } catch {
      if (attempt !== id) return
      const code = document.getElementById(button.getAttribute('aria-controls'))
      code.dataset.manual = 'true'
      code.focus()
      const range = document.createRange()
      range.selectNodeContents(code)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      toast.textContent =
        selection?.toString() === value ? '已选中命令，请手动复制' : '请手动复制下方命令'
    }
    toast.classList.add('show')
    timer = setTimeout(() => toast.classList.remove('show'), 2400)
  })

  apply()
  bindOpticalEffects(document)
})
