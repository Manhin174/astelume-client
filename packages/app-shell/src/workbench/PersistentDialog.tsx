import { useState, useRef } from 'react'
import { ModalDrawer, OpticalButton } from '@astelume/ui-kit'
import { redactPrivate, type PersistentFormat } from '@astelume/core-sdk'
import { useShell } from '../context'
import { SelectField } from '../shared'
import { useTaskGateway } from '../capability/useTaskGateway'
import type { PersistentProps } from './Persistent'

export default function PersistentDialog({
  prompt: initial,
  close,
  model,
  group,
  fallbacks,
  conversationId,
  onDone,
  disabled,
  format,
  setFormat,
}: PersistentProps & {
  format: PersistentFormat
  setFormat: (next: PersistentFormat) => void
  close: () => void
}) {
  const { tasks, navigate, notify, gateway } = useShell()
  const client = useTaskGateway()
  const official = new URL(gateway.settings.baseUrl).hostname === 'api.openai.com'
  const [question, setQuestion] = useState('')
  const prompt = initial || question.trim()
  const [error, setError] = useState('')
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  const safePrompt = gateway.redact(redactPrivate(prompt))
  async function enqueue() {
    if (pending.current || disabled || !prompt.trim() || (!gateway.demo && !client)) return
    if (
      gateway.containsSecret(safePrompt) ||
      (gateway.sessionModels && !gateway.sessionModels.some((m) => m.id === model))
    ) {
      setError('请检查输入中的凭据和当前密钥允许的模型。')
      return
    }
    pending.current = true
    setBusy(true)
    setError('')
    try {
      await tasks.enqueue(
        {
          kind: 'persistent',
          model,
          prompt: safePrompt,
          conversationId,
          format: official ? 'openai' : format,
        },
        client
          ? { source: 'live', confirmed: true, gateway: client.forGroup(group, fallbacks) }
          : { source: 'demo' },
      )
      close()
      onDone()
      navigate('studio')
      notify(client ? '已提交，请在工坊核对回执' : '已创建本地演示任务')
    } catch {
      setError('任务未能入队。请检查敏感内容、参数长度和本地存储。')
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  return (
    <ModalDrawer
      title="以异步持续思考提交"
      mode="modal"
      onClose={() => {
        if (!busy) close()
      }}
    >
      <div className="stack">
        <code>
          {model} · {group || 'auto'} · background
        </code>
        <p>
          本次仅使用输入内容和挂载资料。不会发送历史会话、系统提示词、温度或流式思考设置。结果可从多模态工坊导入此会话。
        </p>
        <div className="field">
          <span>持续思考格式</span>
          <SelectField<PersistentFormat>
            label="持续思考格式"
            value={official ? 'openai' : format}
            disabled={busy || official}
            onChange={setFormat}
            options={[
              { value: 'gateway', label: '网关兼容 · effort = persistent' },
              { value: 'openai', label: 'OpenAI · experimental · 24h' },
            ]}
          />
        </div>
        <small>
          OpenAI 格式包含 clock 工具。请确认网关与模型支持所选格式，失败不会改用其他格式。
        </small>
        {safePrompt !== prompt && (
          <small className="signal">
            检测到敏感内容。后台任务仅提交并保存以下打码副本，请核对后再确认。
          </small>
        )}
        {initial ? (
          <p className="async-prompt">{safePrompt}</p>
        ) : (
          <label className="field">
            持续思考问题
            <textarea
              className="input"
              value={question}
              disabled={busy}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="请描述需要长时间研究的问题"
              rows={4}
            />
            {safePrompt !== prompt && <span className="async-prompt">{safePrompt}</span>}
          </label>
        )}
        {disabled && <p role="alert">请先移除图片或等待当前任务结束后再提交。</p>}
        {client ? (
          <p className="signal">
            内容将交给 {client.baseUrl}{' '}
            在后台处理，可能产生持续费用并在服务端留存。关闭客户端不会取消远端任务。
          </p>
        ) : (
          <p>本地演示 · 不发出网关请求，不产生费用。</p>
        )}
        {error && (
          <p className="signal" role="alert">
            {error}
          </p>
        )}
        <OpticalButton
          variant="primary"
          disabled={busy || disabled || !prompt || (!client && !gateway.demo)}
          onClick={() => void enqueue()}
        >
          {client ? '确认提交可能计费的持续思考' : '提交演示任务'}
        </OpticalButton>
      </div>
    </ModalDrawer>
  )
}
