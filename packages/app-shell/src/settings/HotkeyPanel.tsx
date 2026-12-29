import { useEffect, useState } from 'react'
import { Switch, OpticalButton } from '@astelume/ui-kit'
import type { Hotkeys } from '@astelume/platform-bridge'
import { useShell } from '../context'
export function HotkeyPanel() {
  const { adapter, notify } = useShell()
  const api = adapter.desktop?.hotkeys
  const [keys, set] = useState<Hotkeys>()
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  useEffect(() => {
    void api?.()
      .then(set)
      .catch(() => {})
  }, [api])
  if (!keys || !api) return null
  async function save(next: Hotkeys) {
    if (busy || !api) return
    wait(true)
    fail('')
    try {
      set(await api(next))
      notify('快捷键已保存')
    } catch {
      fail('组合冲突或不可用，请使用两组不同的 Ctrl+Shift、Ctrl+Alt 或 Alt+Shift 加大写字母。')
    } finally {
      wait(false)
    }
  }
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault()
        void save(keys)
      }}
    >
      <div className="spread wrap">
        <h3>全局截屏与划词</h3>
        <Switch
          label="启用截屏与划词"
          checked={keys.enabled}
          disabled={busy}
          onChange={(enabled) => void save({ ...keys, enabled })}
        />
      </div>
      <small>
        仅在按键后框选或读取选中文字，不监视剪贴板。划词依赖应用的辅助功能支持。结果先进入工作台草稿。
      </small>
      <div className="budget-grid">
        {(['screenshot', 'selection'] as const).map((k) => (
          <label className="field" key={k}>
            {k === 'screenshot' ? '截屏快捷键' : '划词快捷键'}
            <input
              required
              disabled={busy}
              className="input mono"
              value={keys[k]}
              spellCheck={false}
              onChange={(e) => set({ ...keys, [k]: e.target.value })}
            />
          </label>
        ))}
      </div>
      <small>例如 Ctrl+Shift+A、Ctrl+Shift+E。若注册冲突，请更换后重新启用。</small>
      <OpticalButton type="submit" variant="primary" disabled={busy}>
        保存快捷键
      </OpticalButton>
      {error && (
        <p role="alert" className="signal">
          {error}
        </p>
      )}
    </form>
  )
}
