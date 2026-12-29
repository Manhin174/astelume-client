import { unzipSync } from 'fflate'
import { SaxesParser } from 'saxes'

// Parse only text-bearing XML. No embedded packages, HTML, stylesheets, VBA,
// external relationships or formula evaluation. Nothing is mounted in a DOM.
const invalid = (): never => {
  throw new Error('无法读取 Office 文档')
}
const local = (name: string) => name.slice(name.lastIndexOf(':') + 1)
const maxText = 512 * 1024
type Reader = {
  open?: (name: string, attributes: Record<string, string>) => void
  close?: (name: string) => void
  text?: (text: string) => void
}
function xml(bytes: Uint8Array | undefined, reader: Reader) {
  if (!bytes) return invalid()
  const parser = new SaxesParser({ xmlns: false })
  let depth = 0
  parser.on('doctype', invalid)
  parser.on('error', invalid)
  parser.on('opentag', (t) => {
    if (++depth > 128) invalid()
    reader.open?.(local(t.name), t.attributes)
  })
  parser.on('closetag', (t) => {
    depth--
    reader.close?.(local(t.name))
  })
  parser.on('text', (text) => reader.text?.(text))
  parser.on('cdata', (text) => reader.text?.(text))
  parser.write(new TextDecoder('utf-8', { fatal: true }).decode(bytes)).close()
}

function documentText(bytes?: Uint8Array, props?: Uint8Array) {
  let pages: number | undefined
  if (props) {
    let field = false
    xml(props, {
      open(n) {
        field = n === 'Pages'
      },
      text(v) {
        if (field && /^\d{1,6}$/.test(v.trim()) && Number(v) > 0) pages = Number(v)
      },
      close() {
        field = false
      },
    })
  }
  let content = ''
  let text = false
  let deleted = 0
  xml(bytes, {
    open(name) {
      if (name === 'del') deleted++
      if (name === 't') text = true
      if (name === 'tab') content += '\t'
      if (name === 'br' || name === 'cr') content += '\n'
    },
    text(value) {
      if (text && !deleted) content += value
      if (content.length > maxText) invalid()
    },
    close(name) {
      if (name === 't') text = false
      if (name === 'del') deleted--
      if (name === 'p' || name === 'tr') content += '\n'
      if (name === 'tc') content = content.replace(/\n$/, '') + '\t'
    },
  })
  const result = content
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (!result) return invalid()
  return { text: result, ...(pages ? { pages } : {}) }
}
function spreadsheet(files: Record<string, Uint8Array>) {
  const names: { title: string; id: string }[] = []
  const links = new Map<string, string>()
  const shared: string[] = []
  let current = '',
    text = false
  xml(files['xl/workbook.xml'], {
    open(name, attrs) {
      if (name === 'sheet')
        names.push({ title: attrs.name ?? 'Sheet ' + (names.length + 1), id: attrs['r:id'] ?? '' })
    },
  })
  if (!names.length || names.length > 128) return invalid()
  if (files['xl/_rels/workbook.xml.rels'])
    xml(files['xl/_rels/workbook.xml.rels'], {
      open(name, a) {
        if (name !== 'Relationship' || a.TargetMode === 'External' || !a.Id || !a.Target) return
        const target = a.Target.startsWith('/') ? a.Target.slice(1) : 'xl/' + a.Target
        if (/^xl\/worksheets\/[\w.-]+\.xml$/.test(target)) links.set(a.Id, target)
      },
    })
  if (files['xl/sharedStrings.xml'])
    xml(files['xl/sharedStrings.xml'], {
      open(n) {
        if (n === 'si') current = ''
        if (n === 't') text = true
      },
      text(t) {
        if (text) current += t
      },
      close(n) {
        if (n === 't') text = false
        if (n === 'si') {
          if (shared.length >= 200000) invalid()
          shared.push(current)
        }
      },
    })
  let result = '',
    rows = 0,
    cellBytes = 0
  for (const [index, sheet] of names.entries()) {
    const path =
      links.get(sheet.id) ??
      (!files['xl/_rels/workbook.xml.rels']
        ? 'xl/worksheets/sheet' + (index + 1) + '.xml'
        : undefined)
    if (!path) return invalid()
    result += '\n【工作表 · ' + sheet.title + '】\n'
    let cell = '',
      type = '',
      reading = false,
      columns: string[] = [],
      column = 0
    xml(files[path], {
      open(n, a) {
        if (n === 'row') columns = []
        if (n === 'c') {
          cell = ''
          type = a.t ?? ''
          const ref = /^([A-Z]{1,3})\d+$/.exec(a.r ?? '')?.[1]
          column = ref
            ? [...ref].reduce((acc, ch) => acc * 26 + ch.charCodeAt(0) - 64, 0) - 1
            : columns.length
          if (column >= 16384) invalid()
        }
        if (n === 'v' || n === 't') reading = true
      },
      text(t) {
        if (reading) cell += t
      },
      close(n) {
        if (n === 'v' || n === 't') reading = false
        if (n === 'c') {
          const value =
            type === 's'
              ? (shared[Number(cell)] ?? '')
              : type === 'b'
                ? cell === '1'
                  ? 'TRUE'
                  : 'FALSE'
                : cell
          cellBytes += value.length
          if (cellBytes > maxText) invalid()
          columns[column] = value.replace(/[\r\n\t]+/g, ' ')
        }
        if (n === 'row') {
          const row = columns.join('\t').trimEnd()
          if (row.trim()) {
            result += row + '\n'
            rows++
          }
          if (result.length > maxText) invalid()
        }
      },
    })
  }
  if (!rows) return invalid()
  return { text: result.trim(), sheets: names.length, rows }
}
export function parseOffice(data: Uint8Array, extension: string) {
  let count = 0,
    bytes = 0
  const seen = new Set<string>()
  const files = unzipSync(data, {
    filter(file) {
      if (++count > 4096) invalid()
      if (
        !(extension === 'docx'
          ? ['word/document.xml', 'docProps/app.xml'].includes(file.name)
          : /^xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[\w.-]+\.xml)$/.test(
              file.name,
            ))
      )
        return false
      if (!Number.isSafeInteger(file.originalSize) || file.originalSize < 0 || seen.has(file.name))
        invalid()
      seen.add(file.name)
      bytes += file.originalSize
      if (bytes > 20 * 1024 * 1024 || file.originalSize > Math.max(128 * 1024, file.size * 500))
        invalid()
      return true
    },
  })
  return extension === 'docx'
    ? documentText(files['word/document.xml'], files['docProps/app.xml'])
    : spreadsheet(files)
}
