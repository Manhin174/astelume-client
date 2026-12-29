import { Database, HeartPulse, MessagesSquare, Palette, Server } from 'lucide-react'

export const sections = [
  { id: 'appearance', name: '外观与动效', icon: Palette },
  { id: 'conversation', name: '对话、语音与预算', icon: MessagesSquare },
  { id: 'gateway', name: '网关与账号', icon: Server },
  { id: 'data', name: '数据、备份与同步', icon: Database },
  { id: 'maintenance', name: '诊断与维护', icon: HeartPulse },
] as const
export type SettingsSection = (typeof sections)[number]['id']

// Search only this public vocabulary. Credentials, form values and personal notes never enter the index.
const settings = {
  theme: [
    'appearance',
    '主题',
    '外观 跟随系统 日光瓷白 烟熏陶黑 晴空蓝 暗夜星云 羊皮纸护眼 极客纯黑 daybreak nebula parchment obsidian 浅色 深色 theme light dark system',
  ],
  accent: [
    'appearance',
    '光学强调色',
    '外观 钴蓝 松青 绿 琥珀 金 曜石 石墨 青灰 accent color cobalt pine amber slate',
  ],
  density: ['appearance', '界面密度', '外观 舒适 紧凑 spacing density compact comfortable'],
  font: ['appearance', '对话字号', '基础字号 外观 字体 大小 字号 缩放 font size text'],
  motion: [
    'appearance',
    '动效强度',
    '饱满 柔和 流畅 极简 动画 减弱运动 motion animation full soft fluid minimal reduced motion',
  ],
  transparency: [
    'appearance',
    '减弱透明效果',
    '外观 玻璃 模糊 强度 实色 磨砂 transparency glass blur',
  ],
  spectrum: [
    'appearance',
    '星云紫光',
    '推理 思考 等级 星尘 动态光谱 主题强调色 nebula reasoning spectrum',
  ],
  title: ['conversation', '自动生成会话标题', '对话 工作台 title chat auto'],
  instructions: ['conversation', '全局自定义指令', '系统 提示词 prompt custom instructions'],
  memory: ['conversation', '个人记忆', '偏好 背景 记忆内容 memory memories personal'],
  voice: [
    'conversation',
    '语音听写与回答朗读',
    '音频 浏览器 网关 voice dictation speech whisper tts',
  ],
  balance: ['conversation', '低余额提醒', '美元 阈值 警报 balance alert quota'],
  budget: [
    'conversation',
    '费用与上下文提醒',
    '输入费 上下文 阈值 软预算提醒阈值 每日 单会话 每月 美元 人民币 budget tokens cost context limit',
  ],
  profiles: [
    'gateway',
    '网关档案',
    '网关配置 新增 切换 多网关 独立 模型 profile gateway ollama lm studio',
  ],
  credentials: [
    'gateway',
    '当前网关凭据',
    '网关地址 推理密钥 授权 令牌 用户 ID 账号 base url password api key token credentials',
  ],
  account: [
    'gateway',
    '中转站账号',
    '同源 登录 退出 注销 返回 控制台 统一账户 account login logout sign out dashboard wallet',
  ],
  netPlan: ['gateway', 'Astelume Net 套餐', '网络中心 流量 续费 升级 重置订阅 同步码 到期 network'],
  export: ['data', '快速导出', '数据 会话 明文 json markdown export'],
  backup: [
    'data',
    '本机迁移与完整备份',
    '迁移 加密 全库 独立备份口令 恢复 导入 chatgpt claude backup import passphrase password',
  ],
  sync: [
    'data',
    '跨设备端到端加密同步',
    '口令 同步包 自托管 端点 云端 加密 金库 零知识 sync e2ee https bearer password passphrase',
  ],
  health: [
    'maintenance',
    '系统健康自检',
    '目录缓存 清除 强制刷新 诊断 维护 版本 健康 health check diagnostics cache reload',
  ],
  probe: [
    'maintenance',
    '连通性诊断',
    '无计费检测 网络 代理 网关 连接 鉴权 network connectivity proxy probe status',
  ],
  offline: [
    'maintenance',
    '离线渲染资源',
    '缓存 公式 图表 文档 预览 渲染器 offline renderer cache pwa',
  ],
  desktop: [
    'maintenance',
    '桌面客户端',
    '托盘 代理 更新 快捷键 全局 截屏 划词 desktop tauri tray proxy update hotkey',
  ],
} as const satisfies Record<string, readonly [SettingsSection, string, string]>
type Item = keyof typeof settings
const ids = Object.keys(settings) as Item[]
export function filterSettings(query: string, desktop: boolean, target?: Item) {
  const terms = query.trim().normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean)
  const searching = terms.length > 0
  const results = ids.flatMap((id) => {
    if (id === 'desktop' && !desktop) return []
    const [section, name, synonyms] = settings[id]
    const text = (name + ' ' + synonyms).toLowerCase()
    return terms.every((term) => text.includes(term)) ? [{ id, section, name }] : []
  })
  function show(...items: Item[]) {
    return results.some(({ id }) => items.includes(id))
  }
  function row(id: Item) {
    return {
      id: 'setting-' + id,
      tabIndex: -1,
      hidden: !show(id),
      'data-match': searching ? show(id) : target === id,
    }
  }
  return { searching, results, show, row }
}
export type SettingsFilter = ReturnType<typeof filterSettings>
export type SettingsItem = Item
