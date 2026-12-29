import { useEffect, useRef, useState, type ReactElement } from 'react'
import { Minus, Plus, RotateCcw } from 'lucide-react'
import { OpticalButton, SegmentedPill } from '@astelume/ui-kit'
import { useShell } from '../context'
import { exportFile } from '../exportFile'
import type { Artifact } from './artifacts'

export function svgDimensions(svg: string) {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml')
  const root = doc.documentElement
  if (root.localName !== 'svg' || doc.querySelector('parsererror')) throw new Error('SVG 无效')
  const box = root
    .getAttribute('viewBox')
    ?.trim()
    .split(/[\s,]+/)
    .map(Number)
  const measure = (attr: string, fallback: number) => {
    const raw = root.getAttribute(attr)
    const value = raw && /^\d+(?:\.\d+)?(?:px)?$/i.test(raw) ? parseFloat(raw) : fallback
    if (!Number.isFinite(value) || value <= 0 || value > 4096) throw new Error('图表导出尺寸超限')
    return Math.ceil(value)
  }
  const width = measure('width', box?.[2] ?? 800)
  const height = measure('height', box?.[3] ?? 500)
  if (width * height > 8_000_000) throw new Error('图表导出尺寸超限')
  root.setAttribute('width', String(width))
  root.setAttribute('height', String(height))
  return { width, height, source: new XMLSerializer().serializeToString(root) }
}

async function raster(svg: string) {
  const { width, height, source } = svgDimensions(svg)
  const url = URL.createObjectURL(new Blob([source], { type: 'image/svg+xml' }))
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = width * 2
    canvas.height = height * 2
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error()
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error())), 'image/png'),
    )
  } finally {
    URL.revokeObjectURL(url)
  }
}

type Viewport = 'auto' | '768' | '390'
export default function PreviewTools({
  svg,
  item,
  children,
}: {
  svg?: string
  item: Artifact
  children: ReactElement
}) {
  const { adapter, notify, gateway } = useShell()
  const [width, setWidth] = useState<Viewport>('auto')
  const [zoom, setZoom] = useState(100)
  const [position, setPosition] = useState({ x: 0, y: 0 })
  const [saving, setSaving] = useState(false)
  const drag = useRef<{ x: number; y: number } | undefined>(undefined)
  const viewport = useRef<HTMLDivElement>(null)
  function scale(step: number) {
    setZoom((z) => Math.max(50, Math.min(300, z + step)))
  }
  useEffect(() => {
    const node = viewport.current
    if (!node || !svg) return
    function wheel(event: WheelEvent) {
      event.preventDefault()
      scale(Math.sign(-event.deltaY) * 10)
    }
    node.addEventListener('wheel', wheel, { passive: false })
    return () => node.removeEventListener('wheel', wheel)
  }, [svg])
  if (!svg && item.kind !== 'html') return children
  const filename = item.filename.replace(/\.[^.]+$/, '')
  async function download(png: boolean) {
    if (!svg || saving) return
    if (gateway.containsSecret(item.source) || gateway.containsSecret(svg)) {
      notify('图表可能包含凭据，请移除后再导出', { tone: 'caution' })
      return
    }
    setSaving(true)
    try {
      if (!png) {
        await exportFile(adapter, filename + '.svg', svg, 'image/svg+xml;charset=utf-8')
      } else {
        const image = await raster(svg)
        if (adapter.shell.saveMedia)
          await adapter.shell.saveMedia(filename, new Uint8Array(await image.arrayBuffer()), 'png')
        else {
          const link = document.createElement('a')
          link.href = URL.createObjectURL(image)
          link.download = filename + '@2x.png'
          document.body.append(link)
          try {
            link.click()
          } finally {
            link.remove()
            setTimeout(() => URL.revokeObjectURL(link.href), 1500)
          }
        }
      }
    } catch {
      notify('图表导出失败，请检查图像尺寸或保存权限', { tone: 'negative' })
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className="responsive-preview">
      {svg ? (
        <div role="group" aria-label="图表缩放与导出" className="diagram-toolbar row wrap">
          <OpticalButton
            iconOnly
            variant="ghost"
            disabled={zoom <= 50}
            aria-label="缩小图表"
            onClick={() => scale(-25)}
          >
            <Minus size={16} />
          </OpticalButton>
          <output className="mono">{zoom}%</output>
          <OpticalButton
            iconOnly
            variant="ghost"
            disabled={zoom >= 300}
            aria-label="放大图表"
            onClick={() => scale(25)}
          >
            <Plus size={16} />
          </OpticalButton>
          <OpticalButton
            iconOnly
            variant="ghost"
            aria-label="重置视图"
            title="重置视图"
            onClick={() => {
              setZoom(100)
              setPosition({ x: 0, y: 0 })
            }}
          >
            <RotateCcw size={15} />
          </OpticalButton>
          <OpticalButton disabled={saving} onClick={() => void download(false)}>
            导出 SVG
          </OpticalButton>
          <OpticalButton disabled={saving} onClick={() => void download(true)}>
            导出 PNG 2×
          </OpticalButton>
        </div>
      ) : (
        <div className="viewport-options">
          <SegmentedPill<Viewport>
            label="预览视口"
            value={width}
            onChange={setWidth}
            options={[
              { value: 'auto', label: '桌面自适应' },
              { value: '768', label: '平板 768px' },
              { value: '390', label: '手机 390px' },
            ]}
          />
        </div>
      )}
      {svg ? (
        <div
          className="svg-viewport"
          ref={viewport}
          onPointerDown={(e) => {
            if (e.button !== 0) return
            e.currentTarget.setPointerCapture(e.pointerId)
            drag.current = { x: e.clientX - position.x, y: e.clientY - position.y }
          }}
          onPointerMove={(e) => {
            if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return
            setPosition({ x: e.clientX - drag.current.x, y: e.clientY - drag.current.y })
          }}
          onLostPointerCapture={() => {
            drag.current = undefined
          }}
        >
          <div
            style={{
              transform:
                'translate(' + position.x + 'px,' + position.y + 'px) scale(' + zoom / 100 + ')',
            }}
          >
            {children}
          </div>
        </div>
      ) : (
        <div className="web-viewport">
          <div style={{ width: width === 'auto' ? '100%' : width + 'px' }}>{children}</div>
        </div>
      )}
    </div>
  )
}
