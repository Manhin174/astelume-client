import { OpticalSlider } from '@astelume/ui-kit'
import { useState } from 'react'
import { Columns2, GalleryHorizontal, RotateCcw, ZoomIn, SplitSquareHorizontal } from 'lucide-react'
import { ModalDrawer, OpticalButton } from '@astelume/ui-kit'
import type { AsyncTask } from '@astelume/core-sdk'
import { TaskCard } from './TaskCard'
import ImageLightbox from '../ImageLightbox'

export type Reuse = (task: AsyncTask) => void
function image(task: AsyncTask) {
  const result = task.result
  if (result?.type !== 'image' || !['image/png', 'image/jpeg', 'image/webp'].includes(result.mime))
    return
  return 'data:' + result.mime + ';base64,' + result.base64
}

function ComparisonPreview({
  first,
  second,
  video,
  close,
  reuse,
}: {
  first: AsyncTask
  second?: AsyncTask
  video?: string
  close: () => void
  reuse: Reuse
}) {
  const [split, setSplit] = useState(50)
  const [side, setSide] = useState(false)
  const [zoom, setZoom] = useState<AsyncTask>()
  const pair = second ? [first, second] : [first]
  return (
    <ModalDrawer title={second ? '双图对比' : '作品预览'} mode="modal" onClose={close}>
      <div className="art-lightbox">
        {second && (
          <div className="row art-tabs" role="group" aria-label="对比视图">
            <OpticalButton
              aria-pressed={!side}
              variant={side ? 'ghost' : 'tint'}
              onClick={() => setSide(false)}
            >
              <SplitSquareHorizontal size={15} />
              滑动对比
            </OpticalButton>
            <OpticalButton
              aria-pressed={side}
              variant={side ? 'tint' : 'ghost'}
              onClick={() => setSide(true)}
            >
              <Columns2 size={15} />
              并排对比
            </OpticalButton>
          </div>
        )}
        {second && side ? (
          <div className="art-stage art-pair">
            {pair.map((task, i) => (
              <button
                key={task.id}
                type="button"
                aria-label={'放大原图 ' + (i ? 'B' : 'A')}
                onClick={() => setZoom(task)}
              >
                <img src={image(task)} alt={'原图 ' + (i ? 'B' : 'A')} />
                <span className="art-caption before">{i ? 'B' : 'A'}</span>
                <ZoomIn size={18} aria-hidden />
              </button>
            ))}
          </div>
        ) : (
          <div className={'art-stage' + (second ? ' compare' : '')}>
            {video ? (
              <video aria-label="视频大图预览" controls preload="metadata" src={video} />
            ) : (
              <img src={image(first)} alt={second ? '对比前' : '作品大图'} />
            )}
            {second && (
              <>
                <img
                  src={image(second)}
                  alt="对比后"
                  style={{ clipPath: 'inset(0 0 0 ' + split + '%)' }}
                />
                <span className="art-divider" style={{ left: split + '%' }}>
                  <Columns2 size={22} />
                </span>
                <span className="art-caption before">前 · A</span>
                <span className="art-caption after">后 · B</span>
                <OpticalSlider
                  value={split}
                  aria-label="对比滑块"
                  aria-valuetext={'图 A ' + split + '%，图 B ' + (100 - split) + '%'}
                  onChange={setSplit}
                />
              </>
            )}
          </div>
        )}
        {second && side && <p className="subtle">点击任一原图，可缩放、切换或下载原图。</p>}
        {second && !side && <p className="subtle">左右拖动或使用方向键调整分界线 · {split}%</p>}
        <div className="art-notes">
          {pair.map((task, i) => (
            <div key={task.id} className="stack">
              <div className="spread wrap">
                <strong>
                  {second ? (i ? 'B · ' : 'A · ') : ''}
                  {task.spec.model}
                </strong>
                <OpticalButton
                  onClick={() => {
                    close()
                    reuse(task)
                  }}
                >
                  <RotateCcw size={15} />
                  复用参数
                </OpticalButton>
              </div>
              {task.result?.type === 'image' && (
                <div className="art-parameters">
                  <span>
                    种子 <b>{task.result.seed ?? '未返回'}</b>
                  </span>
                  <span>
                    费用{' '}
                    <b>
                      {task.result.cost
                        ? (task.result.cost.currency === 'CNY' ? '¥' : '$') + task.result.cost.value
                        : '未返回'}
                    </b>
                  </span>
                  {task.spec.kind === 'image' && (
                    <span>
                      {task.spec.size} · {task.spec.quality}
                    </span>
                  )}
                </div>
              )}
              <p>{task.spec.prompt}</p>
            </div>
          ))}
        </div>
      </div>
      {zoom && (
        <GalleryPhotos
          first={zoom}
          works={pair}
          reuse={(task) => {
            close()
            reuse(task)
          }}
          close={() => setZoom(undefined)}
        />
      )}
    </ModalDrawer>
  )
}

export function Gallery({
  works,
  reuse,
  refresh,
}: {
  works: AsyncTask[]
  reuse: Reuse
  refresh: () => Promise<void>
}) {
  const [selection, setSelection] = useState<string[]>([])
  const [view, setView] = useState<{ id: string; other?: string; video?: string }>()
  const chosen = selection.filter((id) => works.some((t) => t.id === id))
  const first = works.find((t) => t.id === view?.id)
  const second = works.find((t) => t.id === view?.other)
  return (
    <section className="art-gallery stack" aria-label="作品画廊">
      <header className="spread wrap">
        <h3 className="row">
          <GalleryHorizontal size={17} />
          作品画廊 · {works.length}
        </h3>
        {works.some((t) => t.result?.type === 'image') && (
          <OpticalButton
            disabled={chosen.length !== 2}
            variant="tint"
            onClick={() => setView({ id: chosen[0]!, other: chosen[1] })}
          >
            <Columns2 size={15} />
            双图对比 {chosen.length}/2
          </OpticalButton>
        )}
      </header>
      <div className="art-grid">
        {works.map((task) => (
          <TaskCard
            task={task}
            key={task.id}
            refresh={refresh}
            reuse={reuse}
            art={{
              view: (video) => setView({ id: task.id, video }),
              selected: chosen.indexOf(task.id),
              disabled: chosen.length === 2 && !chosen.includes(task.id),
              choose: () =>
                setSelection(
                  chosen.includes(task.id)
                    ? chosen.filter((id) => id !== task.id)
                    : [...chosen, task.id].slice(0, 2),
                ),
            }}
          />
        ))}
      </div>
      {first && !second && !view?.video && first.result?.type === 'image' && (
        <GalleryPhotos first={first} works={works} reuse={reuse} close={() => setView(undefined)} />
      )}
      {first && (second || view?.video) && (
        <ComparisonPreview
          first={first}
          second={second}
          video={view?.video}
          close={() => setView(undefined)}
          reuse={reuse}
        />
      )}
    </section>
  )
}

function GalleryPhotos({
  works,
  first,
  close,
  reuse,
}: {
  works: AsyncTask[]
  first: AsyncTask
  close: () => void
  reuse: Reuse
}) {
  const images = works.flatMap((task) => {
    const src = image(task)
    return src
      ? [
          {
            src,
            id: task.id,
            name: task.spec.model,
            caption: task.spec.prompt,
            alt: '作品大图',
            reuse: () => {
              close()
              reuse(task)
            },
          },
        ]
      : []
  })
  const initial = images.findIndex((item) => item.id === first.id)
  return initial >= 0 ? <ImageLightbox images={images} initial={initial} close={close} /> : null
}
