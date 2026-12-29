import { describe, it, expect, vi } from 'vitest'
import { MAX_ATTACHMENT, type KnowledgeItem } from '@astelume/platform-bridge'
import {
  templates,
  splitReference,
  saveBlocks,
  variables,
  renderTemplate,
} from '../src/knowledge/templates'

describe('parameterized presets', () => {
  it('offers eight editable engineering and creative templates across four categories', () => {
    expect(new Set(templates.map((t) => t.id)).size).toBe(8)
    expect(new Set(templates.map((t) => t.category)).size).toBe(4)
    for (const item of templates) {
      expect(item.type).toBe('prompt')
      expect(item.text.length).toBeLessThan(MAX_ATTACHMENT)
      expect(variables(item.text).length).toBeGreaterThan(0)
    }
  })
  it('deduplicates trimmed Unicode keys and substitutes values literally, in one pass', () => {
    const input = '{{ 语言 }} + {{语言}} / {{__proto__}} / {{待补充}} / {{ }}'
    expect(variables(input)).toEqual(['语言', '__proto__', '待补充'])
    expect(
      renderTemplate(
        input,
        new Map([
          ['语言', '$&{{x}}'],
          ['__proto__', '中文'],
        ]),
      ),
    ).toBe('$&{{x}} + $&{{x}} / 中文 / {{待补充}} / {{ }}')
    expect(variables('{{' + ' '.repeat(31000) + '}}\n{{a\nb}}')).toEqual([])
  })
})
describe('automatic long reference splitting', () => {
  it('keeps paragraphs and surrogate pairs intact without reordering extracted text', () => {
    const paragraph = '字'.repeat(20000) + '\n\n'
    const text = paragraph + 'a'.repeat(MAX_ATTACHMENT - 1) + '𝄞'.repeat(36000)
    const result = splitReference(text)
    expect(result[0]).toBe(paragraph)
    expect(result.join('')).toBe(text)
    expect(
      result.every((chunk) => chunk.length <= MAX_ATTACHMENT && !/[\uD800-\uDBFF]$/.test(chunk)),
    ).toBe(true)
    expect(splitReference(' \n ')).toEqual([])
  })
  it('rolls back only this import if local storage becomes full', () => {
    const saved: KnowledgeItem[] = []
    const remove = vi.fn()
    const store = {
      list: () => saved,
      save: (item: KnowledgeItem) => {
        if (saved.length === 2) throw new Error('full')
        saved.push(item)
      },
      remove,
    }
    expect(() => saveBlocks(store, '项目笔记', 'a'.repeat(65000))).toThrow(/分块/)
    expect(saved.map((s) => s.name)).toEqual(['项目笔记 · 01/3', '项目笔记 · 02/3'])
    expect(remove.mock.calls).toEqual(saved.map((s) => [s.id]))
  })
})
