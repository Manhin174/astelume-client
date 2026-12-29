import { TriangleAlert } from 'lucide-react'
import { OpticalButton } from '@astelume/ui-kit'
import { protocolNames, type FailureKind } from '@astelume/core-sdk'
import { useShell } from '../context'
import type { AnswerProps } from './Message'

const reasons: Record<FailureKind, [string, string]> = {
  limited: ['请求限流 · HTTP 429', '请求过于频繁。稍后再试，或改用其他健康分组。'],
  server: ['网关服务异常 · 5xx', '上游服务暂时无法完成推理，可改用其他分组。'],
  timeout: ['推理请求超时', '上游响应过慢或连接中断，已保留收到的内容。'],
  quota: ['可用额度不足', '请核对账号余额和当前密钥的额度上限。'],
  auth: ['密钥或权限异常', '请检查密钥有效期、模型白名单与分组权限。'],
  group: ['分组未授权或不可用', '当前密钥无法使用此线路，请检查绑定或更换分组。'],
  protocol: ['请求协议不匹配', '请核对模型、端点和网关地址。换协议将恢复默认思考并关闭联网搜索。'],
}

export default function Failover({
  chat,
  message: m,
  retry,
  protocol,
}: Pick<AnswerProps, 'chat' | 'message' | 'retry' | 'protocol'>) {
  const { navigate, openDestination } = useShell()
  if (!m.failure) return null
  return (
    <div className="failover" role="alert">
      <strong>
        <TriangleAlert size={16} /> {reasons[m.failure][0]}
      </strong>
      <p>{reasons[m.failure][1]}</p>
      {(retry || protocol) && <p>保留原问题和上下文。重试可能再次计费。</p>}
      <div className="row wrap">
        {retry && (
          <OpticalButton disabled={chat.busy} variant="tint" onClick={() => chat.retry(m)}>
            切换下一可用分组并重试 · {retry}
          </OpticalButton>
        )}
        {protocol && (
          <OpticalButton disabled={chat.busy} variant="tint" onClick={() => chat.retry(m)}>
            切换协议重试 · {protocolNames[protocol]}
          </OpticalButton>
        )}
        {m.failure === 'quota' && (
          <OpticalButton
            variant="tint"
            onClick={() => openDestination({ page: 'keys', section: 'topup' })}
          >
            去充值
          </OpticalButton>
        )}
        {['quota', 'group', 'auth'].includes(m.failure) && (
          <OpticalButton onClick={() => navigate('keys')}>检查密钥</OpticalButton>
        )}
        {!protocol && m.failure === 'protocol' && (
          <OpticalButton onClick={() => navigate('models')}>查看支持的协议</OpticalButton>
        )}
        {!retry && ['limited', 'server', 'timeout'].includes(m.failure) && (
          <small>当前模型没有其他可用分组，可更换模型或稍后重试。</small>
        )}
      </div>
    </div>
  )
}
