import { useEffect, useMemo, useRef, useState } from 'react'
import { FileCode2, FolderOpen, History, Search, Terminal } from 'lucide-react'
import {
  ModalDrawer,
  OpticalButton,
  OpticalCheckbox,
  OpticalSelect,
  SegmentedPill,
} from '@astelume/ui-kit'
import type {
  CheckOutcome,
  FolderMount,
  SearchResult,
  SnapshotInfo,
  WorkspaceEdit,
  WorkspaceService,
} from '@astelume/platform-bridge'
import { redactPrivate } from '@astelume/core-sdk'
import type { Chat } from './useConversations'
import type { Artifact } from './artifacts'
import { useShell } from '../context'
import {
  parseUnifiedDiff,
  patchChoices,
  reviewFile,
  selectedEdits,
  type ReviewedDiff,
  type Hunk,
} from './unifiedDiff'
import './workspace-diff.css'

type Mode = 'review' | 'search' | 'checks'
type Selection = Map<string, Set<number>>
type Props = {
  chat: Chat
  service: WorkspaceService
  items: Artifact[]
  initial?: string
  close: () => void
}

function Lines({ hunk }: { hunk: Hunk }) {
  const [limit, show] = useState(200)
  return (
    <div className="workspace-lines" tabIndex={0} role="region" aria-label={hunk.header}>
      {hunk.lines.slice(0, limit).map((line, i) => (
        <div data-op={line.op} key={i}>
          <b aria-hidden>{line.op}</b>
          <code>
            {line.text}
            {line.noNewline && <small> ↵ 无末尾换行</small>}
          </code>
        </div>
      ))}
      {limit < hunk.lines.length && (
        <OpticalButton onClick={() => show(limit + 400)}>继续展开</OpticalButton>
      )}
    </div>
  )
}
function Review({
  review,
  chosen,
  select,
  disabled,
}: {
  review: ReviewedDiff[]
  chosen: Selection
  select: (value: Selection) => void
  disabled: boolean
}) {
  return (
    <div className="stack">
      {review.map(({ file, sha256 }) => {
        const selected = chosen.get(file.path) ?? new Set<number>()
        const all = file.hunks.map((_, index) => index)
        const toggle = (indices: number[], on: boolean) => {
          const next = new Set(selected)
          for (const id of indices) {
            if (on) next.add(id)
            else next.delete(id)
          }
          select(new Map(chosen).set(file.path, next))
        }
        return (
          <article
            className="workspace-file"
            key={file.path}
            data-kind={file.kind}
            data-selected={selected.size > 0}
          >
            <header className="spread wrap">
              <OpticalCheckbox
                checked={selected.size === all.length}
                disabled={disabled}
                indeterminate={!!selected.size && selected.size < all.length}
                onChange={(on) => toggle(all, on)}
                aria-label={'选择文件 ' + file.path}
              >
                <bdi>{file.path}</bdi>
              </OpticalCheckbox>
              <small>
                {{ create: '新增', delete: '删除', modify: '修改' }[file.kind]} · {selected.size}/
                {all.length} 块
              </small>
            </header>
            {sha256 && <small className="mono">原始 SHA-256 · {sha256}</small>}
            {file.hunks.map((h, i) => (
              <div key={i}>
                <OpticalCheckbox
                  disabled={disabled}
                  checked={selected.has(i)}
                  onChange={(on) => toggle([i], on)}
                  aria-label={'选择差异块 ' + file.path + ' ' + (i + 1)}
                >
                  <code>{h.header}</code>
                </OpticalCheckbox>
                <Lines hunk={h} />
              </div>
            ))}
          </article>
        )
      })}
    </div>
  )
}

function FileSearch({ folder, service }: { folder: FolderMount; service: WorkspaceService }) {
  const { adapter } = useShell()
  const [query, set] = useState('')
  const [regex, pattern] = useState(false)
  const [caseSensitive, matchCase] = useState(false)
  const [result, show] = useState<SearchResult>()
  const [busy, wait] = useState(false)
  const [preview, view] = useState<{ path: string; line: number; body: string }>()
  const [error, fail] = useState(false)
  async function find() {
    if (!query.trim() || busy) return
    wait(true)
    fail(false)
    view(undefined)
    show(undefined)
    try {
      show(await service.search(folder.id, { query, regex, caseSensitive }))
    } catch {
      fail(true)
    } finally {
      wait(false)
    }
  }
  return (
    <section className="stack">
      <form
        className="row wrap"
        onSubmit={(e) => {
          e.preventDefault()
          void find()
        }}
      >
        <input
          className="input"
          aria-label="工作区搜索内容"
          placeholder="查找代码或文本"
          value={query}
          maxLength={512}
          onChange={(e) => set(e.target.value)}
        />
        <OpticalButton type="submit" disabled={busy || !query.trim()}>
          <Search size={15} />
          搜索文件
        </OpticalButton>
      </form>
      <div className="row wrap">
        <OpticalCheckbox checked={regex} onChange={pattern}>
          正则表达式
        </OpticalCheckbox>
        <OpticalCheckbox checked={caseSensitive} onChange={matchCase}>
          区分大小写
        </OpticalCheckbox>
      </div>
      {error && <p role="alert">查找失败，请检查表达式或授权状态。</p>}
      {result && (
        <>
          <small role="status">
            已扫描 {result.scanned} 个文件 · {result.hits.length} 处匹配
            {(result.truncated || folder.truncated) && ' · 达到上限，结果不完整'}
          </small>
          <div className="workspace-hits">
            {result.hits.map(({ path, line, column, preview }, i) => (
              <button
                key={i}
                type="button"
                disabled={busy}
                onClick={() => {
                  wait(true)
                  fail(false)
                  void adapter
                    .desktop!.folders!.read(folder.id, path)
                    .then((text) => {
                      const rows = redactPrivate(text).split(/\r?\n/),
                        start = Math.max(0, line - 6)
                      view({
                        path,
                        line,
                        body: rows
                          .slice(start, line + 5)
                          .map((row, j) => String(start + j + 1) + '  ' + row)
                          .join('\n'),
                      })
                    })
                    .catch(() => fail(true))
                    .finally(() => wait(false))
                }}
              >
                <small>
                  <bdi>{path}</bdi> · {line}:{column}
                </small>
                <code>{preview}</code>
              </button>
            ))}
          </div>
        </>
      )}
      {preview && (
        <ModalDrawer
          title={preview.path + ' · L' + preview.line}
          mode="modal"
          onClose={() => view(undefined)}
        >
          <pre className="workspace-output">{preview.body}</pre>
        </ModalDrawer>
      )}
    </section>
  )
}

function CheckCard({
  folder,
  service,
  busy,
  block,
}: {
  folder: FolderMount
  service: WorkspaceService
  busy: boolean
  block: (active: boolean) => void
}) {
  const [command, set] = useState('npm test')
  const [ask, approve] = useState<string[]>()
  const [running, run] = useState(false)
  const [seconds, timeout] = useState('60')
  const [error, fail] = useState('')
  const [outcome, finish] = useState<CheckOutcome>()
  const [log, write] = useState('')
  const active = useRef<string | undefined>(undefined)
  useEffect(
    () => () => {
      if (active.current) void service.cancel(active.current).catch(() => {})
    },
    [service],
  )
  function review() {
    const words = command.trim().split(/\s+/)
    fail('')
    if (
      words.length > 16 ||
      words.some((w) => !/^[A-Za-z0-9_:./-]{1,128}$/.test(w)) ||
      !/^(node|npm|cargo|rustc|git|go|python3?|dotnet)$/.test(words[0]!) ||
      !Number.isInteger(Number(seconds)) ||
      Number(seconds) < 1 ||
      Number(seconds) > 60
    ) {
      fail('仅支持一条验证命令，禁止外壳或串联命令。超时范围为 1 至 60 秒。')
      return
    }
    approve(words)
  }
  async function execute() {
    if (!ask || active.current) return
    const runId = crypto.randomUUID()
    active.current = runId
    approve(undefined)
    finish(undefined)
    write('')
    block(true)
    run(true)
    try {
      finish(
        await service.run(
          folder.id,
          { runId, argv: ask, timeoutSeconds: Number(seconds), approved: true },
          (line) =>
            write((prev) =>
              (prev + (line.stream === 'stderr' ? '[stderr] ' : '') + line.text).slice(0, 131072),
            ),
        ),
      )
    } catch {
      fail('检查未执行或意外中断。请检查允许的命令、工作区授权和系统 PATH。')
    } finally {
      active.current = undefined
      run(false)
      block(false)
    }
  }
  return (
    <section className="stack">
      <label className="field">
        验证命令
        <input
          className="input mono"
          value={command}
          disabled={busy}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      <div className="row wrap">
        {[
          'npm test',
          'npm run typecheck',
          'cargo test --locked --offline',
          'git diff --check',
          'node --test',
          'python -m pytest',
          'go test ./...',
          'dotnet test',
        ].map((cmd) => (
          <OpticalButton key={cmd} disabled={busy} onClick={() => set(cmd)}>
            {cmd}
          </OpticalButton>
        ))}
      </div>
      <div className="spread wrap">
        <label className="row">
          超时（秒）
          <input
            className="input"
            type="number"
            min={1}
            max={60}
            value={seconds}
            disabled={busy}
            onChange={(e) => timeout(e.target.value)}
          />
        </label>
        {running ? (
          <OpticalButton
            onClick={() => {
              if (active.current)
                void service.cancel(active.current).catch(() => fail('取消失败，请核对运行状态。'))
            }}
          >
            取消检查
          </OpticalButton>
        ) : (
          <OpticalButton variant="primary" disabled={busy} onClick={review}>
            <Terminal size={15} />
            审阅并运行
          </OpticalButton>
        )}
      </div>
      <small>仅运行一条验证命令。标准输出与错误输出合计上限 128 KiB。请勿输入密钥。</small>
      {error && (
        <p role="alert" className="signal">
          {error}
        </p>
      )}
      {(running || outcome || log) && (
        <div className="workspace-file">
          <strong role="status">
            {running
              ? '正在检查…'
              : outcome
                ? (outcome.cancelled
                    ? '已取消'
                    : outcome.timedOut
                      ? '已超时'
                      : outcome.truncated
                        ? '输出超限，检查停止'
                        : '退出码 ' + outcome.exitCode) +
                  ' · ' +
                  outcome.elapsedMs +
                  ' ms'
                : '检查中断'}
          </strong>
          <pre className="workspace-output" tabIndex={0} role="log" aria-label="验证命令输出">
            {log || '尚无输出'}
          </pre>
        </div>
      )}
      {ask && (
        <ModalDrawer
          title="批准单次检查"
          mode="modal"
          onClose={() => approve(undefined)}
          footer={
            <>
              <OpticalButton onClick={() => approve(undefined)}>拒绝</OpticalButton>
              <OpticalButton variant="primary" onClick={() => void execute()}>
                批准并运行一次
              </OpticalButton>
            </>
          }
        >
          <div className="stack">
            <strong>
              工作区 · <bdi>{folder.name}</bdi> · {seconds} 秒
            </strong>
            <code className="workspace-output">{JSON.stringify(ask)}</code>
            <p>
              测试和构建工具可执行项目代码，可能读写本机文件或访问网络。仅在信任此目录和命令时批准。
            </p>
          </div>
        </ModalDrawer>
      )}
    </section>
  )
}

export default function WorkspaceDiffDrawer({ chat, service, initial, items, close }: Props) {
  const { adapter } = useShell()
  const { folder: mounted, bind, unbind, updateFiles } = chat.tools
  const folder = mounted?.workspace ? mounted : undefined
  const diffs = useMemo(() => patchChoices(items), [items])
  const [mode, changeMode] = useState<Mode>('review')
  const [source, edit] = useState(initial ?? diffs[0]?.source ?? '')
  const [review, setReview] = useState<ReviewedDiff[]>([])
  const [chosen, select] = useState<Selection>(new Map())
  const [approval, approve] = useState<WorkspaceEdit[]>()
  const [busy, block] = useState(false)
  const [checking, check] = useState(false)
  const [error, fail] = useState('')
  const [status, report] = useState('')
  const [history, remember] = useState<SnapshotInfo[]>([])
  const locked = busy || checking
  function reset(value: string) {
    edit(value)
    setReview([])
    approve(undefined)
    select(new Map())
    fail('')
    report('')
  }
  useEffect(() => {
    let disposed = false
    setReview([])
    approve(undefined)
    remember([])
    if (folder)
      void service.snapshots(folder.id).then(
        (results) => {
          if (!disposed) remember(results)
        },
        () => {
          if (!disposed) fail('无法读取本地快照。')
        },
      )
    return () => {
      disposed = true
    }
  }, [folder?.id, service])
  async function action(work: () => Promise<void>, message: string) {
    if (locked) return
    block(true)
    fail('')
    report('')
    try {
      await work()
    } catch (e) {
      fail(
        typeof e === 'string' && /^(文件内容或权限已变化|操作中断|改动为空|还原点无效)/.test(e)
          ? e
          : message,
      )
    } finally {
      block(false)
    }
  }
  async function prepare() {
    if (!folder || !adapter.desktop?.folders) return
    setReview([])
    const results: ReviewedDiff[] = []
    for (const file of parseUnifiedDiff(source)) {
      results.push(
        await reviewFile(file, (path) => adapter.desktop!.folders!.read(folder.id, path)),
      )
    }
    setReview(results)
    select(new Map(results.map(({ file }) => [file.path, new Set(file.hunks.map((_, i) => i))])))
  }
  function ask(all: boolean) {
    try {
      approve(selectedEdits(review, all ? undefined : chosen))
    } catch {
      fail('所选差异块不完整，请重新核对。')
    }
  }
  async function apply() {
    if (!folder || !approval?.length) return
    approve(undefined)
    const saved = await service.apply(folder.id, approval, true)
    updateFiles(folder.id, saved.changes)
    remember((list) => [saved, ...list])
    reset('')
    report('已应用 ' + saved.files + ' 个文件，原始版本已保存至本机快照。')
  }
  async function restore(snapshotId: string) {
    if (!folder) return
    const result = await service.rollback(folder.id, snapshotId, true)
    updateFiles(folder.id, result.changes)
    reset(source)
    remember((list) => list.filter((item) => item.snapshotId !== snapshotId))
    report('已恢复原始文件并移除本次新增文件。')
  }
  const selected = [...chosen.values()].reduce((n, ids) => n + ids.size, 0)
  const count = review.reduce((n, { file }) => n + file.hunks.length, 0)
  return (
    <ModalDrawer
      title="本地编码工作区"
      onClose={() => {
        if (!busy) close()
      }}
    >
      <div className="workspace-editor">
        <div className="workspace-root">
          <FolderOpen size={20} />
          <div>
            <strong>
              <bdi>{folder?.name ?? '尚未授权工作区'}</bdi>
            </strong>
            <small>
              {folder
                ? folder.files.length +
                  ' 个可读文件' +
                  (folder.truncated ? ' · 目录未完全扫描' : '')
                : '仅在本次会话中使用。读取和写入遵守 .gitignore。'}
            </small>
          </div>
          {folder ? (
            <OpticalButton
              disabled={locked}
              onClick={() => void action(unbind, '解除工作区失败。')}
            >
              解除工作区
            </OpticalButton>
          ) : (
            <OpticalButton
              disabled={locked}
              variant="primary"
              onClick={() =>
                void action(() => bind(false, true), '目录授权失败，请检查可读权限和忽略规则。')
              }
            >
              选择并授权工作区
            </OpticalButton>
          )}
        </div>
        {!folder && (
          <p className="subtle">
            只读挂载不会获得写入权限。请在系统选择器中单独授权目录。每批写入和每条验证命令都需要你批准。
            {mounted && !chat.tools.projectMount ? '新授权会替换此会话的只读挂载。' : ''}
          </p>
        )}
        {error && (
          <p role="alert" className="signal">
            {error}
          </p>
        )}
        {status && <p role="status">{status}</p>}
        {folder && (
          <>
            {history.length > 0 && (
              <div className="workspace-history">
                <div className="row">
                  <History size={16} />
                  <strong>本地快照 · {history.length}</strong>
                </div>
                <div>
                  {history.map((item) => (
                    <OpticalButton
                      key={item.snapshotId}
                      disabled={locked}
                      onClick={() =>
                        void action(
                          () => restore(item.snapshotId),
                          '回滚失败。文件可能已被修改，已停止恢复。',
                        )
                      }
                    >
                      {item.pending ? '恢复中断操作' : '一键回滚'} · {item.files} 个文件 ·{' '}
                      {new Date(item.createdAt).toLocaleString()}
                    </OpticalButton>
                  ))}
                </div>
              </div>
            )}
            <SegmentedPill<Mode>
              label="工作区工具"
              options={[
                { value: 'review', label: '差异审阅', disabled: locked },
                { value: 'search', label: '本地搜索', disabled: locked },
                { value: 'checks', label: '运行检查', disabled: locked },
              ]}
              value={mode}
              onChange={(m) => {
                changeMode(m)
                fail('')
                report('')
              }}
            />
            <div hidden={mode !== 'search'}>
              <FileSearch key={folder.id} folder={folder} service={service} />
            </div>
            <div hidden={mode !== 'checks'}>
              <CheckCard
                key={folder.id}
                folder={folder}
                service={service}
                busy={locked}
                block={check}
              />
            </div>
          </>
        )}
        {mode === 'review' && (
          <div className="stack">
            {diffs.length > 0 && (
              <OpticalSelect
                label="对话中的补丁"
                disabled={locked}
                value={diffs.find((a) => a.source === source)?.id ?? 'draft'}
                options={[
                  { value: 'draft', label: '手动输入' },
                  ...diffs.map((d, i) => ({
                    value: d.id,
                    label: (i === 0 ? '最新 · ' : '') + d.filename + ' · v' + (d.version + 1),
                  })),
                ]}
                onChange={(id) => reset(diffs.find((a) => a.id === id)?.source ?? '')}
              />
            )}
            <label className="field">
              Unified Diff
              <textarea
                value={source}
                className="input mono"
                rows={review.length ? 4 : 10}
                disabled={locked}
                placeholder="粘贴补丁，或选择对话中的 diff 代码块"
                onChange={(e) => reset(e.target.value)}
              />
            </label>
            <div className="spread wrap">
              <small>最多 64 个 UTF-8 文件，每个 512 KiB。写入前再次验证 SHA-256。</small>
              <OpticalButton
                disabled={!folder || !source.trim() || locked}
                onClick={() =>
                  void action(prepare, '无法审阅，请检查补丁格式、路径、文件原文与忽略规则。')
                }
              >
                <FileCode2 size={16} />
                审阅差异
              </OpticalButton>
            </div>
            {!!review.length && (
              <>
                <Review review={review} chosen={chosen} select={select} disabled={locked} />
                <div className="workspace-review-actions row wrap">
                  <small>
                    已选 {selected}/{count} 块
                  </small>
                  <OpticalButton
                    disabled={locked}
                    onClick={() => {
                      reset('')
                      report('已拒绝补丁，工作区未更改。')
                    }}
                  >
                    拒绝
                  </OpticalButton>
                  <OpticalButton
                    disabled={!selected || locked}
                    variant="tint"
                    onClick={() => ask(false)}
                  >
                    仅应用所选
                  </OpticalButton>
                  <OpticalButton disabled={locked} variant="primary" onClick={() => ask(true)}>
                    全部应用
                  </OpticalButton>
                </div>
              </>
            )}
          </div>
        )}
        {folder && approval && (
          <ModalDrawer
            title="确认写入工作区"
            mode="modal"
            onClose={() => approve(undefined)}
            footer={
              <>
                <OpticalButton onClick={() => approve(undefined)}>取消</OpticalButton>
                <OpticalButton
                  variant="primary"
                  onClick={() => void action(apply, '应用失败，请重新审阅差异并检查权限。')}
                >
                  确认写入 {approval.length} 个文件
                </OpticalButton>
              </>
            }
          >
            <div className="stack">
              <strong>
                工作区 · <bdi>{folder.name}</bdi>
              </strong>
              <p>将保存完整本地快照。任一文件原文不匹配，整批写入都会停止。</p>
              {approval.map((a) => (
                <small key={a.path}>
                  {a.content === null ? '删除' : a.expectedSha256 ? '修改' : '新增'} ·{' '}
                  <bdi>{a.path}</bdi>
                </small>
              ))}
            </div>
          </ModalDrawer>
        )}
      </div>
    </ModalDrawer>
  )
}
