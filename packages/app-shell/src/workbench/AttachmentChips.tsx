import { useState } from 'react'
import { ChevronDown, FileText, Code2, X } from 'lucide-react'
import { estimateTokens } from '@astelume/core-sdk'
import { AttachmentPreview } from './AttachmentPreview'
import type { DraftAttachment } from './paste'

export default function AttachmentChips({
  files,
  remove,
}: {
  files: DraftAttachment[]
  remove: (index: number) => void
}) {
  const [expanded, setExpanded] = useState<DraftAttachment>()
  return files.map((file, index) => {
    const snippet = file.snippet
    const open = !!snippet && expanded === file
    return (
      <div
        className={'file-chip' + (snippet ? ' snippet-chip' : '')}
        key={file.name + index}
        data-open={open}
      >
        {snippet ? (
          <button
            type="button"
            className="snippet-toggle"
            aria-expanded={open}
            onClick={() => setExpanded(open ? undefined : file)}
          >
            <Code2 size={17} />
            <span>
              {file.name}
              <small>
                {snippet.language} · {snippet.lines} 行
              </small>
            </span>
            <ChevronDown size={15} />
          </button>
        ) : (
          <>
            {file.kind === 'image' ? (
              <AttachmentPreview image={file} files={files} />
            ) : (
              <FileText size={17} />
            )}
            <span>
              {file.name}
              {file.kind === 'text' && (
                <small className="mono">
                  {file.pages && file.pages + ' 页 · '}
                  {file.sheets && file.sheets + ' 张工作表 · '}
                  {file.rows && file.rows + ' 行 · '}≈ {estimateTokens(file.text)} Tokens
                </small>
              )}
            </span>
          </>
        )}
        <button type="button" aria-label={'移除 ' + file.name} onClick={() => remove(index)}>
          <X size={14} />
        </button>
        {open && file.kind === 'text' && (
          <pre className="snippet-body" tabIndex={0} aria-label={file.name + ' 全文'}>
            {file.text}
          </pre>
        )}
      </div>
    )
  })
}
