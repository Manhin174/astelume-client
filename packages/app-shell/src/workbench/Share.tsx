import { OpticalCheckbox } from '@astelume/ui-kit'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, ImageDown } from 'lucide-react'
import { ModalDrawer, OpticalButton } from '@astelume/ui-kit'
import { useAppearanceSettings } from '../appearance'
import { useShell } from '../context'
import { shareBlocks, imagePages, drawShare, type Excerpt } from './shareImage'
import type { ChatMessage } from '@astelume/core-sdk'

export function ShareMessage({ message }: { message: ChatMessage }) {
  const [excerpt, setExcerpt] = useState<Excerpt>()
  const label = message.role === 'user' ? '导出提问长图' : '导出回答长图'
  return (
    <>
      <OpticalButton
        iconOnly
        variant="ghost"
        aria-label={label}
        title={label}
        onClick={() => setExcerpt({ title: '对话摘录', messages: [message] })}
      >
        <ImageDown size={15} />
      </OpticalButton>
      {excerpt && <ShareImage excerpt={excerpt} close={() => setExcerpt(undefined)} />}
    </>
  )
}

export function ShareImage({ excerpt, close }: { excerpt: Excerpt; close: () => void }) {
  const { adapter, gateway } = useShell()
  const appearance = useAppearanceSettings()
  const [thinking, setThinking] = useState(false)
  const [metadata, setMetadata] = useState(true)
  const [index, setIndex] = useState(0)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const canvas = useRef<HTMLCanvasElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const pages = useMemo(() => {
    try {
      const ctx = document.createElement('canvas').getContext('2d')
      if (
        !ctx ||
        !excerpt.messages.length ||
        excerpt.messages.reduce(
          (total, m) =>
            total + m.content.length + (thinking ? (m.reasoningContent?.length ?? 0) : 0),
          0,
        ) > 300_000
      )
        return []
      return imagePages(ctx, shareBlocks(excerpt, { thinking, metadata }, gateway.redact))
    } catch {
      return []
    }
  }, [excerpt, thinking, metadata])
  useEffect(() => {
    setError('')
    if (!pages.length || !canvas.current) return
    if (viewport.current) viewport.current.scrollTop = 0
    try {
      drawShare(canvas.current, pages, index)
    } catch {
      setError('设备无法绘制此页，请尝试导出单条消息')
    }
  }, [index, pages, appearance.appearance.theme])
  async function save() {
    if (!canvas.current || saving || !pages.length) return
    setSaving(true)
    const name = 'conversation-' + (index + 1)
    try {
      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.current!.toBlob((b) => (b ? resolve(b) : reject(new Error())), 'image/png'),
      )
      if (adapter.shell.saveMedia) {
        await adapter.shell.saveMedia(name, new Uint8Array(await blob.arrayBuffer()), 'png')
      } else {
        const link = document.createElement('a')
        link.download = 'astelume-' + name + '.png'
        link.href = URL.createObjectURL(blob)
        document.body.append(link)
        try {
          link.click()
        } finally {
          link.remove()
          setTimeout(() => URL.revokeObjectURL(link.href), 1000)
        }
      }
    } catch {
      setError('保存图片失败，请检查文件权限后重试')
    } finally {
      setSaving(false)
    }
  }
  return (
    <ModalDrawer
      mode="modal"
      title="导出长图 · PNG"
      onClose={close}
      footer={
        <>
          {pages.length > 1 && (
            <div className="row">
              <OpticalButton disabled={!index || saving} onClick={() => setIndex(index - 1)}>
                上一页
              </OpticalButton>
              <small aria-live="polite">
                {index + 1} / {pages.length}
              </small>
              <OpticalButton
                disabled={index + 1 === pages.length || saving}
                onClick={() => setIndex(index + 1)}
              >
                下一页
              </OpticalButton>
            </div>
          )}
          <OpticalButton
            variant="primary"
            disabled={!pages.length || saving || error.includes('绘制')}
            onClick={() => void save()}
          >
            <Download size={16} />
            {pages.length > 1 ? '保存本页 PNG' : '保存 PNG'}
          </OpticalButton>
        </>
      }
    >
      <div className="stack">
        <div className="row wrap">
          <label className="row">
            <OpticalCheckbox
              checked={thinking}
              onChange={(isChecked) => {
                setIndex(0)
                setThinking(isChecked)
              }}
            />
            显示推理过程
          </label>
          <label className="row">
            <OpticalCheckbox
              checked={metadata}
              onChange={(isChecked) => {
                setIndex(0)
                setMetadata(isChecked)
              }}
            />
            显示模型与分组
          </label>
        </div>
        <p className="subtle">
          仅在本机绘制当前版本的文本，已隐藏常见密钥并省略附件。分享前请核对预览。
          {pages.length > 1 ? '超长内容已分页，请逐页保存。' : ''}
        </p>
        {!pages.length ? (
          <div role="alert">没有可绘制内容，或文本超过 30 万字，请选择单条消息。</div>
        ) : (
          <div ref={viewport} style={{ overflow: 'auto', maxHeight: '44dvh', borderRadius: 14 }}>
            <canvas
              ref={canvas}
              style={{ display: 'block', width: '100%' }}
              aria-label="脱敏后的长图预览"
            />
          </div>
        )}
        {error && <div role="alert">{error}</div>}
      </div>
    </ModalDrawer>
  )
}
