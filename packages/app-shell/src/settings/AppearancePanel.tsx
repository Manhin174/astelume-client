import { Check, Monitor, Moon, Paintbrush, Sun } from 'lucide-react'
import { OpticalSlider, SegmentedPill, Switch } from '@astelume/ui-kit'
import { useShell } from '../context'
import { SectionTitle } from '../shared'
import { accents, opticalThemes, useAppearanceSettings } from '../appearance'
import type { SettingsFilter } from './settingsIndex'

export function AppearancePanel({ filter: { row } }: { filter: SettingsFilter }) {
  const { appearance, reducedMotion, update } = useAppearanceSettings()
  const { notify } = useShell()
  function apply(change: Partial<typeof appearance>) {
    if (!update(change)) notify('无法持久保存偏好，当前窗口仍可使用')
  }
  return (
    <section className="panel padded appearance">
      <SectionTitle title="外观偏好" icon={Paintbrush} />
      <div className="settings-rows">
        <div {...row('theme')} className="preference-row">
          <h3>主题</h3>
          <SegmentedPill
            label="主题"
            value={appearance.theme}
            onChange={(theme) => apply({ theme })}
            options={[
              {
                value: 'system',
                label: (
                  <>
                    <Monitor size={15} />
                    跟随系统
                  </>
                ),
              },
              {
                value: 'light',
                label: (
                  <>
                    <Sun size={15} />
                    日光瓷白
                  </>
                ),
              },
              {
                value: 'dark',
                label: (
                  <>
                    <Moon size={15} />
                    烟熏陶黑
                  </>
                ),
              },
            ]}
          />
          <div role="group" aria-label="光学主题" className="theme-list">
            {opticalThemes.map(({ value, label }) => (
              <button
                key={value}
                type="button"
                data-palette={value}
                aria-pressed={appearance.theme === value}
                onClick={() => apply({ theme: value })}
              >
                <i aria-hidden="true" />
                <span>{label}</span>
                {appearance.theme === value && <Check size={16} />}
              </button>
            ))}
          </div>
        </div>
        <div {...row('accent')} className="preference-row">
          <h3>光学强调色</h3>
          <div role="group" aria-label="光学强调色" className="accent-list">
            {accents.map((a) => (
              <button
                key={a.value}
                type="button"
                data-color={a.value}
                aria-pressed={appearance.accent === a.value}
                onClick={() => apply({ accent: a.value })}
              >
                <i />
                {a.label}
                {appearance.accent === a.value && <Check size={15} />}
              </button>
            ))}
          </div>
        </div>
        <div {...row('density')} className="preference-row">
          <h3>界面密度</h3>
          <SegmentedPill
            label="界面密度"
            value={appearance.density}
            onChange={(density) => apply({ density })}
            options={[
              { value: 'comfortable', label: '舒适' },
              { value: 'compact', label: '紧凑' },
            ]}
          />
        </div>
        <div {...row('font')} className="preference-row">
          <h3>对话字号</h3>
          <SegmentedPill
            label="对话字号"
            value={appearance.fontSize}
            onChange={(fontSize) => apply({ fontSize, baseFontSize: undefined })}
            options={[
              { value: 'small', label: '小 · 14' },
              { value: 'standard', label: '标准 · 15' },
              { value: 'large', label: '大 · 16.5' },
            ]}
          />
          <div className="fine-tune">
            <span>基础字号 · {appearance.baseFontSize ?? 14} px</span>
            <OpticalSlider
              aria-label="基础字号"
              unit="px"
              min={13}
              max={20}
              step={0.5}
              ticks={[13, 14, 16.5, 20]}
              value={appearance.baseFontSize ?? 14}
              onChange={(baseFontSize) => apply({ baseFontSize })}
            />
          </div>
        </div>
        <div {...row('motion')} className="preference-row">
          <div>
            <h3>动效强度</h3>
            <p className="subtle" role="status">
              {reducedMotion
                ? '系统已开启减少动态效果，当前使用极简模式。下方保留你的偏好。'
                : appearance.motion === 'full'
                  ? '显示弹簧回弹、星尘流光和卡片视差。'
                  : appearance.motion === 'soft'
                    ? '减缓过渡和星尘，关闭视差与回弹。'
                    : '静态显示，所有切换即时完成。'}
            </p>
          </div>
          <SegmentedPill
            label="动效强度"
            value={appearance.motion}
            onChange={(motion) => apply({ motion })}
            options={[
              { value: 'full', label: '饱满' },
              { value: 'soft', label: '柔和' },
              { value: 'minimal', label: '极简' },
            ]}
          />
        </div>
        <div {...row('transparency')} className="spread setting-switch">
          <div>
            <h3>减弱透明效果</h3>
            <p className="subtle">使用实色导航与悬浮面板</p>
          </div>
          <Switch
            checked={appearance.reducedTransparency}
            onChange={(reducedTransparency) => apply({ reducedTransparency })}
            label="减弱透明效果"
          />
          <div className="fine-tune">
            <span>玻璃模糊 · {appearance.glassBlur ?? 24} px</span>
            <OpticalSlider
              aria-label="玻璃模糊强度"
              unit="px"
              min={0}
              max={48}
              step={1}
              ticks={[0, 12, 24, 36, 48]}
              disabled={appearance.reducedTransparency}
              value={appearance.glassBlur ?? 24}
              onChange={(glassBlur) => apply({ glassBlur })}
            />
          </div>
        </div>
        <div {...row('spectrum')} className="spread setting-switch spectrum-preference">
          <div>
            <h3>星云紫光</h3>
            <p className="subtle">为推理条使用动态光谱，关闭后跟随主题强调色。</p>
          </div>
          <Switch
            label="星云紫光"
            checked={appearance.reasoningNebula}
            onChange={(reasoningNebula) => apply({ reasoningNebula })}
          />
        </div>
      </div>
    </section>
  )
}
