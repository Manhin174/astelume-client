import { lazy, Suspense, useState } from 'react'
import type { Attachment } from '@astelume/core-sdk'
const ImageLightbox = lazy(() => import('../ImageLightbox'))

export function AttachmentPreview({
  files,
  image,
}: {
  files: Attachment[]
  image: Extract<Attachment, { kind: 'image' }>
}) {
  const [open, setOpen] = useState(false)
  const images = open ? files.filter((a) => a.kind === 'image') : []
  return (
    <>
      <button
        type="button"
        aria-label={'放大预览 ' + image.name}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <img src={image.dataUrl} alt={image.name} />
      </button>
      {open && (
        <Suspense fallback={null}>
          <ImageLightbox
            images={images.map((file) => ({ name: file.name, src: file.dataUrl }))}
            initial={images.indexOf(image)}
            close={() => setOpen(false)}
          />
        </Suspense>
      )}
    </>
  )
}
