import { useState } from 'react'
import { Plus, Trash2, LockKeyhole, Server } from 'lucide-react'
import { OpticalButton, Switch } from '@astelume/ui-kit'
import { useShell } from '../context'
import { SelectField, protocolOptions } from '../shared'
import type { ChatProtocol } from '@astelume/core-sdk'
import './profiles.css'

export default function ProfilePicker({
  busy = false,
  close,
}: {
  busy?: boolean
  close?: () => void
}) {
  const { gateway, notify } = useShell()
  const [adding, add] = useState(false)
  const [endpoint, url] = useState('http://127.0.0.1:11434')
  const [protocol, setProtocol] = useState<ChatProtocol>('openai-chat')
  const [vision, toggle] = useState(false)
  const [working, wait] = useState(false)
  const [error, setError] = useState('')
  const [deleting, remove] = useState('')
  const disable = busy || working
  return (
    <div className="profiles stack">
      <div className="spread wrap">
        <h3 className="row">
          <Server size={16} />
          网关档案
        </h3>
        <OpticalButton
          disabled={disable}
          onClick={() => {
            add(!adding)
            setError('')
          }}
        >
          <Plus size={14} />
          {adding ? '收起配置' : '新增网关'}
        </OpticalButton>
      </div>
      {gateway.profiles.map((p) => (
        <div key={p.id} className="profile-choice">
          <button
            type="button"
            disabled={disable}
            aria-pressed={gateway.profileId === p.id}
            onClick={() => {
              gateway.switchProfile(p.id)
              close?.()
            }}
          >
            <strong>
              {p.id === 'primary' && <LockKeyhole size={13} />} {p.name}
            </strong>
            <small className="mono">{p.baseUrl}</small>
          </button>
          {!['primary', 'saved'].includes(p.id) && (
            <OpticalButton
              iconOnly
              variant="ghost"
              aria-label={'移除网关 ' + p.name}
              disabled={disable}
              onClick={() => remove(p.id)}
            >
              <Trash2 size={15} />
            </OpticalButton>
          )}
          {deleting === p.id && (
            <div className="row wrap">
              <small>保留历史，仅删除该配置与密钥。</small>
              <OpticalButton
                disabled={disable}
                onClick={() => {
                  wait(true)
                  void gateway
                    .removeProfile(p.id)
                    .catch(() => setError('无法删除配置'))
                    .finally(() => wait(false))
                }}
              >
                确认移除
              </OpticalButton>
              <OpticalButton onClick={() => remove('')}>取消</OpticalButton>
            </div>
          )}
        </div>
      ))}
      {adding && (
        <form
          className="stack"
          autoComplete="off"
          onSubmit={async (e) => {
            e.preventDefault()
            const data = new FormData(e.currentTarget)
            setError('')
            wait(true)
            try {
              await gateway.addProfile({
                name: String(data.get('name')),
                baseUrl: endpoint,
                apiKey: String(data.get('key')),
                models: String(data.get('models')).split(/[,，\s]+/),
                protocol,
                vision,
              })
              add(false)
              notify('已切换至独立网关')
              close?.()
            } catch (e) {
              setError(
                e instanceof Error && /^(请|仅|最多|配置|官方|远程|网关)/.test(e.message)
                  ? e.message
                  : '无法保存，请检查地址与安全存储',
              )
            } finally {
              wait(false)
            }
          }}
        >
          <label className="field">
            配置名称
            <input className="input" name="name" required maxLength={40} placeholder="本机推理" />
          </label>
          <div className="row wrap">
            {[
              ['Ollama', '11434'],
              ['LM Studio', '1234'],
            ].map(([name, port]) => (
              <OpticalButton
                key={name}
                onClick={() => {
                  url('http://127.0.0.1:' + port)
                  setProtocol('openai-chat')
                }}
              >
                {name}
              </OpticalButton>
            ))}
          </div>
          <label className="field">
            独立网关地址
            <input
              className="input mono"
              type="url"
              required
              value={endpoint}
              onChange={(e) => url(e.target.value)}
            />
          </label>
          <SelectField
            label="兼容协议"
            value={protocol}
            onChange={(v) => setProtocol(v as ChatProtocol)}
            options={protocolOptions}
          />
          <label className="field">
            模型列表
            <input
              name="models"
              className="input mono"
              required
              placeholder="模型 ID，多个以逗号分隔"
            />
          </label>
          <label className="field">
            独立密钥
            <input
              type="password"
              name="key"
              autoComplete="new-password"
              className="input mono"
              placeholder="仅本机可留空"
            />
          </label>
          <div className="spread">
            <span>所列模型均支持视觉</span>
            <Switch label="配置支持视觉" checked={vision} onChange={toggle} />
          </div>
          <small>仅使用指定模型和独立授权。不会携带主账号登录态。请先确认网关可信。</small>
          <OpticalButton variant="primary" type="submit" disabled={disable}>
            保存并切换
          </OpticalButton>
        </form>
      )}
      {error && (
        <p className="signal" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
