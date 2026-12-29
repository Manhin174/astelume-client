import {
  Component,
  isValidElement,
  lazy,
  Suspense,
  useRef,
  useMemo,
  type ReactNode,
  type ReactElement,
} from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import { Copy, Download } from 'lucide-react'
import { CodeFrame, OpticalButton } from '@astelume/ui-kit'
import { citationUrl, type Citation } from '@astelume/core-sdk'
import { SourceLink, inlineSources, safeSources } from './Citations'
import { RunBlock } from './RunBlock'
import { useShell } from '../context'
import { exportFile } from '../exportFile'
import { tableData, type Artifact } from './artifacts'
import { codeFences } from './fences'

const Formula = lazy(() => import('./Formula'))
class FormulaBoundary extends Component<
  { children: ReactNode; source: string },
  { failed: boolean }
> {
  override state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  override render() {
    return this.state.failed ? this.props.source : this.props.children
  }
}
function formula(source: string, block: boolean) {
  return (
    <FormulaBoundary source={source}>
      <Suspense fallback={<code>{source}</code>}>
        <Formula source={source} block={block} />
      </Suspense>
    </FormulaBoundary>
  )
}

// Preserve fenced and inline code while normalizing TeX-style delimiters.
export function normalizeMath(source: string) {
  return source.replace(
    /(^[ \t]{0,3}(\x60{3,}|~{3,})[^\n]*\n[\s\S]*?^\2[ \t]*$|\x60+[^\n\x60]*\x60+)|\\\((.+?)\\\)|\\\[([\s\S]*?)\\\]|\$\$([^\n$]+)\$\$/gm,
    (match, code, _fence, inline, block, single) =>
      code
        ? match
        : inline
          ? '$' + inline.trim() + '$'
          : '\n\n$$\n' + String(block ?? single).trim() + '\n$$\n\n',
  )
}

function cellText(cell: HTMLTableCellElement) {
  if (!cell.querySelector('.katex,br')) return cell.textContent ?? ''
  // KaTeX duplicates the expression for visual and accessible output.
  const fragment = cell.cloneNode(true) as HTMLTableCellElement
  fragment
    .querySelectorAll('.katex')
    .forEach((el) => el.replaceWith(el.querySelector('annotation')?.textContent ?? ''))
  fragment.querySelectorAll('br').forEach((el) => el.replaceWith('\n'))
  return fragment.textContent ?? ''
}

function Table({ children }: { children: ReactNode }) {
  const { copy, adapter, notify, gateway } = useShell()
  const ref = useRef<HTMLTableElement>(null)
  const data = (csv: boolean) =>
    tableData(
      Array.from(ref.current?.rows ?? [], (row) => Array.from(row.cells, cellText)),
      csv,
      gateway.hasCredential,
    )
  return (
    <div className="table-frame">
      <div className="row wrap" role="group" aria-label="表格工具">
        <OpticalButton
          variant="ghost"
          data-tooltip="复制后可直接粘贴到 Excel 或飞书"
          onClick={() => void copy(data(false), '已复制 TSV，可直接粘贴到表格')}
        >
          <Copy size={14} />
          复制 TSV
        </OpticalButton>
        <OpticalButton
          variant="ghost"
          onClick={() =>
            void exportFile(
              adapter,
              'astelume-table.csv',
              '\ufeff' + data(true),
              'text/csv;charset=utf-8',
            ).catch(() => notify('表格导出失败'))
          }
        >
          <Download size={14} />
          下载 CSV
        </OpticalButton>
      </div>
      <div className="md-table" role="region" aria-label="回答表格" tabIndex={0}>
        <table ref={ref}>{children}</table>
      </div>
    </div>
  )
}
// Keep the syntax renderer out of the shell even for a tool-only answer.
export function DiffBody({ code }: { code: string }) {
  const { adapter } = useShell()
  return <CodeFrame language="diff" code={code} copy={adapter.shell.copyText} />
}
export function MarkdownBody({
  content,
  citations,
  items,
  onPreview,
}: {
  content: string
  citations?: Citation[]
  items?: Artifact[]
  onPreview?: (item: Artifact, view?: 'edit' | 'preview') => void
}) {
  const { adapter, notify } = useShell()
  // Stable component identities keep sandbox results alive across shell updates.
  return useMemo(() => {
    const sources = safeSources(citations)
    const source = normalizeMath(inlineSources(content, sources))
    // Markdown positions refer to the normalized string. Pair closed fences
    // by source position so identical snippets still edit the correct range.
    const byStart = new Map<number, Artifact>()
    if (items?.length) {
      const blocks = items.filter((a) => a.range?.fence)
      let index = 0
      for (const block of codeFences(source)) {
        if (!block.closed || !source.slice(block.start, block.end).trim()) continue
        const item = blocks[index++]
        if (
          item &&
          item.language === block.language &&
          item.source === source.slice(block.start, block.end).replace(/\r/g, '')
        )
          byStart.set(block.start, item)
      }
    }
    const components: Components = {
      pre: ({ children, node }) => {
        if (!isValidElement(children)) return <pre>{children}</pre>
        const props = (children as ReactElement<{ className?: string; children?: ReactNode }>).props
        const lang = /language-([\w+-]+)/.exec(props.className ?? '')?.[1] ?? 'text'
        const code = String(props.children ?? '').replace(/\n$/, '')
        if (props.className?.includes('math-display')) return formula(code, true)
        const offset = node?.position?.start.offset
        const item =
          offset === undefined ? undefined : byStart.get(source.indexOf('\n', offset) + 1)
        return (
          <>
            <CodeFrame
              language={lang}
              code={code}
              copy={adapter.shell.copyText}
              canvas={item && onPreview ? () => onPreview(item, 'edit') : undefined}
              preview={
                item && item.kind !== 'code' && onPreview
                  ? () => onPreview(item, 'preview')
                  : undefined
              }
            />
            <RunBlock code={code} language={lang} />
          </>
        )
      },
      code: ({ className, children }) =>
        className?.includes('math-inline') ? (
          formula(String(children), false)
        ) : (
          <code className={className}>{children}</code>
        ),
      a: ({ href, children }) => {
        const index = Number(/^#astelume-source-(\d+)$/.exec(href ?? '')?.[1])
        const source = sources[index - 1]
        if (source) return <SourceLink source={source} index={index} />
        if (!href?.startsWith('https://') || !citationUrl(href)) return <span>{children}</span>
        let url: URL
        try {
          url = new URL(href)
        } catch {
          return <span>{children}</span>
        }
        if (url.username || url.password || url.search || url.hash) return <span>{children}</span>
        return (
          <a
            href={url.href}
            rel="noopener noreferrer nofollow"
            target="_blank"
            onClick={(e) => {
              e.preventDefault()
              void adapter.shell.openExternal(url.href).catch(() => notify('无法打开外部链接'))
            }}
          >
            {children}
          </a>
        )
      },
      img: ({ alt }) => <span>{alt ?? '图片'}</span>,
      input: ({ checked }) => (
        <span aria-label={checked ? '已完成' : '未完成'} role="img">
          {checked ? '☑' : '☐'}
        </span>
      ),
      table: ({ children }) => <Table>{children}</Table>,
    }
    return (
      <div className="markdown">
        <Markdown skipHtml remarkPlugins={[remarkGfm, remarkMath]} components={components}>
          {source}
        </Markdown>
      </div>
    )
  }, [content, citations, items, onPreview, adapter, notify])
}
