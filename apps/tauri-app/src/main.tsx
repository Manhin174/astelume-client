import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './base.css'
import { AppShell } from '@astelume/app-shell'
import { detectPlatformAdapter } from '@astelume/platform-bridge'

const adapter = detectPlatformAdapter()
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppShell adapter={adapter} />
  </StrictMode>,
)
