import { describe, it, expect } from 'vitest'
import { zipSync, strToU8 } from 'fflate'
import { parseOffice } from '../src/workbench/office'
function archive(parts: Record<string, string>) {
  return zipSync(
    Object.fromEntries(Object.entries(parts).map(([name, xml]) => [name, strToU8(xml)])),
  )
}
const sheet = (xml: string) => '<worksheet><sheetData>' + xml + '</sheetData></worksheet>'
describe('local OOXML readers', () => {
  it('extracts only text runs and page metadata, including escaped text but not revisions, macro or external content', () => {
    const zip = archive({
      'docProps/app.xml': '<Properties><Pages>3</Pages></Properties>',
      'word/document.xml':
        '<w:document><w:body><w:p><w:r><w:t>本地 &amp; private</w:t><w:tab/><w:t>text</w:t></w:r></w:p><w:del><w:t>deleted</w:t></w:del><w:p><w:r><w:t>next</w:t></w:r></w:p></w:body></w:document>',
      'word/vbaProject.bin': 'must not be read',
      'word/_rels/document.xml.rels':
        '<Relationship TargetMode="External" Target="https://untrusted.example"/>',
    })
    expect(parseOffice(zip, 'docx')).toEqual({ text: '本地 & private\ttext\nnext', pages: 3 })
  })
  it('respects workbook order, sparse columns, shared and rich inline strings and cached values without evaluating formulas', () => {
    const zip = archive({
      'xl/workbook.xml':
        '<workbook><sheets><sheet name="First" r:id="b"/><sheet name="Second" r:id="a"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels':
        '<Relationships><Relationship Id="a" Target="worksheets/sheet1.xml"/><Relationship Id="b" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
      'xl/worksheets/sheet1.xml': sheet(
        '<row><c t="s"><v>0</v></c><c r="C1"><f>WEBSERVICE("https://fixture.example")</f><v>9</v></c></row>',
      ),
      'xl/worksheets/sheet2.xml': sheet(
        '<row><c t="inlineStr"><is><t>题目</t></is></c><c t="b"><v>1</v></c></row>',
      ),
      'xl/sharedStrings.xml': '<sst><si><r><t>组合</t></r><r><t>内容</t></r></si></sst>',
    })
    expect(parseOffice(zip, 'xlsx')).toEqual({
      sheets: 2,
      rows: 2,
      text: '【工作表 · First】\n题目\tTRUE\n\n【工作表 · Second】\n组合内容\t\t9',
    })
  })
  it('fails closed on DTD, excessive nesting, suspicious expansion, malformed archives and external sheet relationships', () => {
    for (const text of [
      '<!DOCTYPE body SYSTEM "https://fixture.example"><body><t>body</t></body>',
      '<t>bad',
      '<r>'.repeat(129) + '<t>deep</t>' + '</r>'.repeat(129),
      '<t>' + 'x'.repeat(600000) + '</t>',
    ]) {
      expect(() => parseOffice(archive({ 'word/document.xml': text }), 'docx')).toThrow()
    }
    expect(() => parseOffice(archive({ '../word/document.xml': '<t>data</t>' }), 'docx')).toThrow()
    expect(() => parseOffice(new Uint8Array([6, 5]), 'xlsx')).toThrow()
    expect(() =>
      parseOffice(
        archive({
          'xl/workbook.xml': '<workbook><sheet name="Blocked" r:id="x"/></workbook>',
          'xl/_rels/workbook.xml.rels':
            '<Relationships><Relationship Id="x" TargetMode="External" Target="https://fixture.example"/></Relationships>',
          'xl/worksheets/sheet1.xml': sheet('<row><c><v>bad</v></c></row>'),
        }),
        'xlsx',
      ),
    ).toThrow()
  })
})
