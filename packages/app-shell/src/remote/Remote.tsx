import { useCallback, useEffect, useState } from 'react'
import { StatusPill } from '@astelume/ui-kit'
import type { RemoteHost } from '@astelume/core-sdk'
import { useShell } from '../context'
import { PageHeading } from '../shared'
import { HostPanel } from './HostPanel'
import { PairHost, HostTemplate, DesktopLinks } from './Setup'
import '../utilities.css'
import './remote.css'
export default function Remote() {
  const { adapter, notify } = useShell()
  const { service } = adapter.capabilities.remote
  const [host, setHost] = useState<RemoteHost>()
  const reload = useCallback(async () => {
    if (!service) return
    try {
      const [first] = await service.hosts()
      setHost(first)
      adapter.capabilities.remote.state = first ? 'available' : 'permission_required'
    } catch {
      notify('请先解锁系统密钥链')
    }
  }, [service, adapter, notify])
  useEffect(() => {
    void reload()
  }, [reload])
  return (
    <>
      <PageHeading title="远控工作台" meta={<StatusPill>BYO · 自有通道</StatusPill>} />
      <div className="stack remote-workspace">
        {host && service ? (
          <HostPanel key={host.id} host={host} service={service} reload={reload} />
        ) : (
          <div className="remote-grid">
            <PairHost service={service} reload={reload} />
            <HostTemplate />
          </div>
        )}
        <DesktopLinks />
      </div>
    </>
  )
}
