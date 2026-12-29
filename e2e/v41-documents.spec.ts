import { expect, test } from '@playwright/test'
import { strToU8, zipSync } from 'fflate'
import { navigate } from './navigation'
import { button, send, start, workspace, accessible } from './workspace'

function pdf() {
  const text =
    'BT /F1 20 Tf 50 700 Td (PDF fixture 41) Tj ET\nBT /F2 18 Tf 50 660 Td <D6D0CEC4> Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R /F2 6 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + text.length + ' >>\nstream\n' + text + '\nendstream',
    '<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /GB-EUC-H /DescendantFonts [7 0 R] >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 0 >> /DW 1000 >>',
  ]
  let stream = '%PDF-1.4\n',
    xref = 'xref\n0 8\n0000000000 65535 f \n'
  for (const [i, obj] of objects.entries()) {
    xref += String(stream.length).padStart(10, '0') + ' 00000 n \n'
    stream += i + 1 + ' 0 obj\n' + obj + '\nendobj\n'
  }
  return Buffer.from(
    stream + xref + 'trailer\n<< /Root 1 0 R /Size 8 >>\nstartxref\n' + stream.length + '\n%%EOF\n',
  )
}
function office(files: Record<string, string>) {
  return Buffer.from(
    zipSync(Object.fromEntries(Object.entries(files).map(([key, value]) => [key, strToU8(value)]))),
  )
}
const docx = office({
  '[Content_Types].xml': '<Types/>',
  'docProps/app.xml': '<Properties><Pages>2</Pages></Properties>',
  'word/document.xml':
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>DOCX 本地内容</w:t></w:r></w:p></w:body></w:document>',
  'word/_rels/document.xml.rels':
    '<Relationships><Relationship Id="x" TargetMode="External" Target="https://should-never-load.example/"/></Relationships>',
})
const xlsx = office({
  '[Content_Types].xml': '<Types/>',
  'xl/workbook.xml':
    '<workbook><sheets><sheet name="正版" sheetId="1" r:id="a"/><sheet name="用量" sheetId="2" r:id="b"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels':
    '<Relationships><Relationship Id="a" Target="worksheets/sheet1.xml"/><Relationship Id="b" Target="worksheets/sheet2.xml"/></Relationships>',
  'xl/sharedStrings.xml': '<sst><si><t>XLSX 共享值</t></si></sst>',
  'xl/worksheets/sheet1.xml':
    '<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>',
  'xl/worksheets/sheet2.xml':
    '<worksheet><sheetData><row><c r="B2"><v>112358</v></c></row></sheetData></worksheet>',
})
const docs = [
  { name: 'sample.pdf', mimeType: 'application/pdf', buffer: pdf() },
  {
    name: 'letter.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: docx,
  },
  {
    name: 'book.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: xlsx,
  },
]
test.describe('local document isolation', () => {
  test.use({ serviceWorkers: 'block' })
  test('the local library shares the offline PDF, Office and text importers', async ({ page }) => {
    const { calls, external, errors } = await workspace(page, () => 'no inference')
    await navigate(page, 'knowledge')
    const textFiles = ['csv', 'md', 'txt', 'json', 'yaml', 'toml'].map((ext) => ({
      name: 'test.' + ext,
      mimeType: 'text/plain',
      buffer: Buffer.from('资料 ' + ext),
    }))
    const expected = [
      'PDF fixture 41',
      'DOCX 本地内容',
      'XLSX 共享值',
      ...textFiles.map((f) => f.buffer.toString()),
    ]
    for (const [i, f] of [...docs, ...textFiles].entries()) {
      await page.getByLabel('导入文档').setInputFiles(f)
      await expect(page.getByPlaceholder('例如 代码审阅清单')).toHaveValue(f.name)
      await expect(page.getByLabel('正文')).toHaveValue(new RegExp(expected[i]!))
      await button(page, '保存条目').click()
      await expect(page.locator('.library-items button')).toHaveCount(i + 1)
    }
    expect({ calls, external, errors }).toEqual({ calls: [], external: [], errors: [] })
  })
  test('lazy file selection and drag/drop deliver only extracted text on explicit send', async ({
    page,
  }) => {
    const assets: string[] = []
    page.on('request', (r) => {
      if (/\/(?:pdf|pdfMaps|office|documents)[.-]/.test(r.url())) assets.push(r.url())
    })
    const { calls, external, errors } = await workspace(page, () => '收到文件')
    expect(assets).toHaveLength(0)
    const chips = page.locator('.composer .file-chip')
    const picker = page.locator('.composer input[type=file]')
    await picker.setInputFiles([
      {
        name: 'file.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from('id,caption\n1,"数据,\n多行"'),
      },
      { name: 'essay.md', mimeType: 'text/markdown', buffer: Buffer.from('# 公开资料') },
      { name: 'letter.txt', mimeType: 'text/plain', buffer: Buffer.from('TXT fixture') },
    ])
    await expect(chips).toHaveCount(3)
    expect(assets).toHaveLength(0)
    await picker.setInputFiles(docs.slice(0, 2))
    await expect(chips).toHaveCount(5)
    await page.locator('.chat-canvas').evaluate((el, base64) => {
      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(
        new File([Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0))], 'book.xlsx'),
      )
      el.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }))
    }, xlsx.toString('base64'))
    await expect(chips).toHaveCount(6)
    await expect(chips.nth(0)).toContainText('2 行')
    await expect(chips.nth(3)).toContainText('1 页')
    await expect(chips.nth(4)).toContainText('2 页')
    await expect(chips.nth(5)).toContainText('2 张工作表')
    await expect(chips.nth(5)).toContainText('Tokens')
    expect(assets.some((url) => url.includes('pdf.worker.min-'))).toBe(true)
    expect(assets.some((url) => url.includes('pdfMaps-'))).toBe(true)
    expect(assets.some((url) => url.includes('office.worker-'))).toBe(true)
    expect(calls).toHaveLength(0)
    expect(external).toEqual([])
    await send(page, '仅整理附件文字')
    expect(calls).toHaveLength(1)
    const body = JSON.stringify(calls[0]!.body)
    for (const part of [
      'PDF fixture 41',
      '中文',
      'DOCX 本地内容',
      'XLSX 共享值',
      '112358',
      'TXT fixture',
      '公开资料',
      '多行',
    ])
      expect(body).toContain(part)
    expect(body).not.toMatch(/%PDF|word\/document|base64|Content_Types|should-never-load/)
    expect(external).toEqual([])
    expect(errors).toEqual([])
    await page.reload()
    await expect(page.locator('.user-message .file-chip')).toHaveCount(6)
  })
})
test('offline preparation includes both workers and all first-use parser chunks', async ({
  page,
  context,
}) => {
  await start(page)
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  await page.reload()
  await navigate(page, 'settings')
  await page.getByRole('tab', { name: '诊断与维护' }).click()
  await button(page, '准备离线渲染资源').click()
  await expect(page.getByText('当前版本的离线渲染资源已就绪')).toBeVisible({ timeout: 12000 })
  await navigate(page, 'workbench')
  await context.setOffline(true)
  await page.reload()
  await expect(page.getByLabel('消息输入框')).toBeEnabled()
  await page.locator('.composer input[type=file]').setInputFiles(docs)
  await expect(page.locator('.composer .file-chip')).toHaveCount(3)
  await accessible(page, 'offline parser context chips')
  await send(page, '阅读摘要')
  await expect(page.locator('.user-message .file-chip')).toHaveCount(3)
})
