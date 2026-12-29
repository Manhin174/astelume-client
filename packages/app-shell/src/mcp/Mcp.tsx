import { useCallback, useEffect, useRef, useState } from 'react'
import { RefreshCw, ShieldCheck } from 'lucide-react'
import { StatusPill, OpticalButton } from '@astelume/ui-kit'
import type { McpCatalog, McpSource } from '@astelume/core-sdk'
import type { McpReport } from '@astelume/platform-bridge'
import { useShell } from '../context'
import { PageHeading, SectionTitle, Busy } from '../shared'
import { Catalog, Native } from './Native'
import { LocalFile, Portable } from './Portable'
import '../utilities.css'
import './mcp.css'
export default function Mcp() {
  const { adapter } = useShell()
  const { service } = adapter.capabilities.mcp
  const [catalog, setCatalog] = useState<McpCatalog>()
  const [reports, setReports] = useState<McpReport[]>([])
  const [source, setSource] = useState<McpSource>()
  const [scanning, setScanning] = useState(!!service)
  const [error, setError] = useState('')
  const ticket = useRef(0)
  const refresh = useCallback(async () => {
    if (!service) return
    const id = ++ticket.current
    setScanning(true)
    try {
      const data = await service.scan()
      if (ticket.current !== id) return
      setError('')
      setReports(data)
      setSource(
        (previous) => previous ?? data.find((r) => r.servers.length)?.source ?? data[0]?.source,
      )
      adapter.capabilities.mcp.state = data.some((item) => item.status === 'blocked')
        ? 'degraded'
        : 'available'
    } catch {
      if (ticket.current !== id) return
      setReports([])
      setError('暂时无法读取本机 MCP 配置，请稍后重试。')
      adapter.capabilities.mcp.state = 'degraded'
    } finally {
      if (ticket.current === id) setScanning(false)
    }
  }, [adapter, service])
  useEffect(() => {
    void refresh()
    return () => {
      ticket.current++
    }
  }, [refresh])
  const report = reports.find((item) => item.source === source)
  return (
    <>
      <PageHeading title="MCP 管理" meta={<StatusPill>默认只读</StatusPill>}>
        {service && (
          <OpticalButton disabled={scanning} onClick={() => void refresh()}>
            <RefreshCw size={15} />
            重新扫描
          </OpticalButton>
        )}
      </PageHeading>
      <div className="stack mcp-workspace">
        {error && (
          <p role="alert" className="signal">
            {error}
          </p>
        )}
        {scanning && !report && <Busy text="只读扫描受控路径" />}
        {service && report && (
          <Native
            key={report.source}
            report={report}
            reports={reports}
            changeSource={setSource}
            service={service}
            refresh={refresh}
            scanning={scanning}
          />
        )}
        {!service && (
          <div className="mcp-grid">
            <div className="stack">
              <LocalFile onRead={setCatalog} />
              {catalog ? (
                <Catalog catalog={catalog} />
              ) : (
                <section className="panel padded stack">
                  <SectionTitle title="访问边界" icon={ShieldCheck} />
                  <div className="utility-result">
                    <strong>只显示服务摘要</strong>
                    <p>环境变量值、请求头、命令与参数内容均会隐藏。预览不会发送网络请求。</p>
                  </div>
                  <p className="subtle">
                    桌面端支持 Claude Code、Codex 和
                    Cursor。每次修改、回滚与单服务测试都需要单独确认。
                  </p>
                </section>
              )}
            </div>
            <Portable catalog={catalog} locked={false} />
          </div>
        )}
      </div>
    </>
  )
}
