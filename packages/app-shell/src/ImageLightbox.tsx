import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight, Download, RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react'
import { decodeBase64Bytes } from '@astelume/core-sdk'
import { useShell } from './context'
import './lightbox.css'

export interface LightboxImage {
  src: string
  name: string
  alt?: string
  caption?: string
  reuse?: () => void
}

export function imageDownload(image: LightboxImage) {
  const match = /^data:image\/(png|jpeg|webp|gif);base64,/.exec(image.src)
  if (!match) throw new Error('图片格式无效')
  const extension = (match[1] === 'jpeg' ? 'jpg' : match[1]) as 'png' | 'jpg' | 'webp' | 'gif'
  const name = image.name
    .replace(/\.[^.]*$/, '')
    .replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, '_')
    .slice(0, 120)
  return {
    extension,
    filename: (name || 'astelume') + '.' + extension,
    data: image.src.slice(match[0].length),
  }
}

const origin = { x: 0, y: 0 }
type Point = typeof origin
export default function ImageLightbox({
  images: source,
  initial,
  close,
}: {
  images: LightboxImage[]
  initial: number
  close: () => void
}) {
  const { adapter } = useShell()
  const dialog = useRef<HTMLDialogElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const photo = useRef<HTMLImageElement>(null)
  const dragging = useRef<(Point & { id: number }) | null>(null)
  // A background task can insert a new picture while the gallery is open.
  // Keep the viewed image, download target and navigation order together.
  const [images] = useState(source)
  const [index, select] = useState(Math.max(0, Math.min(initial, images.length - 1)))
  const [zoom, scale] = useState(100)
  const [pan, move] = useState(origin)
  const [error, report] = useState('')
  const [saving, setSaving] = useState(false)
  const current = images[index]!
  const many = images.length > 1
  function clamp(offset: Point, percent: number) {
    const image = photo.current!
    const box = stage.current!
    const bound = (value: number, width: number, viewport: number) => {
      const max = Math.max(0, ((width * percent) / 100 - viewport) / 2)
      return Math.max(-max, Math.min(value, max))
    }
    return {
      x: bound(offset.x, image.offsetWidth, box.clientWidth),
      y: bound(offset.y, image.offsetHeight, box.clientHeight),
    }
  }
  function step(delta: number) {
    scale((prev) => Math.min(500, Math.max(25, prev + delta)))
  }
  function show(delta: number) {
    select((prev) => (prev + delta + images.length) % images.length)
    scale(100)
    move(origin)
    report('')
    dragging.current = null
  }
  useEffect(() => {
    const el = dialog.current!
    const previous = document.activeElement
    if (el.showModal) el.showModal()
    else el.setAttribute('open', '')
    el.querySelector('button')?.focus()
    const wheel = (e: WheelEvent) => {
      if (!e.deltaY || e.ctrlKey || e.metaKey) return
      e.preventDefault()
      step(-Math.sign(e.deltaY) * 25)
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => {
      el.removeEventListener('wheel', wheel)
      el.close?.()
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true })
    }
  }, [])
  useEffect(() => {
    window.addEventListener('hashchange', close)
    window.addEventListener('popstate', close)
    return () => {
      window.removeEventListener('hashchange', close)
      window.removeEventListener('popstate', close)
    }
  }, [close])
  useEffect(() => {
    const resize = () => move((prev) => clamp(prev, zoom))
    resize()
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [zoom])
  async function download() {
    if (saving) return
    report('')
    setSaving(true)
    try {
      const { extension, filename, data } = imageDownload(current)
      if (adapter.shell.saveMedia) {
        await adapter.shell.saveMedia(crypto.randomUUID(), decodeBase64Bytes(data), extension)
      } else {
        const link = document.createElement('a')
        link.download = filename
        link.href = current.src
        document.body.append(link)
        link.click()
        link.remove()
      }
    } catch {
      report('图片下载失败，请检查文件权限。')
    } finally {
      setSaving(false)
    }
  }
  return createPortal(
    <dialog
      className="image-lightbox"
      aria-label="图片灯箱"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault()
        e.stopPropagation()
        close()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
      onKeyDown={(e) => {
        switch (e.key) {
          case 'Escape':
            close()
            break
          case 'ArrowLeft':
            if (many) show(-1)
            break
          case 'ArrowRight':
            if (many) show(1)
            break
          case '+':
          case '=':
            step(25)
            break
          case '-':
            step(-25)
            break
          case '0':
            scale(100)
            break
          default:
            return
        }
        e.preventDefault()
        e.stopPropagation()
      }}
    >
      <header>
        <span aria-live="polite">{current.name}</span>
        <strong className="mono">
          {index + 1} / {images.length}
        </strong>
        <button type="button" aria-label="关闭灯箱" onClick={close}>
          <X size={20} />
        </button>
      </header>
      <div
        ref={stage}
        className="lightbox-stage"
        onClick={(e) => {
          if (e.target === e.currentTarget) close()
        }}
      >
        <img
          ref={photo}
          draggable={false}
          src={current.src}
          alt={current.alt ?? current.name}
          style={{
            transform: 'translate(' + pan.x + 'px,' + pan.y + 'px) scale(' + zoom / 100 + ')',
            cursor: zoom > 100 ? 'grab' : 'zoom-in',
          }}
          onDoubleClick={() => scale(zoom > 100 ? 100 : 200)}
          onPointerDown={(e) => {
            if (zoom <= 100 || e.button !== 0 || dragging.current) return
            e.currentTarget.setPointerCapture?.(e.pointerId)
            dragging.current = { id: e.pointerId, x: e.clientX - pan.x, y: e.clientY - pan.y }
          }}
          onPointerMove={(e) => {
            const start = dragging.current
            if (start?.id === e.pointerId)
              move(clamp({ x: e.clientX - start.x, y: e.clientY - start.y }, zoom))
          }}
          onLostPointerCapture={() => {
            dragging.current = null
          }}
          onPointerCancel={() => {
            dragging.current = null
          }}
        />
        {many && (
          <>
            <button
              type="button"
              className="image-prev"
              aria-label="上一张"
              onClick={() => show(-1)}
            >
              <ChevronLeft size={22} />
            </button>
            <button
              type="button"
              className="image-next"
              aria-label="下一张"
              onClick={() => show(1)}
            >
              <ChevronRight size={22} />
            </button>
          </>
        )}
      </div>
      {current.caption && <p className="lightbox-caption">{current.caption}</p>}
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" aria-label="缩小" disabled={zoom <= 25} onClick={() => step(-25)}>
          <ZoomOut size={19} />
        </button>
        <button
          type="button"
          className="mono"
          aria-label={zoom + '%，重置缩放'}
          onClick={() => scale(100)}
        >
          {zoom}%
        </button>
        <button type="button" aria-label="放大" disabled={zoom >= 500} onClick={() => step(25)}>
          <ZoomIn size={19} />
        </button>
        <button
          type="button"
          aria-label="下载图片"
          disabled={saving}
          onClick={() => void download()}
        >
          <Download size={19} />
        </button>
        {current.reuse && (
          <button type="button" aria-label="复用参数" onClick={current.reuse}>
            <RotateCcw size={17} />
            复用参数
          </button>
        )}
      </footer>
    </dialog>,
    document.body,
  )
}
