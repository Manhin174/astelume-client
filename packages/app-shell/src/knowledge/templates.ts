import { MAX_ATTACHMENT, type Knowledge, type KnowledgeItem } from '@astelume/platform-bridge'

export const templates = [
  [
    '开发调试',
    '代码审查清单',
    '请审查以下 {{语言}} 代码。重点关注 {{关注点}}。按严重性列出有证据的问题，标注相关行、影响、最小修复与回归测试。最后列出尚未验证的假设。\n\n{{代码}}',
  ],
  [
    '开发调试',
    '根因 Debug',
    '环境与版本\n{{环境}}\n\n现象与日志\n{{现象}}\n\n先给出最短复现步骤，再按证据强弱排列可能根因。为每种解释给出能证伪它的检查，最后给出最小改动和回归用例。请标出缺失的信息。',
  ],
  [
    '架构设计',
    '架构决策 ADR',
    '围绕 {{决策主题}} 写一份 ADR。背景和约束如下。\n{{约束}}\n\n对比至少两项可行方案，统一列明一致性、可用性、维护成本及安全边界。给出建议、后果、可观测指标和回滚条件。',
  ],
  [
    '架构设计',
    '接口文档',
    '根据这段接口定义为 {{读者}} 编写接口文档。\n{{接口定义}}\n\n列出方法、路径、鉴权方式、字段类型与约束、请求响应示例、分页、幂等性和错误恢复。未提供的字段注明待确认，示例仅使用占位数据。',
  ],
  [
    '翻译分析',
    '中英技术精译',
    '将以下内容翻译为 {{目标语言}}，保留代码块、API 标识符、数字、单位和链接。保持术语一致，给出独立的歧义说明。先给译文，再给术语对照表。\n\n{{原文}}',
  ],
  [
    '翻译分析',
    '会议纪要提炼',
    '从以下会议记录提取已决定事项、分歧、未决问题和行动项。每项行动附负责人、期限与依据，缺失处标为待定，切勿自行补全。\n\n{{会议记录}}',
  ],
  [
    '文案润色',
    '产品发布文案',
    '为 {{目标读者}} 撰写 {{产品名称}} 的发布说明。按用户任务组织以下事实，说明使用方法与已知限制，不添加未经验证的数据。给出一句标题、简短摘要和可直接使用的正文。\n\n{{更新内容}}',
  ],
  [
    '文案润色',
    '保真精简与润色',
    '将下文改写成适合 {{使用场景}} 的文字，语气为 {{语气}}。保留事实、名称、条件及不确定性，删去重复信息。先输出修订稿，再简述三处重要修改。\n\n{{原文}}',
  ],
].map(([category, name, text], i): KnowledgeItem => ({
  id: 'builtin-' + i,
  type: 'prompt',
  category: category!,
  name: name!,
  text: text!,
}))

export { variables, renderTemplate } from './templateVars'
export function splitReference(text: string) {
  const chunks: string[] = []
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + MAX_ATTACHMENT, text.length)
    if (end < text.length) {
      const part = text.slice(start, end)
      const paragraph = part.lastIndexOf('\n\n')
      const line = part.lastIndexOf('\n')
      if (paragraph >= MAX_ATTACHMENT / 3) end = start + paragraph + 2
      else if (line >= MAX_ATTACHMENT / 3) end = start + line + 1
      else if (/[\uD800-\uDBFF]/.test(part.at(-1)!)) end--
    }
    const block = text.slice(start, end)
    if (block.trim()) chunks.push(block)
    start = end
  }
  return chunks
}
export function saveBlocks(store: Knowledge, name: string, text: string) {
  const chunks = splitReference(text)
  const inserted: string[] = []
  if (!chunks.length) throw new Error('正文为空')
  try {
    for (const [i, block] of chunks.entries()) {
      const id = crypto.randomUUID()
      store.save({
        id,
        name: name.slice(0, 96) + ' · ' + String(i + 1).padStart(2, '0') + '/' + chunks.length,
        type: 'reference',
        text: block,
      })
      inserted.push(id)
    }
    return inserted
  } catch {
    for (const id of inserted) store.remove(id)
    throw new Error('分块保存未完成，请检查剩余空间')
  }
}
