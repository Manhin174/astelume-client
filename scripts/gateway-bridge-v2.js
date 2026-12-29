// Loaded only by the New API HTML shell. No storage or authentication access.
;(() => {
  const origin = 'https://astelume.cc.cd'
  const marker = 'astelume-gateway-bridge-v2'
  if (window.top !== window || location.origin !== origin || document.getElementById(marker)) return

  const isLanding = (url) => url.origin === origin && url.pathname === '/' && !url.search
  function destination(anchor) {
    try {
      return new URL(anchor.href, location.href)
    } catch {
      return null
    }
  }
  const isChat = (url) =>
    url.origin === origin && /^\/(?:playground\/?|chat(?:\/.*)?)$/.test(url.pathname)
  document.addEventListener(
    'click',
    (event) => {
      if (event.defaultPrevented || event.button !== 0 || event.altKey) return
      const anchor = event.target instanceof Element && event.target.closest('a[href]')
      if (!anchor || anchor.hasAttribute('download')) return
      const url = destination(anchor)
      if (!url || (!isLanding(url) && !isChat(url))) return
      const separate =
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        (anchor.target && anchor.target !== '_self')
      if (isLanding(url) && separate) return
      event.preventDefault()
      event.stopPropagation()
      if (separate) window.open('/client/', '_blank', 'noopener,noreferrer')
      else location.assign(isLanding(url) ? '/' + url.hash : '/client/')
    },
    true,
  )
  const ensureLandingDocument = () => {
    if (isLanding(location) && !document.getElementById('home')) location.reload()
  }
  window.addEventListener('popstate', ensureLandingDocument)
  window.addEventListener('pageshow', ensureLandingDocument)
  window.navigation?.addEventListener('currententrychange', ensureLandingDocument)

  const style = document.createElement('style')
  style.id = marker
  style.textContent = `
    [data-astelume-legacy] { display:none !important }
    .astelume-entry {
      display:flex; align-items:center; gap:10px; min-height:42px; flex:none;
      box-sizing:border-box; margin:6px; padding:7px 10px; border-radius:12px;
      font:600 14px/1.4 system-ui,sans-serif; text-decoration:none; color:inherit;
      background:linear-gradient(110deg, #629cf027,#4fd1c517);
      box-shadow:inset 0 0 0 1px #74acff40; overflow:hidden;
    }
    .astelume-entry svg { flex:none; filter:drop-shadow(0 2px 4px #318df43d) }
    .astelume-entry span { white-space:nowrap }
    .astelume-entry:hover { background-color:#74acff26 }
    .astelume-entry:focus-visible { outline:2px solid #4189e6; outline-offset:1px }
    .astelume-entry[data-icon] { margin-inline:0; padding-inline:0; justify-content:center }
    .astelume-entry[data-icon] span { display:none }
  `
  document.head.append(style)

  const containers = [
    'aside nav',
    'aside [role="navigation"]',
    '.sidebar nav',
    '.sidebar-nav',
    '[data-sidebar="sidebar"] nav',
    '[data-sidebar="content"]',
    '[data-slot="sidebar-content"]',
    '[role="dialog"] nav',
    '.semi-navigation-vertical .semi-navigation-list',
    '[data-slot="sidebar"] nav',
    '.sidebar [role="navigation"]',
    '[data-sidebar="sidebar"] [role="navigation"]',
  ].join(',')
  const collapsed = [
    '[data-collapsible="icon"]',
    '[data-state="collapsed"]',
    '[data-collapsed="true"]',
    '.sidebar-collapsed',
    '.collapsed',
    '.semi-navigation-collapsed',
  ].join(',')
  function mount(nav, sidebar) {
    let entry = sidebar.querySelector('.astelume-entry')
    if (!entry) {
      entry = document.createElement('a')
      entry.className = 'astelume-entry'
      entry.href = '/client/'
      entry.title = 'Astelume 工作台'
      entry.setAttribute('aria-label', entry.title)
      entry.innerHTML =
        '<svg aria-hidden="true" width="24" height="24" viewBox="0 0 32 32">' +
        '<path fill="#74acff" d="M16 0Q18 14 32 16Q18 18 16 32Q14 18 0 16Q14 14 16 0Z"/>' +
        '<path fill="#216ad5" d="M16 0V16H0Q14 14 16 0M16 32V16H32Q18 18 16 32"/>' +
        '<path fill="#52dad0" d="M16 7L20 16L16 25L12 16Z"/>' +
        '<path fill="white" d="M16 7V16L12 16ZM16 25V16L20 16Z"/></svg><span>Astelume 工作台</span>'
    }
    if (nav.firstElementChild !== entry) nav.prepend(entry)
    const width = nav.clientWidth
    entry.toggleAttribute('data-icon', !!nav.closest(collapsed) || (width > 0 && width < 100))
    for (const link of sidebar.querySelectorAll('a[href]:not(.astelume-entry)')) {
      const url = destination(link)
      link.toggleAttribute('data-astelume-legacy', !!url && isChat(url))
    }
  }
  function scan() {
    const seen = new Set()
    for (const nav of document.querySelectorAll(containers)) {
      if (nav.parentElement?.closest(containers)) continue
      const sidebar = nav.closest('aside,.sidebar,[data-sidebar="sidebar"],[role="dialog"]') || nav
      if (
        sidebar.matches('[role="dialog"]') &&
        !sidebar.querySelector(
          'a[href="/playground"], a[href="/keys"], a[href="/dashboard/overview"], a[href^="/chat"]',
        )
      )
        continue
      if (seen.has(sidebar)) continue
      seen.add(sidebar)
      mount(nav, sidebar)
    }
  }
  let scheduled = false
  function schedule() {
    if (scheduled) return
    scheduled = true
    requestAnimationFrame(() => {
      scheduled = false
      scan()
    })
  }
  scan()
  new MutationObserver(schedule).observe(document.body || document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class', 'data-state', 'data-collapsible', 'data-collapsed', 'href'],
  })
  window.addEventListener('resize', schedule)
  document.addEventListener('transitionend', (event) => {
    if (event.propertyName === 'width') schedule()
  })
})()
