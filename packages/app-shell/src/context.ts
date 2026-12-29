import { createContext, useContext } from 'react'
import type { ApiKey, Model } from '@astelume/core-sdk'
import type { PlatformAdapter } from '@astelume/platform-bridge'
import type { Gateway } from './gateway'
import type { Wallet } from './ledger'

import type { Page } from './routes'
export type { Page } from './routes'
export type ModelTarget = Model & { selectedGroup?: string }
export type Destination =
  | { page: 'keys'; section: 'logs' | 'topup' }
  | { page: 'settings'; section: 'check' | 'gateway' }
  | { page: 'models' | 'eval' | 'studio'; model: string; group?: string }
  | { page: 'workbench'; draft: string; voice?: boolean }
interface AppContext {
  openShortcuts: () => void
  destination?: Destination
  openDestination: (next: Destination) => void
  clearDestination: () => void
  adapter: PlatformAdapter
  personal: ReturnType<typeof import('./personal').usePersonal>
  tasks: import('@astelume/platform-bridge').AsyncTaskQueue
  monitor: ReturnType<typeof import('./useTaskMonitor').useTaskMonitor>
  remoteTasks: { id: string; label: string }[]
  observeRemote: (items: { id: string; label: string }[] | null) => void
  openTask: (page: 'remote' | 'studio', id: string) => void
  focusTask?: string
  navigate: (page: Page) => void
  notify: import('@astelume/ui-kit').Notify
  copy: (text: string, label?: string) => Promise<void>
  gateway: Gateway
  session: Gateway['session']
  wallet: Wallet
  tryModel: (model: Model, group?: string, peers?: ModelTarget[]) => void
  selectedModel: (ModelTarget & { peers?: ModelTarget[] }) | null
  selectedKey: ApiKey | null
  connect: (key?: ApiKey) => void
}
export const ShellContext = createContext<AppContext | null>(null)
export function useShell() {
  const ctx = useContext(ShellContext)
  if (!ctx) throw new Error('Missing shell provider')
  return ctx
}
