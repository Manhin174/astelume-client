import { useEffect, useState } from 'react'
import { Brain, SlidersHorizontal, Trash2, Pencil, Wallet, Mic } from 'lucide-react'
import { OpticalButton, Switch, SegmentedPill } from '@astelume/ui-kit'
import { useShell } from '../context'
import { SectionTitle } from '../shared'

import type { SettingsFilter } from './settingsIndex'
import './profiles.css'

export function PersonalPanel({ filter: { row, show } }: { filter: SettingsFilter }) {
  const {
    personal: { settings, update, save, instructions, memories, damaged },
    notify,
  } = useShell()
  const [prompt, setPrompt] = useState(instructions)
  const [entry, setEntry] = useState('')
  const [editing, edit] = useState<string>()
  const [limit, setLimit] = useState(String(settings.threshold))
  useEffect(() => setPrompt(instructions), [instructions])
  useEffect(() => setLimit(String(settings.threshold)), [settings.threshold])
  function reset() {
    edit(undefined)
    setEntry('')
  }
  return (
    <>
      <section className="panel padded stack" hidden={!show('title', 'instructions')}>
        <SectionTitle title="对话偏好" icon={SlidersHorizontal} />
        <div {...row('title')}>
          <div className="spread setting-switch">
            <div>
              <h3>自动生成会话标题</h3>
              <small>首轮完成后在本机提炼，不额外计费。</small>
            </div>
            <Switch
              label="自动生成会话标题"
              checked={settings.autoTitle}
              onChange={(autoTitle) => update({ autoTitle })}
            />
          </div>
        </div>
        <div {...row('instructions')} className="stack">
          <label className="field">
            全局自定义指令
            <textarea
              className="input"
              rows={4}
              maxLength={8000}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="例如，用中文回答，代码示例使用 TypeScript。"
            />
          </label>
          <OpticalButton
            variant="primary"
            onClick={() => {
              if (save('instructions', prompt)) notify('全局指令已保存')
            }}
          >
            保存指令
          </OpticalButton>
        </div>
      </section>
      <section {...row('memory')} className="panel padded stack">
        <SectionTitle title="个人记忆" icon={Brain} />
        <p className="subtle">
          指令和记忆保存在本机，可手动加密同步。发送时会提供给模型，可在单个会话中关闭。请勿填写密钥。
        </p>
        {damaged && <small role="alert">部分本地偏好无法读取，已跳过。</small>}
        <small>已保存 {memories.length} 条记忆</small>
        {memories.map((m, i) => (
          <div key={m.id} className="memory-entry">
            <p>{m.text}</p>
            <OpticalButton
              iconOnly
              variant="ghost"
              aria-label={'编辑记忆 ' + (i + 1)}
              onClick={() => {
                edit(m.id)
                setEntry(m.text)
              }}
            >
              <Pencil size={15} />
            </OpticalButton>
            <OpticalButton
              iconOnly
              variant="ghost"
              aria-label={'删除记忆 ' + (i + 1)}
              onClick={() => {
                if (save('memory', '', m.id) && editing === m.id) reset()
              }}
            >
              <Trash2 size={15} />
            </OpticalButton>
          </div>
        ))}
        <label className="field">
          记忆内容
          <textarea
            className="input"
            maxLength={2000}
            rows={2}
            placeholder="一个项目背景、术语或个人偏好"
            value={entry}
            onChange={(e) => setEntry(e.target.value)}
          />
        </label>
        <div className="row wrap settings-actions">
          {editing && <OpticalButton onClick={reset}>取消编辑</OpticalButton>}
          <OpticalButton
            variant="primary"
            disabled={!entry.trim()}
            onClick={() => {
              if (save('memory', entry, editing)) reset()
            }}
          >
            {editing ? '保存记忆' : '添加记忆'}
          </OpticalButton>
        </div>
      </section>
      <section {...row('voice')} className="panel padded stack">
        <SectionTitle title="语音听写与朗读" icon={Mic} />
        {(['dictation', 'speech'] as const).map((k) => {
          const label = k === 'speech' ? '回答朗读' : '语音听写'
          return (
            <div key={k} className="spread wrap">
              <h3>{label}</h3>
              <SegmentedPill
                label={label + '引擎'}
                value={settings[k]}
                options={[
                  { value: 'browser', label: '浏览器' },
                  { value: 'gateway', label: k === 'speech' ? '网关 TTS' : '网关 Whisper' },
                ]}
                onChange={(v) => update({ [k]: v })}
              />
            </div>
          )
        })}
        <small>
          浏览器识别可能使用系统在线服务。选择网关后，录音或回答正文会按需发送到当前推理网关，可能计费。
        </small>
      </section>
      <section className="panel padded stack" hidden={!show('budget', 'balance')}>
        <SectionTitle title="余额与软预算" icon={Wallet} />
        <div {...row('balance')}>
          <form
            className="spread wrap balance-form"
            onSubmit={(e) => {
              e.preventDefault()
              if (update({ threshold: Number(limit) })) notify('余额提醒已保存')
            }}
          >
            <label className="field">
              低余额提醒（美元）
              <input
                className="input mono"
                type="number"
                required
                min="0"
                step="0.01"
                value={limit}
                onChange={(e) => setLimit(e.target.value)}
              />
            </label>
            <OpticalButton variant="primary" type="submit">
              保存阈值
            </OpticalButton>
          </form>
          <small>仅用于同步账号，设为 0 可关闭。</small>
        </div>
        <form
          {...row('budget')}
          className="stack budget-form"
          onSubmit={(e) => {
            e.preventDefault()
            const data = new FormData(e.currentTarget)
            if (
              update({
                turnLimit: Number(data.get('turnLimit')),
                contextLimit: Number(data.get('contextLimit')),
                dailyBudget: Number(data.get('dailyBudget')),
                sessionBudget: Number(data.get('sessionBudget')),
                dailyBudgetCny: Number(data.get('dailyBudgetCny')),
                sessionBudgetCny: Number(data.get('sessionBudgetCny')),
                monthlyBudget: Number(data.get('monthlyBudget')),
              })
            )
              notify('费用与上下文提醒已保存')
          }}
        >
          <h3>费用与上下文提醒</h3>
          <div className="budget-grid">
            {(
              [
                ['turnLimit', '单次输入费（美元）'],
                ['contextLimit', '上下文阈值（Tokens）'],
                ['dailyBudget', '每日软预算（美元）'],
                ['monthlyBudget', '每月软预算（美元）'],
              ] as const
            ).map(([key, label]) => (
              <label className="field" key={key}>
                {label}
                <input
                  className="input mono"
                  required
                  name={key}
                  type="number"
                  min="0"
                  step={key === 'contextLimit' ? 1 : 'any'}
                  defaultValue={settings[key]}
                />
              </label>
            ))}
          </div>
          <h3>软预算提醒阈值</h3>
          <label className="field">
            单会话软预算（美元）
            <input
              className="input mono"
              name="sessionBudget"
              inputMode="decimal"
              required
              type="number"
              min="0"
              step="any"
              defaultValue={settings.sessionBudget}
            />
          </label>
          <div className="yuan-budgets">
            {(
              [
                ['dailyBudgetCny', '每日软预算（人民币）'],
                ['sessionBudgetCny', '单会话软预算（人民币）'],
              ] as const
            ).map(([key, label]) => (
              <label className="field" key={key}>
                {label}
                <input
                  className="input mono"
                  name={key}
                  inputMode="decimal"
                  required
                  type="number"
                  min="0"
                  step="any"
                  defaultValue={settings[key]}
                />
              </label>
            ))}
          </div>
          <small>
            设为 0
            关闭。美元和人民币分别累计，不换算。每日和每月按本机日历统计，演示与实时记录分开。
            软预算仅在输入框上方提醒，可忽略并继续发送。单次输入费和上下文阈值仍用于发送前核对。
          </small>
          <OpticalButton variant="primary" type="submit">
            保存预算
          </OpticalButton>
        </form>
      </section>
    </>
  )
}
