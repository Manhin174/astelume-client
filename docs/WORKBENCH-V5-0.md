# 工作台 v5.0 · 客户端 0.5.0

## 在模型广场选模型

从 Hub 打开 `/client/?model=<编码后的模型名>&group=<编码后的分组名>#models` 可直接查看详情。将页签改为 `#chat` 可带入新对话。未指定分组时省略整个 `group` 参数。两条入口只接受型号与分组，读完会从地址栏清除查询串。未知字段和密钥选择字段被丢弃，重复的模型或分组、疑似凭据、不可用的组合不会作为自定义路由使用。历史 `#workbench` 账号链接保留原有校验。

在正式网关同源、启用会话支持、使用默认网关且未选择额外配置时，未提供凭据的访客首次进入会并发读取一次 `GET /api/pricing` 和 `GET /api/status`。请求省略凭据，切换页面或恢复标签页可见性不会触发访客轮询。原有同源账号发现仍可通过 `POST /api/user/auth/refresh` 检查浏览器会话。目录不会创建或选择密钥。未配置的桌面端不自动联网。

模型数、币种、汇率和分组倍率取自目录及状态接口。按阶梯计价的模型使用 `billing_expr`，无法解析时保留未知值。过期报价不作为当前价格。临时断网时可使用有效缓存，缺少有效数据会退回样本，可点「刷新报价」重试。「本地演示模式」表示当前推理仍在本机完成。打开链接或切换模型不会发送提问。

## 组合提问与核对来源

- 按 `Ctrl+M` 搜索模型，收藏项优先。选择模型后可直接核对分组价格和倍率。减少动态效果的系统偏好同样适用于切换和拖入反馈。
- 在输入框粘贴截图，或拖入图片。点缩略图放大。粘贴至少 24 行或 1,800 字符的内容会折叠成带行数和语言提示的文本附件。展开可核对全文，移除后不会随问题发送。附件继续参与原有的大小、敏感信息和上下文检查。
- 在「内置模板库」按分类筛选，或从输入框的 `/` 菜单选择模板，点「填写变量」或按 `Ctrl+Enter`。相同名称的 `{{variable}}` 共用一项值。插入后仍可编辑草稿，需手动发送。保留 `Tab` 直接插入和行内替换。
- 展开「执行时间线」核对思考时长与各次工具调用的参数、结果和状态。未记录耗时的旧消息显示「耗时未知」。点引用编号定位来源卡片，外部链接只在手动打开时访问。点 `[KB-1]` 等片段编号可查看项目资料中的匹配段落，再点「前往项目资料」定位原文档。已移除或内容不一致的片段不会冒充原始证据。

## 分屏编辑与历史版本

从消息中的产物卡打开 HTML、SVG、Mermaid 或 Markdown，选择「实时分屏」。编辑停顿后自动刷新预览，窄屏上下排列。预览失败时保留源码。预览使用隔离的 iframe，脚本只在已有受限解释器路径中执行。不会赋予同源权限或开放外部网络。导出的独立文件包含原始源码，离开预览环境后请先检查再运行。

停笔约 650 毫秒、生成修改或关闭面板时会尝试保存草稿快照。会话内按对话、消息、类型和代码块位置区分记录，同一块最多 24 个快照，最多保留 32 组、合计 200 万字符。空白、重复、过长或含检测到的凭据的内容不写入快照。可以比较差异、恢复到编辑器或直接下载指定版本。恢复草稿保留原回答，回退回答会选择已有消息版本。刷新页面会清空内存中的草稿和快照，已保存的回答版本仍可读取。

## 工坊任务与原图对比

实时媒体生成仍需逐次确认。Web/PWA 刷新后可按已保存的轮询偏好继续查询原回执。换密钥、回执缺失或已暂停时不会自动发起查询。不会重新提交生成任务。详情见[异步任务](ASYNC-TASKS.md#状态存储与恢复)。

在双图对比中选择两张图片，切换「并排对比」核对提示词、模型、种子与返回费用。没有可验证的种子或币种时显示「未返回」。可分别放大查看、下载原图。

## 本地验收

在仓库根目录使用 PowerShell 做默认构建。浏览器套件使用默认根路径预览，需在切换 Web 输出路径之前运行。浏览器、npm 依赖、Rust 目标和 NSIS 工具须已准备好。已配置本仓库便携 Windows 工具链的机器可先加载 `. .\.work\verification\native-env.ps1`。

```powershell
npm run typecheck
npm test
npm run test:scripts
npm run build
npm run test:e2e -- --retries=0
```

在独立的 PowerShell 环境中先验证子路径，再显式启用受信任的同源功能。只有实际位于默认网关的源才启用自动会话发现。

```powershell
$env:VITE_PUBLIC_BASE='/client/'
npm run build -w @astelume/web-pwa
node scripts/check-dist.mjs
$env:VITE_ASTELUME_SAME_ORIGIN='true'
npm run build -w @astelume/web-pwa
node scripts/check-dist.mjs
```

`check-dist` 分别报告 HTML 静态依赖和首次进入空白对话的附加脚本。静态入口上限 140 KiB gzip，含空白对话路由的合计预算为 196 KiB gzip、最多三个脚本。受信任域的会话模块、模型详情、非空会话渲染器和用户打开的面板按需加载。离线缓存将入口、访问过的对话和可选渲染资源分开，生成的静态清单限制了消息能请求的资源。

Windows 在默认环境下使用锁定依赖生成本地发行包。离线命令要求本机已有依赖缓存。构建产物位置由 `CARGO_TARGET_DIR` 或 Cargo 默认路径确定。

```powershell
cargo fmt --manifest-path apps/tauri-app/src-tauri/Cargo.toml -- --check
cargo test --manifest-path apps/tauri-app/src-tauri/Cargo.toml --locked --offline
cargo clippy --manifest-path apps/tauri-app/src-tauri/Cargo.toml --locked --offline --all-targets -- -D warnings
$env:CARGO_NET_OFFLINE='true'
npm run tauri -w @astelume/tauri-app -- build --bundles nsis -- --locked --offline
npm run stage:windows
npm run stage:windows -- --verify
```

`.work/release-v0.5.0/downloads/` 包含 NSIS 安装包、便携 ZIP、独立 Remote Host ZIP、下载页、`release.json` 和 `SHA256SUMS.txt`。验证命令只读核对版本、目标架构、ZIP 内文件、来源二进制、摘要与下载页。未签名，`publishedAt` 为空。本地打包不安装、不上传、不发布。

默认下载链接使用 `./`。如需让下载页直连同一版本的 GitHub Releases，生成和验证时传入相同的参数。

```powershell
$links = @(
  '--download-base', 'https://github.com/Manhin174/astelume-client/releases/download/v0.5.0/',
  '--release-url', 'https://github.com/Manhin174/astelume-client/releases/tag/v0.5.0'
)
node scripts/stage-windows.mjs @links
node scripts/stage-windows.mjs --verify @links
```

待 GitHub 上的三个包可下载且摘要一致后，站点只需托管 `index.html`、`release.json`、`SHA256SUMS.txt`。发布工作流使用 `--published-at` 记录 ISO 时间。仅通过 [Code signing policy](../CODE_SIGNING_POLICY.md) 所述验证的构建可用 `--signed`。手动运行工作流时须选择与项目版本一致的标签。
