import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import {
  ArrowUpRight,
  Cable,
  Check,
  ChevronDown,
  Download,
  Globe,
  House,
  LayoutGrid,
  LogOut,
  MessageSquareText,
  Wallet,
} from 'lucide-react'
import { DEFAULT_GATEWAY } from '@astelume/core-sdk'
import { LiquidGlassSurface, ModalDrawer, OpticalButton } from '@astelume/ui-kit'
import { useShell } from './context'

const dashboard = DEFAULT_GATEWAY + '/dashboard/overview'
const account = DEFAULT_GATEWAY + '/account/'
const sites = [
  { label: '生态总站', url: DEFAULT_GATEWAY + '/', icon: House },
  { label: 'API 中转', url: dashboard, icon: Cable },
  { label: 'AI 工作台', url: null, icon: MessageSquareText },
  { label: '全球网络', url: 'https://sub.astelume.cc.cd/', icon: Globe },
  { label: '统一账户', url: account, icon: Wallet },
  { label: '客户端下载', url: DEFAULT_GATEWAY + '/downloads/client/', icon: Download },
]

function SiteLink({
  url,
  label,
  className,
  newTab,
  children,
  onChoose,
}: {
  url: string
  label: string
  className?: string
  newTab?: boolean
  children: ReactNode
  onChoose?: () => void
}) {
  const { adapter, notify } = useShell()
  if (adapter.runtime.startsWith('tauri-'))
    return (
      <button
        type="button"
        className={className}
        aria-label={label}
        onClick={() => {
          onChoose?.()
          void adapter.shell.openExternal(url).catch(() => notify('无法打开' + label))
        }}
      >
        {children}
      </button>
    )
  return (
    <a
      className={className}
      aria-label={label}
      href={url}
      referrerPolicy="no-referrer"
      target={newTab ? '_blank' : undefined}
      rel="noopener noreferrer"
      onClick={onChoose}
    >
      {children}
    </a>
  )
}

export function AccountLink({
  network = false,
  wallet = false,
  label = network ? '打开账户网络中心' : '统一账户',
  className = 'login-link',
}: {
  network?: boolean
  wallet?: boolean
  label?: string
  className?: string
}) {
  const url = account + (network ? 'network/' : wallet ? 'wallet/' : '')
  return (
    <SiteLink url={url} label={label} className={'account-link ' + className} newTab={wallet}>
      {network ? <ArrowUpRight size={16} /> : <Wallet size={16} />}
      <span>{label}</span>
    </SiteLink>
  )
}

export function GatewayLink({ className }: { className?: string }) {
  return (
    <SiteLink url={dashboard} label="API 中转" className={className}>
      <span>API 中转</span>
      <ArrowUpRight size={16} />
    </SiteLink>
  )
}

export function EcosystemSwitcher({ compact = false }: { compact?: boolean }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  function close() {
    setOpen(false)
    trigger.current?.focus()
  }
  useEffect(() => {
    if (!open) return
    function outside(event: Event) {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
    }
  }, [open])
  return (
    <div
      className="ecosystem"
      ref={root}
      onKeyDown={(e) => {
        if (open && e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          close()
        }
      }}
    >
      <button
        type="button"
        ref={trigger}
        aria-label="生态切换"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        data-tooltip={compact && !open ? '生态切换' : undefined}
        className="nav-entry ecosystem-trigger"
        onClick={() => setOpen(!open)}
      >
        <LayoutGrid size={compact ? 19 : 17} />
        {!compact && (
          <>
            生态切换
            <ChevronDown size={15} />
          </>
        )}
      </button>
      {open && (
        <LiquidGlassSurface
          id={id}
          role="navigation"
          aria-label="生态切换"
          className="ecosystem-sites"
        >
          {sites.map(({ label, url, icon: Icon }) =>
            url ? (
              <SiteLink key={label} url={url} label={label} onChoose={close}>
                <Icon size={16} />
                {label}
                <ArrowUpRight size={14} />
              </SiteLink>
            ) : (
              <div key={label} aria-current="page">
                <Icon size={16} />
                {label}
                <Check size={15} />
              </div>
            ),
          )}
        </LiquidGlassSurface>
      )}
    </div>
  )
}

export function LogoutButton() {
  const { gateway } = useShell()
  const [confirm, setConfirm] = useState(false)
  if (!gateway.account) return null
  return (
    <>
      <OpticalButton className="logout-button" onClick={() => setConfirm(true)}>
        <LogOut size={16} />
        退出登录
      </OpticalButton>
      {confirm && (
        <ModalDrawer
          mode="modal"
          title="退出登录？"
          onClose={() => setConfirm(false)}
          footer={
            <>
              <OpticalButton data-autofocus onClick={() => setConfirm(false)}>
                取消
              </OpticalButton>
              <OpticalButton
                variant="danger"
                onClick={() => {
                  setConfirm(false)
                  void gateway.logout()
                }}
              >
                确认退出登录
              </OpticalButton>
            </>
          }
        >
          <p>
            将退出中转站，同时通知统一账户中心退出，并清除其他工作台标签页的登录状态。本机历史和独立网关档案会保留。
          </p>
        </ModalDrawer>
      )}
    </>
  )
}
