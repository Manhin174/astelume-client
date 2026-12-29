import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './base.css'
import { AppShell } from '@astelume/app-shell'
import { browserAdapter, type PlatformAdapter } from '@astelume/platform-bridge'

import { webTransport } from './transport'

// A browser tab never needs native plugin bindings. A hosted desktop WebView
// still uses native controls and must never opt in to the cookie transport.
function mount(adapter: PlatformAdapter) {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <AppShell adapter={adapter} />
    </StrictMode>,
  )
}
if ('__TAURI_INTERNALS__' in window || '__TAURI__' in window) {
  void import('@astelume/platform-bridge/tauri').then(({ TauriPlatformAdapter }) =>
    mount(
      new TauriPlatformAdapter(
        /Android/i.test(navigator.userAgent) ? 'tauri-android' : 'tauri-desktop',
      ),
    ),
  )
} else mount(browserAdapter(webTransport))
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    const base = import.meta.env.BASE_URL || '/'
    const firstChat =
      !navigator.serviceWorker.controller && ['', '#chat', '#workbench'].includes(location.hash)
    void navigator.serviceWorker
      .register(base + 'sw.js', { scope: base, updateViaCache: 'none' })
      .then(async () => {
        if (!firstChat) return
        const { active } = await navigator.serviceWorker.ready
        if (active) {
          const channel = new MessageChannel()
          channel.port1.onmessage = () => channel.port1.close()
          active.postMessage('astelume:visited-chat', [channel.port2])
        }
      })
      .catch(() => {
        // Network access remains usable when the browser disallows offline storage.
        document.documentElement.dataset.offlineCache = 'unavailable'
      })
  })
}
