import { useState } from 'react'
import { TOOL_GUIDES, type ScriptShell } from '@astelume/core-sdk'
import { OpticalButton, SegmentedPill, StatusPill } from '@astelume/ui-kit'
import { Copy, Plug, Terminal } from 'lucide-react'
import { useShell } from '../context'
import { SectionTitle } from '../shared'
import { dshGuide, geminiScript } from './guides'

function Snippet({ title, text }: { title: string; text: string }) {
  const { copy } = useShell()
  return (
    <div className="connect-snippet">
      <div className="spread wrap">
        <strong>{title}</strong>
        <OpticalButton
          variant="ghost"
          aria-label={'复制' + title}
          onClick={() => void copy(text, '已复制' + title)}
        >
          <Copy size={15} />
          复制
        </OpticalButton>
      </div>
      <pre>
        <code>{text}</code>
      </pre>
    </div>
  )
}

export function ConnectionGuides() {
  const { dsh, gemini } = TOOL_GUIDES
  const [shell, setShell] = useState<ScriptShell>('powershell')
  return (
    <div className="connect-guides">
      <section className="panel padded stack">
        <SectionTitle
          title={dsh.name + ' (' + dsh.package + ' v' + dsh.version + ')'}
          icon={Plug}
        />
        <p>从 GitHub 标签或官网 TGZ 选择一个渠道安装。此插件不在公共 npm 发布。</p>
        <Snippet title="GitHub 安装命令" text={dshGuide.github} />
        <Snippet title="官网 TGZ 安装命令" text={dshGuide.download} />
        <details>
          <summary>检查 SHA-256 与本地安装</summary>
          <p>
            如需先验证，请将上述 TGZ 下载到当前目录，用 PowerShell 对照官网 dsh-release.json
            和本版摘要。仅在返回 SHA-256 OK 后安装本地文件。
          </p>
          <Snippet title="SHA-256 校验命令" text={dshGuide.verify} />
          <Snippet title="已校验的本地安装命令" text={dshGuide.local} />
        </details>
        <p>
          在 DSH 的「设置 → Astelume」选择「连接 Astelume」，核对浏览器与 DSH
          的验证码，检查权限后完成设备授权。
        </p>
        <p className="notice">图片、视频、音频默认关闭，需要分别手动开启。请在提交前确认费用。</p>
      </section>
      <section className="panel padded stack">
        <SectionTitle title={gemini.name} icon={Terminal}>
          <StatusPill>当前终端</StatusPill>
        </SectionTitle>
        <p>
          脚本使用 Astelume 官方地址。请在本机终端按提示输入该站点的 API Key，随后在同一终端启动
          gemini。
        </p>
        <SegmentedPill<ScriptShell>
          label="Gemini CLI 脚本环境"
          value={shell}
          onChange={setShell}
          options={[
            { value: 'powershell', label: 'PowerShell 脚本' },
            { value: 'bash', label: 'Bash 脚本' },
          ]}
        />
        <Snippet
          title={'Gemini CLI ' + (shell === 'powershell' ? 'PowerShell' : 'Bash') + ' 脚本'}
          text={geminiScript(shell)}
        />
        <p>复制内容不含密钥。环境变量在当前终端及其子进程中生效，使用结束后请关闭终端。</p>
      </section>
    </div>
  )
}
