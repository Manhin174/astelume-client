// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'

const script = readFileSync('scripts/gateway-bridge-v2.js', 'utf8')
const origin = 'https://astelume.cc.cd'
const frame = () => new Promise((r) => setTimeout(r, 10))
afterEach(() => document.body.replaceChildren())
function setup(host = origin) {
  const iframe = document.createElement('iframe')
  document.body.append(iframe)
  const doc = iframe.contentDocument!
  doc.head.innerHTML = '<base href="' + host + '/">'
  doc.body.innerHTML =
    '<aside><nav><a href="/playground">操场</a><a href="/keys">密钥</a></nav></aside><form><button>确定</button></form>'
  const win = Object.assign(new EventTarget(), {
    open: vi.fn(),
    top: null as unknown,
    navigation: new EventTarget(),
  })
  win.top = win
  const location = {
    origin: host,
    href: host + '/keys',
    pathname: '/keys',
    search: '',
    assign: vi.fn(),
    reload: vi.fn(),
  }
  const run = () =>
    new Function('window', 'document', 'location', 'Element', 'requestAnimationFrame', script)(
      win,
      doc,
      location,
      iframe.contentWindow!.Element,
      (callback: () => void) => setTimeout(callback, 0),
    )
  run()
  function click(href: string, options: MouseEventInit = {}) {
    const a = doc.createElement('a')
    a.href = href
    a.innerHTML = '<span>入口</span>'
    doc.body.append(a)
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, ...options })
    let routed = false
    a.addEventListener('click', (e) => {
      routed = true
      e.preventDefault()
    })
    a.firstElementChild!.dispatchEvent(event)
    return routed
  }
  return { doc, win, location, run, click }
}
it('mounts once at the top across rerenders and drawer mounts, leaving /keys actions intact', async () => {
  const { doc, run } = setup()
  run()
  const nav = doc.querySelector('nav')!
  for (let i = 0; i < 5; i++) nav.prepend(doc.createElement('span'))
  doc.body.insertAdjacentHTML(
    'beforeend',
    '<div role="dialog"><nav><a href="/keys">密钥</a></nav></div>',
  )
  await frame()
  expect(nav.firstElementChild?.getAttribute('href')).toBe('/client/')
  expect(nav.querySelectorAll('.astelume-entry')).toHaveLength(1)
  expect(doc.querySelectorAll('.astelume-entry')).toHaveLength(2)
  expect(nav.querySelector('[href="/playground"]')?.hasAttribute('data-astelume-legacy')).toBe(true)
  expect(nav.querySelector('[href="/keys"]')?.outerHTML).toBe('<a href="/keys">密钥</a>')
  expect(doc.querySelector('form')?.innerHTML).toBe('<button>确定</button>')
})
it('uses one entry for sibling nav sections and preserves new-tab chat navigation', async () => {
  const { doc, click, win } = setup()
  const aside = doc.querySelector('aside')!
  aside.insertAdjacentHTML('afterbegin', '<nav><a href="/dashboard/overview">概览</a></nav>')
  await frame()
  expect(aside.querySelectorAll('.astelume-entry')).toHaveLength(1)
  expect(aside.firstElementChild?.firstElementChild?.className).toBe('astelume-entry')
  expect(click('/chat/foo', { ctrlKey: true })).toBe(false)
  expect(win.open).toHaveBeenCalledWith('/client/', '_blank', 'noopener,noreferrer')
})
it('adapts to icon mode and retains an accessible name', async () => {
  const { doc } = setup()
  const aside = doc.querySelector('aside')!
  const entry = doc.querySelector('.astelume-entry')!
  aside.dataset.collapsible = 'icon'
  await frame()
  expect(entry.hasAttribute('data-icon')).toBe(true)
  expect(entry.getAttribute('aria-label')).toBe('Astelume 工作台')
  expect(entry.getAttribute('title')).toBe('Astelume 工作台')
  expect(iframeStyle(entry)).toBe('none')
  delete aside.dataset.collapsible
  await frame()
  expect(entry.hasAttribute('data-icon')).toBe(false)
})
function iframeStyle(el: Element) {
  return el.ownerDocument.defaultView!.getComputedStyle(el.querySelector('span')!).display
}
it('captures only same-origin chat and playground routes', () => {
  const { click, location } = setup()
  for (const p of ['/playground', '/playground/', '/chat', '/chat/abc?a=2']) {
    expect(click(p)).toBe(false)
    expect(location.assign).toHaveBeenLastCalledWith('/client/')
  }
  for (const p of ['/chatty', '/playground/x', '/keys', 'https://other.test/chat'])
    expect(click(p)).toBe(true)
  expect(location.assign).toHaveBeenCalledTimes(4)
})
it('preserves landing hash, ignores query and modifier clicks, and handles history navigation', () => {
  const { click, location, win, doc } = setup()
  expect(click('/#info')).toBe(false)
  expect(location.assign).toHaveBeenCalledWith('/#info')
  expect(click('/?x=1')).toBe(true)
  expect(click('/', { ctrlKey: true })).toBe(true)
  location.pathname = '/'
  win.dispatchEvent(new Event('popstate'))
  win.navigation.dispatchEvent(new Event('currententrychange'))
  win.dispatchEvent(new Event('pageshow'))
  doc.body.id = 'home'
  win.dispatchEvent(new Event('pageshow'))
  expect(location.reload).toHaveBeenCalledTimes(3)
})
it('does nothing on a different origin', () => {
  const { doc, click } = setup('https://other.test')
  expect(doc.querySelector('.astelume-entry')).toBeNull()
  expect(click('/playground')).toBe(true)
})
