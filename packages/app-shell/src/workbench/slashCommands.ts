import Pinyin from 'tiny-pinyin'
import type { KnowledgeItem } from '@astelume/platform-bridge'
import { templates } from '../knowledge/templates'
import { firstVariable } from '../knowledge/templateVars'
import type { ComposeAction } from './Composer'

type Action = ComposeAction & { id: string; title: string; aliases?: string }

const workflows: Action[] = [
  {
    id: 'review',
    title: '代码深度审阅',
    aliases: '代码审查 评审 shencha shenyue code audit',
    prompt:
      '请深度审阅以下代码，按严重程度列出可复现的问题。逐项标注位置、触发条件、影响和最小修复，补充覆盖边界情况的回归测试。把待确认的假设单列。\n\n{{代码}}',
  },
  {
    id: 'explain',
    title: '逐行原理解析',
    aliases: '代码解释 讲解 zhuhang jiexi jieshi walkthrough',
    prompt:
      '请先概述这段代码的目标，再按行号解释控制流、关键数据的变化和设计取舍。用一个具体输入跟踪到输出，并说明容易误解的边界情况。\n\n{{代码}}',
  },
  {
    id: 'refactor',
    title: '安全重构',
    aliases: '改写 chonggou cg clean',
    prompt:
      '请在保持公开接口、错误语义和现有行为的前提下重构以下代码。先指出需要保护的不变量，再给出小步修改的 Diff、等价性测试和回退方法。\n\n{{代码}}',
  },
  {
    id: 'translate',
    title: '技术中英互译',
    aliases: '翻译 精译 fanyi fy translation',
    prompt:
      '请将以下技术内容在中英文之间互译。保留代码、链接、API 名称、版本号、单位和 Markdown 结构。先给出自然准确的译文，再列出有歧义的术语及选择依据。\n\n{{原文}}',
  },
  {
    id: 'summarize',
    title: '结构化要点提炼',
    aliases: '总结 摘要 归纳 zongjie zhaiyao zj summary tldr',
    prompt:
      '请用一句话概括核心结论，按主题列出要点与原文证据，再整理待解决的问题和下一步行动。没有说明的负责人和期限标为待确认。\n\n{{材料}}',
  },
  {
    id: 'sql',
    title: 'SQL 性能优化',
    aliases: '数据库 查询 索引 youhua shujuku query optimize',
    prompt:
      '请分析以下 SQL 的性能瓶颈。先说明需要的数据库版本、表结构和执行计划，再给出语义等价的改写、索引取舍与验证步骤。区分推测和实测结果。\n\n{{SQL}}',
  },
]

function index(action: Action, source?: string) {
  const { title, aliases = '' } = action
  const pinyin = Pinyin.isSupported() ? Pinyin.parse(title).map((t) => t.target) : []
  return {
    ...action,
    source,
    keywords: [title, aliases, pinyin.join(''), pinyin.map((s) => s[0]).join('')]
      .join(' ')
      .toLowerCase()
      .replace(/\s+/g, ' '),
  }
}
type Command = ReturnType<typeof index>

export function commandIndex(items: KnowledgeItem[], actions: Action[]) {
  const local = items
    .filter((p) => p.type === 'prompt')
    .map((p) => index({ id: p.id, title: p.name, prompt: p.text, aliases: p.category }, '我的预设'))
  // A cloned template keeps the original title. Prefer the user's version in
  // the menu while leaving the original available in the knowledge library.
  const saved = new Set(local.map((item) => item.title.trim().toLowerCase()))
  const builtins = templates
    .filter((p) => !saved.has(p.name.toLowerCase()))
    .map((p) => index({ id: p.id, title: p.name, prompt: p.text, aliases: p.category }, '知识库'))
  // Keep the first starter adjacent to personal presets for quick keyboard access.
  const list = [
    ...local,
    ...actions.slice(0, 1).map((a) => index(a)),
    ...workflows.map((a) => index(a)),
    ...actions.slice(1).map((a) => index(a)),
    ...builtins,
  ]
  return (query: string) => {
    if (!query) return list
    const q = query.toLowerCase()
    const score = (c: Command) =>
      !c.source && c.id === q
        ? 4
        : c.title.toLowerCase() === q
          ? 3
          : !c.source && c.id.startsWith(q)
            ? 2
            : c.keywords.includes(q) || (!c.source && c.id.includes(q))
              ? 1
              : 0
    return list.filter(score).sort((a, b) => score(b) - score(a))
  }
}

export function inlinePrompt(value: string, start: number, end: number, action: ComposeAction) {
  const prompt = action.prompt.replace(/\r\n?/g, '\n')
  const variable = firstVariable(prompt)
  return {
    text: value.slice(0, start) + prompt + value.slice(end),
    start: start + (variable?.start ?? prompt.length),
    end: start + (variable?.end ?? prompt.length),
  }
}
