import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Braces,
  Check,
  ChevronDown,
  ChevronUp,
  CodeXml,
  Copy,
  Database,
  FileCode2,
  FileJson,
  FileText,
  Pen,
  GitCompareArrows,
  Hash,
  PanelRightOpen,
  Terminal,
  Workflow,
  WrapText,
} from 'lucide-react'
import type Prism from 'prismjs'
import { OpticalButton } from './components'

function languageInfo(input: string): [typeof FileCode2, string] {
  const key = input.toLowerCase()
  switch (key) {
    case 'js':
    case 'javascript':
      return [Braces, 'JavaScript']
    case 'ts':
    case 'typescript':
      return [Braces, 'TypeScript']
    case 'tsx':
    case 'jsx':
      return [Braces, key.toUpperCase()]
    case 'md':
    case 'markdown':
      return [FileText, 'Markdown']
    case 'py':
    case 'python':
      return [FileCode2, 'Python']
    case 'rust':
    case 'rs':
      return [FileCode2, 'Rust']
    case 'go':
      return [FileCode2, 'Go']
    case 'sql':
      return [Database, 'SQL']
    case 'mermaid':
      return [Workflow, 'Mermaid']
    case 'json':
      return [FileJson, 'JSON']
    case 'diff':
    case 'patch':
      return [GitCompareArrows, 'Diff']
    case 'html':
    case 'css':
    case 'xml':
    case 'svg':
      return [CodeXml, key.toUpperCase()]
    case 'bash':
    case 'sh':
    case 'shell':
    case 'powershell':
      return [Terminal, input]
    default:
      return [FileCode2, input]
  }
}

// Split the classified tokens, not the input, to preserve multi-line syntax.
// All text is rendered by React. No code or token can introduce raw markup.
function highlight(code: string, language: string, engine?: typeof Prism) {
  const grammar =
    engine && Object.hasOwn(engine.languages, language) ? engine.languages[language] : null
  const lines: ReactNode[][] = [[]]
  const walk = (tokens: (string | Prism.Token)[], style = '') => {
    for (const token of tokens) {
      if (typeof token !== 'string') {
        walk(Array.isArray(token.content) ? token.content : [token.content], token.type)
        continue
      }
      token.split('\n').forEach((piece, i) => {
        if (i) lines.push([])
        const line = lines.at(-1)!
        if (piece)
          line.push(
            style ? (
              <span key={line.length} className={'token syntax-' + style}>
                {piece}
              </span>
            ) : (
              piece
            ),
          )
      })
    }
  }
  if (engine && grammar && typeof grammar === 'object' && code.length <= 48000) {
    try {
      walk(engine.tokenize(code, grammar))
      return lines
    } catch {
      /* large or unusual grammars fall back to plain text */
    }
  }
  return code.split('\n').map((line) => [line])
}
let cachedEngine: typeof Prism | undefined
export function CodeFrame({
  code,
  language = 'text',
  copy,
  canvas,
  preview,
  deferHighlight = false,
}: {
  code: string
  language?: string
  copy?: (value: string) => Promise<void>
  canvas?: () => void
  preview?: () => void
  deferHighlight?: boolean
}) {
  const [LanguageIcon, label] = languageInfo(language)
  const sourceId = useId()
  const frame = useRef<HTMLDivElement>(null)
  const [feedback, setFeedback] = useState<{ source: string; text: string; id: number }>()
  const copyId = useRef(0)
  const message = feedback?.source === code ? feedback.text : ''
  const [numbers, setNumbers] = useState(false)
  const [wrap, setWrap] = useState(false)
  const [expand, setExpand] = useState(false)
  const diff = /^(diff|patch)$/i.test(language)
  const normalized = useMemo(() => code.replace(/\r\n?/g, '\n'), [code])
  const rawDiff = useMemo(() => (diff ? normalized.split('\n') : []), [normalized, diff])
  const [engine, setEngine] = useState(() => cachedEngine)
  const supported = code.length <= 48000 && !/^(?:text|plaintext|plain|none)$/i.test(language)
  useEffect(() => {
    if (!supported || engine) return
    let active = true
    let observer: IntersectionObserver | undefined
    function load() {
      if (!active) return
      observer?.disconnect()
      void import('./syntax')
        .then((module) => {
          cachedEngine = module.default
          if (active) setEngine(module.default)
        })
        .catch(() => {
          /* The code and copy action work when optional colorization is offline. */
        })
    }
    // A below-the-fold example remains selectable and copyable immediately.
    if (deferHighlight && frame.current && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) load()
      })
      observer.observe(frame.current)
    } else load()
    return () => {
      active = false
      observer?.disconnect()
    }
  }, [supported, engine, deferHighlight])
  const lines = useMemo(
    () => highlight(normalized, diff ? 'diff' : language.toLowerCase(), engine),
    [normalized, language, diff, engine],
  )
  const long = lines.length > 30
  const visible = long && !expand ? lines.slice(0, 12) : lines
  useEffect(() => {
    if (!feedback) return
    const timer = setTimeout(() => setFeedback(undefined), 1800)
    return () => clearTimeout(timer)
  }, [feedback])
  async function copyCode() {
    const id = ++copyId.current
    try {
      await (copy ? copy(code) : navigator.clipboard.writeText(code))
      if (copyId.current === id) setFeedback({ source: code, text: '已复制', id })
    } catch {
      if (copyId.current === id) setFeedback({ source: code, text: '复制失败', id })
    }
  }
  return (
    <div ref={frame} className="code-frame">
      <div className="code-head" role="group" aria-label={label + ' 代码工具'}>
        <span className="code-language">
          <LanguageIcon size={15} />
          {label}
        </span>
        <span className="code-lines">{code ? lines.length : 0} 行</span>
        <div className="code-buttons">
          <OpticalButton
            variant="ghost"
            iconOnly
            aria-label="行号"
            aria-controls={sourceId}
            title="显示行号"
            aria-pressed={numbers}
            onClick={() => setNumbers(!numbers)}
          >
            <Hash size={14} />
          </OpticalButton>
          <OpticalButton
            variant="ghost"
            iconOnly
            aria-label="自动换行"
            aria-controls={sourceId}
            title="自动换行"
            aria-pressed={wrap}
            onClick={() => setWrap(!wrap)}
          >
            <WrapText size={15} />
          </OpticalButton>
          {canvas && (
            <OpticalButton
              className="code-canvas"
              variant="ghost"
              title="发送至画布"
              aria-label="发送至画布"
              onClick={canvas}
            >
              <Pen size={15} />
              <span>发送至画布</span>
            </OpticalButton>
          )}
          {preview && (
            <OpticalButton
              variant="ghost"
              iconOnly
              aria-label="在右侧预览"
              title="在右侧预览"
              onClick={preview}
            >
              <PanelRightOpen size={15} />
            </OpticalButton>
          )}
          <OpticalButton
            variant="ghost"
            className="code-copy"
            data-feedback={message === '已复制' ? 'success' : message ? 'error' : undefined}
            onClick={() => void copyCode()}
          >
            {message === '已复制' ? (
              <Check key={feedback?.id} aria-hidden size={14} />
            ) : (
              <Copy aria-hidden size={14} />
            )}
            <span aria-live="polite" aria-atomic="true">
              {message || '复制代码'}
            </span>
          </OpticalButton>
        </div>
      </div>
      <pre
        id={sourceId}
        role="group"
        tabIndex={0}
        aria-label={language + ' 代码'}
        className={wrap ? 'wrap-code' : 'nowrap-code'}
      >
        <code>
          {visible.map((line, i) => (
            <span
              key={i}
              className="syntax-line"
              data-change={
                rawDiff[i]?.startsWith('+')
                  ? 'add'
                  : rawDiff[i]?.startsWith('-')
                    ? 'remove'
                    : undefined
              }
              data-number={numbers ? i + 1 : undefined}
            >
              {line}
              {i < visible.length - 1 ? '\n' : ''}
            </span>
          ))}
          {long && !expand && (
            <span hidden>{normalized.slice(normalized.split('\n', 12).join('\n').length)}</span>
          )}
        </code>
      </pre>
      {long && (
        <OpticalButton
          className="code-toggle"
          variant="ghost"
          aria-expanded={expand}
          aria-controls={sourceId}
          onClick={() => setExpand(!expand)}
        >
          {expand ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          {expand ? '折叠代码' : '展开全部 ' + lines.length + ' 行'}
        </OpticalButton>
      )}
    </div>
  )
}
