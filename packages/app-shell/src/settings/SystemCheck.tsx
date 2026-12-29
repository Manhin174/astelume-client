import { useEffect, useRef, useState } from 'react'
import { HeartPulse, RefreshCw } from 'lucide-react'
import { ModalDrawer, OpticalButton, Skeleton } from '@astelume/ui-kit'
import { activeToken } from '@astelume/core-sdk'
import { SectionTitle } from '../shared'
import { useShell } from '../context'
import { clientVersion, refreshShell, runDiagnostics, type Check } from './diagnostics'

const sessions = {
  disabled: '非同源或未启用',
  checking: '同步中',
  anonymous: '未登录',
  error: '同步失败',
  authenticated: '已登录',
}
export function SystemCheck() {
  const { gateway, destination, clearDestination, notify } = useShell()
  const { client, session, account } = gateway
  const panel = useRef<HTMLElement>(null)
  const [report, setReport] = useState<{ client: typeof client; rows: Check[] }>()
  const [loading, setLoading] = useState(false)
  const [review, confirm] = useState(false)
  const [clearing, setClearing] = useState(false)
  const pending = useRef(false)
  const dedicated = account?.tokens.find((t) => t.isDedicated)
  const dedicatedState = !account
    ? '请先同源登录'
    : !dedicated
      ? '未创建'
      : !activeToken(dedicated)
        ? '已停用或过期'
        : account.token?.id === dedicated.id
          ? gateway.hasKey
            ? '已启用'
            : '凭据未就绪'
          : '可用，未选用'
  const local: Check[] = [
    { name: '当前网关', detail: gateway.redact(client.baseUrl) },
    { name: '同源会话', detail: sessions[session.status] },
    { name: '工作台专属密钥', detail: dedicatedState },
    { name: '推理配置', detail: gateway.demo ? '本地演示' : gateway.hasKey ? '已就绪' : '待设置' },
  ]
  async function run() {
    if (pending.current || gateway.loading) return
    pending.current = true
    setLoading(true)
    try {
      const rows = await runDiagnostics(client)
      setReport({ client, rows })
    } catch {
      notify('自检未完成，请检查本地存储和网络权限。', { tone: 'negative' })
    } finally {
      pending.current = false
      setLoading(false)
    }
  }
  async function clear() {
    setClearing(true)
    try {
      gateway.invalidateCatalog()
      await refreshShell()
    } catch {
      setClearing(false)
      confirm(false)
      notify(
        navigator.onLine === false
          ? '请联网后刷新，以便重新缓存客户端。'
          : '无法完成刷新，请检查浏览器的存储及服务权限。',
        { tone: 'negative' },
      )
    }
  }
  useEffect(() => {
    if (destination?.page !== 'settings' || destination.section !== 'check' || gateway.loading)
      return
    panel.current?.focus({ preventScroll: true })
    panel.current?.scrollIntoView?.({ block: 'start' })
    clearDestination()
    void run()
  }, [destination, gateway.loading])
  return (
    <section
      className="panel padded stack system-check"
      tabIndex={-1}
      aria-label="系统健康自检"
      ref={panel}
    >
      <SectionTitle title="系统健康自检" icon={HeartPulse}>
        <span className="tag mono">v{clientVersion}</span>
      </SectionTitle>
      <p className="subtle">
        并行读取当前网关的公开状态与定价目录，检查登录、密钥、本地存储和离线缓存。不会提交推理请求。
      </p>
      <OpticalButton
        variant="tint"
        disabled={loading || gateway.loading || clearing}
        onClick={() => void run()}
      >
        <HeartPulse size={16} />
        {loading ? '正在自检…' : '一键系统健康自检'}
      </OpticalButton>
      {loading ? (
        <div role="status" aria-label="自检中" className="stack">
          <Skeleton height={20} />
          <Skeleton height={20} width="75%" />
        </div>
      ) : (
        report?.client === client && (
          <dl className="system-report" aria-label="系统自检报告" aria-live="polite">
            {[...report.rows.slice(0, 2), ...local, ...report.rows.slice(2)].map((item) => (
              <div key={item.name}>
                <dt>{item.name}</dt>
                <dd data-ok={item.ok}>{item.detail}</dd>
              </div>
            ))}
          </dl>
        )
      )}
      <OpticalButton disabled={loading || clearing} onClick={() => confirm(true)}>
        <RefreshCw size={15} />
        清除目录缓存并刷新客户端
      </OpticalButton>
      {review && (
        <ModalDrawer
          title="刷新客户端"
          mode="modal"
          onClose={() => {
            if (!clearing) confirm(false)
          }}
          footer={
            <>
              <OpticalButton disabled={clearing} onClick={() => confirm(false)}>
                取消
              </OpticalButton>
              <OpticalButton variant="primary" disabled={clearing} onClick={() => void clear()}>
                确认刷新客户端
              </OpticalButton>
            </>
          }
        >
          <div className="stack">
            <p>
              将清除模型目录缓存，注销本工作台的旧 Service Worker
              并重载。已保存的会话、密钥和偏好会保留。
            </p>
            <p className="signal">
              未保存的草稿和正在生成的回答可能丢失，远端任务可能继续计费。请先保存工作并保持联网。
            </p>
          </div>
        </ModalDrawer>
      )}
    </section>
  )
}
