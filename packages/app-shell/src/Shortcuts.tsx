import { ModalDrawer } from '@astelume/ui-kit'
const keys = [
  ['Ctrl + K', '搜索命令、模型和会话'],
  ['Ctrl + /', '打开或收起快捷键速查'],
  ['Ctrl + Shift + F', '全局搜索会话、正文和代码'],
  ['Ctrl + F', '搜索当前会话'],
  ['Enter / Shift + Enter', '会话搜索下一处 / 上一处'],
  ['Ctrl + M', '选择模型与分组'],
  ['Ctrl + Shift + L', '切换专注模式'],
  ['Ctrl + Shift + .', '打开或关闭参数分屏'],
  ['/', '在行首或空格后打开快捷指令'],
  ['↑ ↓ / Enter / Tab', '选择并插入指令或预设'],
  ['@', '挂载资料或选用预设'],
  ['Enter', '发送消息，生成中则排队'],
  ['Shift + Enter', '消息换行'],
  ['Esc', '收起当前浮层'],
]
export function Shortcuts({ close }: { close: () => void }) {
  return (
    <ModalDrawer title="快捷键速查" mode="modal" onClose={close}>
      <div className="stack shortcuts">
        {keys.map(([key, title]) => (
          <div className="spread" key={key}>
            <span>{title}</span>
            <kbd>{key}</kbd>
          </div>
        ))}
        <small>macOS 可用 ⌘ 代替 Ctrl。触屏键盘可用发送按钮提交。</small>
      </div>
    </ModalDrawer>
  )
}
