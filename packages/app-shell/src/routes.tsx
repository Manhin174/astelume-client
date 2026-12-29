import { Component, lazy, Suspense, type ReactNode } from 'react'
import {
  BookOpen,
  FlaskConical,
  Boxes,
  Cable,
  CodeXml,
  Images,
  KeyRound,
  MessageSquareText,
  MonitorSmartphone,
  Network,
  Settings,
  Unplug,
} from 'lucide-react'
import { Busy } from './shared'

export const sections = [
  {
    name: 'AI 创作',
    items: [
      { id: 'workbench', label: '对话工作台', title: 'AI 对话工作台', icon: MessageSquareText },
      { id: 'knowledge', label: '预设与知识库', title: 'Prompt 与本地知识库', icon: BookOpen },
      { id: 'studio', label: '多模态工坊', title: '多模态工坊', icon: Images },
    ],
  },
  {
    name: '开发与接入',
    items: [
      { id: 'models', label: '模型广场', title: '模型广场与实时报价', icon: Boxes },
      { id: 'connect', label: '一键接入', title: '一键接入中心', icon: Cable },
      { id: 'mcp', label: 'MCP 管理', title: 'MCP 管理', icon: Unplug },
      { id: 'eval', label: '批量评测', title: '批量评测 Eval', icon: FlaskConical },
      { id: 'toolbox', label: '开发者工具箱', title: '开发者工具箱', icon: CodeXml },
    ],
  },
  {
    name: '网络与远控',
    items: [
      { id: 'network', label: '网络中心', title: '网络中心', icon: Network },
      { id: 'remote', label: '远控工作台', title: '远控工作台', icon: MonitorSmartphone },
    ],
  },
  {
    name: '资产与系统',
    items: [
      { id: 'keys', label: '资产与密钥', title: '密钥与余额账本', icon: KeyRound },
      { id: 'settings', label: '设置与诊断', title: '系统设置与诊断', icon: Settings },
    ],
  },
] as const
export type PageEntry = (typeof sections)[number]['items'][number]
export type Page = PageEntry['id']
export const pages = sections.flatMap<PageEntry>((group) => group.items)

const optional = {
  connect: lazy(() => import('./connect/ConnectHub').then((m) => ({ default: m.ConnectHub }))),
  models: lazy(() => import('./models/ModelPlaza').then((m) => ({ default: m.ModelPlaza }))),
  keys: lazy(() => import('./keys/KeysBalance').then((m) => ({ default: m.KeysBalance }))),
  settings: lazy(() =>
    import('./settings/SettingsPage').then((m) => ({ default: m.SettingsPage })),
  ),
  knowledge: lazy(() => import('./knowledge/Knowledge')),
  eval: lazy(() => import('./eval/Eval')),
  toolbox: lazy(() => import('./toolbox/Toolbox')),
  studio: lazy(() => import('./capability/Studio')),
  network: lazy(() => import('./network/Network')),
  remote: lazy(() => import('./remote/Remote')),
  mcp: lazy(() => import('./mcp/Mcp')),
}
class RouteBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  override render() {
    if (this.state.failed)
      return (
        <section role="alert" className="panel padded stack">
          <h1>此模块暂不可用</h1>
          <p>请检查网络和应用版本。离线时可使用已缓存的模块。</p>
          <button className="link" onClick={() => window.location.reload()}>
            重新载入
          </button>
        </section>
      )
    return this.props.children
  }
}
export function OptionalPage({ page }: { page: Exclude<Page, 'workbench'> }) {
  const View = optional[page]
  return (
    <RouteBoundary key={page}>
      <Suspense fallback={<Busy text="正在载入模块" />}>
        <View />
      </Suspense>
    </RouteBoundary>
  )
}
