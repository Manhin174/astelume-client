# Astelume 客户端

Astelume 的简体中文工作台共用一套 React 19 界面，提供 Web、可安装 PWA，以及 Tauri v2 桌面与 Android 宿主。首次体验无需登录或购买额度。未配置推理密钥时，对话保留「本地演示模式」标记。受信任的同源 Web 访客可以直接浏览公开实时报价。

## 开源与下载

Astelume 客户端采用 [Apache-2.0](LICENSE) 开源。请从 [GitHub Releases](https://github.com/Manhin174/astelume-client/releases) 下载 Windows 安装程序、便携版或 Remote Host。下载后核对同版本的 `SHA256SUMS.txt`，签名范围与验证步骤见 [Code signing policy · SignPath Foundation](CODE_SIGNING_POLICY.md)。仅标有「已签名」的版本提供签名保证。

## 快速开始

在仓库根目录使用 Node.js 22.12+ 和 npm 10+。开发验证使用 Node.js 24 与 npm 11。Web、类型检查、Vitest 和前端构建都可以独立于 Rust 与 Android SDK 运行。

```sh
npm install
npm run dev
```

打开 Vite 输出的本地地址。进入「对话」试用流式输出、产物预览、2–4 路模型对比、裁判汇总和多角色流水线。选择「模型广场 → 刷新报价」可单独读取公开目录和报价。选择「设置 → 诊断与维护 → 运行无计费检测」可检测网关。首次配置密钥时，请先核对目标地址。

| 目录 | 负责内容 |
| --- | --- |
| `design/tokens.json` | Optical Laboratory v3 两套主题、玻璃、圆角、密度与字体。修改后运行 `npm run tokens` |
| `packages/core-sdk` | 不依赖 DOM 的 TypeScript SDK、SSE 解析、目录和报价、成本估算、账本、配置差异与脚本 |
| `packages/platform-bridge` | 运行时探测、WebCrypto 和 IndexedDB、原生 IPC、会话导出、剪贴板与外部链接 |
| `packages/ui-kit` | 本地字体和令牌 CSS、棱镜标志、玻璃面板、按钮、分段控件、状态、代码框、焦点管理和抽屉 |
| `packages/app-shell` | 分区导航、对话、知识库、工具接入、模型、账本、网络中心、远控工作台、MCP 管理与设置 |
| `apps/web-pwa` | Vite 6、React 19、Tailwind CSS v4、Web App Manifest、离线应用外壳 |
| `apps/tauri-app` | 共用界面的 Vite 入口，以及 `src-tauri` 内的 Rust、权限、图标和 SQLite |
| `apps/tauri-app/src-tauri/src/bin/remote-host.rs` | 在用户自有主机上独立运行的配对、会话观察和受限任务服务 |
| `apps/android-companion` | Android 独立 VPN 冲突验证工程和 Kotlin 状态机测试 |
| `apps/harmony-companion`、`apps/wechat-miniprogram` | ArkUI 与微信轻伴侣工程，共用只读投影和轻量对话协议 |
| `scripts`、`e2e` | 资源生成、产物核对、临时配置测试、Playwright 与 axe 检查 |

产品约定见 [架构规划](docs/ARCHITECTURE.md) 和 [设计规范](design/DESIGN.md)。`node scripts/brand.mjs` 从 `design/assets/star-prism.svg` 更新内联标志、网页图标和 PWA PNG。原生图标使用 Tauri CLI 的 `icon` 子命令生成。

## 旗舰工作台 v6.0

[工作台 v6.0 · 客户端 0.6.0](docs/WORKBENCH-V6-0.md) 介绍多智能体研究、分支比较、免按键语音、Windows 多文件补丁审查与回滚、端到端加密同步、安装包校验和四款新主题。另见[基础工作流与 Windows 本地打包](docs/WORKBENCH-V5-0.md)。

[工作台 v4.9 · 客户端 0.4.6](docs/WORKBENCH-V4-9.md) 介绍 Live Arena、会话费用与 Token 明细、软预算提醒和 196 KiB 首屏预算。

[工作台 v4.8 · 客户端 0.4.5](docs/WORKBENCH-V4-8.md) 介绍行内斜杠指令、全库正文定位、批量管理和代码画布快捷操作。

[工作台 v4.7 · 客户端 0.4.4](docs/WORKBENCH-V4-7.md) 介绍三模型费率对比、表格导出、长会话按需渲染、桌面套餐摘要和安全检查。

[工作台 v4.6 · 客户端 0.4.3](docs/WORKBENCH-V4-6.md) 介绍桌面订阅短码、统一钱包与套餐中心、双端退出、按需加载和窄屏键盘操作。

[工作台 v4.5 · 客户端 0.4.2](docs/WORKBENCH-V4-5.md) 介绍星尘推理条、五分区设置与搜索、Web 返回中转站、同源退出登录和动效偏好。

[工作台 v4.4](docs/WORKBENCH-V4-4.md) 介绍独立推理拖动条、网关档位、按模型记忆、收藏快切、图片灯箱、广场筛选和调用日志复用。

[工作台 v4.3 · 客户端 0.4.0](docs/WORKBENCH-V4-3.md) 介绍分层报价与模型对比、同源账单、对话排队与大纲、Canvas、批量撤销、知识库、语音工坊、本地评测套件、系统自检与 Optical Laboratory v3.5。

[工作台 v4.2 · 客户端 0.3.0](docs/WORKBENCH-V4-2.md) 介绍选区改写与版本回退、受控工具、网页摘录、隔离运行、项目知识库、只读目录、全库搜索、隐私与费用提醒、多网关、批量评测、移动交互、迁移备份和 Windows 框选与划词。

[工作台 v4.1 · 客户端 0.2.0](docs/WORKBENCH-V4-1.md) 收录压缩接续、分组重试、个人记忆、本地文档、语音与引用、桌面常驻和工具专属密钥的操作与验证边界。

桌面工作台默认显示会话侧栏与居中画布。收起侧栏可保留 48 px 导航轨。新对话有四张场景卡，点击先填入提问。详细操作、路由时序、迁移与安全边界见[工作台 v4 手册](docs/WORKBENCH-V4.md)。

- **先选模型，再选分组**。按 `Ctrl+M` 或点输入岛的模型名称，按厂商、收藏和能力筛选。选中模型后点右侧分组卡完成选择，相邻的分组按钮可直接切换。每个模型记住上次选择。
- **同源账号**。登录后优先复用已绑定的工作台密钥。首次使用可点「直接启用」或「自定义参数」，创建前不会自动提交。点余额或钥匙图标可配置额度、有效期、白名单、降级策略和普通密钥。
- **并发与协作**。从输入岛切换单对话、Arena 或流水线。可采纳单路或裁判结论，也可编辑历史问题生成分支。顶部「线程」能回到正在回答的会话、已完成未读结果、工坊任务或待审批的远控任务。
- **本地创作**。粘贴或拖入图片，展开粘贴的长代码片段，输入 `/` 调用模板并填写变量。点击产物卡可分屏编辑、预览、对比、恢复和导出。点击知识库引用可定位对应的项目文档。请先核对实际发送的上下文。
- **离线使用**。在 PWA 设置里点「准备离线渲染资源」，成功后可离线首次打开公式和图表。交互预览使用受限脚本解释器，复杂脚本可能只显示静态内容。下载原始源码后请先检查再运行。

## 工作台与原生能力

桌面端通过四个侧栏分区或 `Ctrl+K` 打开模块，移动端使用底栏和「更多」。非首屏页面按需加载。已缓存页面可离线重开，未下载过的页面需先联网加载一次。

| 模块 | 桌面端 | Web 和 PWA |
| --- | --- | --- |
| [网络中心](docs/NETWORK.md) | Windows 显式选择 mihomo 或 sing-box，校验本地 EXE 后组合两跳。系统代理与受控 TUN 互斥 | 管理 Xboard 套餐，切换并导出脱敏 mihomo YAML 或 sing-box JSON |
| [异步任务](docs/ASYNC-TASKS.md) | 持续思考、图像和视频共用 SQLite 任务队列，支持恢复、取消、预览及导出 | 同一工作流，使用 IndexedDB，离线可演示 |
| [端到端加密同步](docs/E2EE-SYNC.md) | 设置页独立同步口令、离线加密文件与自建 HTTPS 端点 | 同一信封与逐条冲突处理，需安全上下文和 WebCrypto |
| [远控工作台](docs/REMOTE-HOST.md) | 直连一台自有主机，观察会话、核对 Diff、签署单次授权并按审批 ID 对账 | 准备主机配置、复制自有 RustDesk 或 Sunshine 入口 |
| [MCP 管理](docs/MCP.md) | 只读扫描固定配置，单独确认配置变更。可按会话挂载 HTTP 工具，写入和未知风险逐次审批 | 在内存中查看自选文件的脱敏摘要，验证加密备份包，下载单项无凭据配置 |

默认不启动代理、Remote Host 或 MCP 服务。桌面端的 Xboard、落地认证、远控设备和备份密钥分别使用专用系统凭据服务。快速提问窗口只获得四个快速提问命令。内核失败不自动切换。Windows TUN 仅接受 1 至 32 个经核对的公网 IPv4 /32，要求已提权和受控 Wintun 环境，不自动提权或安装驱动。macOS Network Extension、Linux CAP_NET_ADMIN 仅提供能力边界提示。

### Wave 4 使用入口

- 在工坊先试「本地演示」。实时生成需推理密钥和单次费用确认。Web/PWA 刷新后可继续查询已确认的图片和视频任务，要求回执与原网关、密钥匹配。「暂停轮询」会保留到下次打开。桌面重开和持续思考任务需手动恢复。完成后的 `persistent` 结果可手动导入原会话。
- 「设置与诊断」可交换 `astelume.sync.v1` 加密包。Prompt、本地知识库与脱敏偏好按字段同步，会话默认不勾选。同步不依赖远控，排除凭据、网络配置、工具原始输出与任务产物。正文仍需自行核对。
- [Android VPN 验证方案](docs/ANDROID-VPN-TAILSCALE.md)与[鸿蒙、微信轻伴侣](docs/MOBILE-COMPANIONS.md)提供独立工程和契约测试。三个工程均待对应 IDE 编译与真机验证，没有交付移动安装包。

## 验证和交付

```sh
npm run typecheck
npm test
npm run build
npm run preview
```

`typecheck` 会核对生成的令牌与移动协议资源，严格检查根目录工具和六个工作区。`build` 生成共享包和两个 Vite 前端，自动核对 `apps/web-pwa/dist/index.html`、`manifest.webmanifest`、`sw.js`、图标、资源清单和 `apps/tauri-app/dist/index.html`。Rust 可执行文件单独构建。CI 可用 `npm ci` 从 `package-lock.json` 重现安装。

浏览器检查需要 Chromium，使用刚生成的生产包，自动启停 `127.0.0.1:4178`。脚本检查另需 Python 3.11+，只在仓库的 `.work/` 临时目录里操作夹具。

```sh
npx playwright install chromium
npm run test:e2e
npm run test:scripts
```

前端测试覆盖协议分片、价格缺失与零值、有效期、密钥保护、网关隔离、平台切换、配置预览、工作台、模型、账本和偏好。浏览器测试涵盖 320、390、768、1024、1440 像素视口、离线重载和两套主题的自动化可访问性检查。自动检查无法代替读屏器、真机和人工视觉验收。

原生检查在已安装的桌面 Rust 工具链上执行。已配好仓库便携环境的 Windows 工作区可先在根目录运行 `. .\.work\verification\native-env.ps1`，该文件不随源码分发。

```powershell
cargo test --locked --manifest-path apps/tauri-app/src-tauri/Cargo.toml
cargo clippy --locked --manifest-path apps/tauri-app/src-tauri/Cargo.toml --all-targets -- -D warnings
cargo fmt --manifest-path apps/tauri-app/src-tauri/Cargo.toml --check
npm run tauri -w @astelume/tauri-app -- build --no-bundle --ci
cargo build --release --locked --manifest-path apps/tauri-app/src-tauri/Cargo.toml --bin remote-host
```

原生测试在临时目录编译仓库内的离线夹具，使用模拟注册表、网卡、路由、密钥和真实回环 TCP/WebSocket。浏览器桌面场景使用模拟 IPC，工坊和同步使用拦截的测试请求。验证不会启动真实代理、修改系统代理、连接付费 Agent 或读写用户的工具配置。未签名程序仅供本地验收，发布前仍需签名和真机联调。

## 连接、计费与本地数据

- **推理**使用 `https://astelume.cc.cd`。设置中可填写带或不带尾部 `/v1` 的 HTTPS 地址，HTTP 仅允许本机回环。用户发送时每个通道或流水线步骤各调用一次。裁判汇总、重答、续写与重跑会产生新的推理请求。停止读取不能撤销服务器已处理的工作。模型需支持所选协议和思考参数。
- **本地演示**使用明确标记 `source: "demo"` 的样本。演示对话由本地模板生成。密钥保存后可以切回演示。演示会话和各个实时网关的历史分开读取。单独授权的账号仍可显示真实账本，请留意页面来源标记。
- **手动账号管理**在「设置 → 网关与账号 → 账号管理授权」填写用户 ID 和账号访问令牌。推理 Key 与账号令牌用途独立。新建密钥在弹窗中默认隐藏，可按需显示或复制。服务器仅返回创建成功时，客户端会刷新列表，只有可以唯一确认新记录时才尝试取回完整密钥。剪贴板可能被系统或其他应用保留。
- **报价**从公开模型目录和状态接口并发读取。估算按所选分组、上下文阶梯和缓存用量计算。未返回的价格保持未知，明确的 `0` 保持为零。任务示例没有单独定价规则时只显示按次参考价。最终以服务端实际扣费为准。服务状态超过 15 分钟显示过期，缺时间戳时显示未知。
- **存储**仅对用户在设置中手动保存的网关与凭据使用以下受保护记录。同源登录取得的访问令牌与推理密钥只放在内存中。桌面使用 Windows Credential Manager、macOS Keychain 或 Linux Secret Service。Android 通过 Keystore 保护存储。浏览器用 IndexedDB 保存不可导出的 AES-GCM 密钥和带随机 IV 的密文，同源脚本仍有访问能力。缺少必要 API 时密钥仅存在内存。外观保存在 `astelume.appearance.v2`。
- **历史和导出**使用本地 SQLite 或 IndexedDB。数据库版本 3 在保留原会话格式的基础上新增 `async_jobs`，浏览器无法使用 IndexedDB 时可回退至 localStorage。JSON 和 Markdown 普通导出包含正文、推理过程与回答版本，JSON 还包含本地附件。常见密钥及认证 URL 会做脱敏。对话数据库和导出文件不是加密保险库，请勿在提示词中粘贴凭据。

| 用途 | 网关路径 |
| --- | --- |
| 非计费检测 | `GET /api/status`，提供推理密钥时加测 `GET /v1/models` |
| 模型、报价、健康 | `GET /api/pricing`、`GET /api/status`、`GET /astelume/service-status.json`。第三方兼容网关可回退到旧目录或 `/v1/models` |
| 流式推理 | `POST /v1/chat/completions`、`POST /v1/responses`、`POST /v1/messages`、`POST /v1beta/models/{model}:streamGenerateContent?alt=sse` |
| 同源会话 | 仅同源 `POST /api/user/auth/refresh` 和 `POST /api/user/auth/logout` 允许携带 Cookie。用内存授权读取 `/api/user/self`、`/api/user/self/groups`、`/api/user/models` 和 `/api/token/auto-groups` |
| 同源用量与充值 | `GET /api/data/self`、`GET /api/log/self`、`POST /api/user/topup`。兑换码只按用户提交核销一次 |
| 手动账号与日志 | `/api/user/self`、`/api/log/self`，使用独立的 Bearer 令牌和 `New-Api-User` |
| 语音合成与转写 | `POST /v1/audio/speech`、`POST /v1/audio/transcriptions`。按次确认后提交 |
| 密钥 | `/api/token/`、`/api/token/{id}/key`、`/api/token/{id}`。列表、创建和更新保留结尾斜杠，避免重定向 |

### Web 与 PWA 部署

将 `apps/web-pwa/dist/` 的内容发布到专用 HTTPS 站点根路径。开发服务器只将默认网关的 `/api/`、`/v1/`、`/astelume/` 转发到固定上游。生产默认直连，需要网关允许客户端来源的跨域请求及预检。若站点部署了相同路径的反向代理，可在构建前设置 `VITE_ASTELUME_SAME_ORIGIN=true`。自定义网关始终直连。

代理需保留请求方法、认证头、`X-Astelume-Group`、`anthropic-version` 与 SSE 流，关闭响应缓冲和认证响应缓存。不要把用户凭据放入 `VITE_*`、查询串或日志。Service Worker 仅在生产构建注册，按构建内容缓存静态资源，跳过 API、跨域、带查询串、带认证头及非 GET 的请求。首次成功在线加载后，可离线重开演示工作台。

`/client/` 使用 `VITE_PUBLIC_BASE=/client/` 与 `VITE_ASTELUME_SAME_ORIGIN=true` 构建，账号自动同步和访客自动加载报价还要求页面实际处于受信任的官方源。`scripts/check-dist.mjs` 检查资源路径、首屏 JS、离线渲染清单与桌面预览脚本摘要。先构建默认 `/` 版本供浏览器套件验证，再构建子路径版本。命令和预算见[本地验收](docs/WORKBENCH-V5-0.md#本地验收)。

## 工具接入和恢复

桌面先扫描白名单路径，展示脱敏字段差异。用户确认后，Rust 再核对配置版本，先将原始字节保存到本地应用数据目录的 `backups/`，用 AES-256-GCM 封装、回读并校验 SHA-256，再用同目录临时文件原子替换。检测到冲突字段、符号链接、重解析点、失效预览或备份失败时停止。恢复前也备份当前文件，恢复到首次创建前的状态会移除新文件。请保留系统密钥链中的备份密钥。

| 工具 | 相对于用户目录的文件 | 启用方式 |
| --- | --- | --- |
| Claude Code | `.claude/settings.json` | 桌面使用 `apiKeyHelper`，网页脚本使用 Node.js 读取环境变量 |
| Codex CLI | `.codex/config.toml` | 桌面使用支持 `model_providers.*.auth.command` 的版本，网页脚本使用 `env_key` |
| OpenCode CLI | `.config/opencode/opencode.json` | 当前 `providers` 格式使用命令身份和模型发现。已有旧版 `provider` 配置保留其结构和环境变量方式 |
| Cursor | `.cursor/astelume-provider.json` | 生成兼容 OpenAI 的服务商参数。在客户端选择相应服务商并填写地址和密钥 |
| Cline | `.cline/data/settings/models.json` | 在 Cursor / Cline 行中切换至 Cline，添加 v1 模型注册表的服务商元数据。重启后在 Cline 内选择模型、添加密钥。仅支持默认数据路径 |
| Cherry Studio | `.config/cherry-studio/astelume-provider.json` | 生成服务商参数。在客户端内添加服务商、填写地址和密钥 |

桌面命令提供器只为已授权的工具、网关及密钥引用提供推理凭据。实际工具配置发生变化、网关更换或备份回滚后会重新核对。移动 Astelume 可执行文件后请重新预览和应用。图形客户端的内部账户库由各自应用管理。生成交接文件不代表第三方应用已完成启用。连通性测试只证明网关握手结果。

Web、PWA 和 Android 可复制 PowerShell 或 Bash 脚本到目标电脑，需 Python 3.11+（`python` 或 `python3`）。先阅读脚本，再在当前用户终端运行。命令不内嵌所选凭据。CLI 使用环境变量时需在启动它的同一会话中安全提供 `ASTELUME_API_KEY`。脚本处理标准 JSON 与受支持的 TOML，复杂 JSONC 请使用桌面端。它在文件旁生成带时间戳的 `.bak` 或 `.absent` 和 `.sha256`。`.bak` 是原文件副本，请按原文件的敏感级别保管，恢复时先核对摘要并备份当前版本。浏览器无法列出电脑上的历史备份。

## Tauri v2 桌面

先完成根目录 `npm install`。Tauri CLI 来自工作区依赖，Rust 依赖由 `apps/tauri-app/src-tauri/Cargo.lock` 固定。各平台在对应操作系统构建。发布签名、证书和应用商店凭据均需由发布方单独提供。

### Windows 10 / 11

安装 Visual Studio 2022 Build Tools 的「使用 C++ 的桌面开发」工作负载、MSVC、Windows SDK 和 WebView2 Evergreen Runtime。使用 Rustup 安装稳定版 MSVC 工具链，在新的 PowerShell 终端运行。以下以 x64 为例。

```powershell
rustup default stable-x86_64-pc-windows-msvc
rustup component add rustfmt clippy
npm run dev:tauri
npm run tauri -w @astelume/tauri-app -- build --bundles nsis
```

生成 MSI 可将 `nsis` 换为 `msi`，并按系统要求开启 Windows 的 VBSCRIPT 可选功能。

### macOS

安装 Xcode Command Line Tools、Rustup 与稳定版 Rust。单架构直接使用默认目标。通用包安装两种目标。

```sh
xcode-select --install
rustup default stable
rustup target add aarch64-apple-darwin x86_64-apple-darwin
npm run dev:tauri
npm run tauri -w @astelume/tauri-app -- build --target universal-apple-darwin --bundles app,dmg
```

### Linux

以 Ubuntu 24.04 / Debian 系为例，安装 WebKitGTK 4.1、编译工具、托盘和 D-Bus 开发库。密钥存储依赖已解锁的 Secret Service 会话，例如 GNOME Keyring。先安装 Rustup。

```sh
sudo apt update
sudo apt install -y libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev libdbus-1-dev pkg-config gnome-keyring
rustup default stable
npm run dev:tauri
npm run tauri -w @astelume/tauri-app -- build --bundles deb,appimage
```

桌面默认先尝试 `Alt+Space`（macOS 为 `Option+Space`），冲突时尝试 `Ctrl+Shift+Space`。托盘提供打开主窗口、快速提问、切换系统代理（Windows）和安全退出。托盘可用时关闭主窗口默认隐藏到托盘，可在「设置 → 诊断与维护 → 桌面客户端」更改。快捷键注册成功后才显示具体组合。

### 原生代码检查

从仓库根目录运行。需要先生成 Tauri 前端产物，或使用 Tauri CLI 自动构建。`--no-bundle` 只生成程序，不产生安装包。

```sh
npm run build -w @astelume/tauri-app
cargo fmt --manifest-path apps/tauri-app/src-tauri/Cargo.toml --check
cargo check --manifest-path apps/tauri-app/src-tauri/Cargo.toml --locked
cargo test --manifest-path apps/tauri-app/src-tauri/Cargo.toml --locked
cargo clippy --manifest-path apps/tauri-app/src-tauri/Cargo.toml --locked --all-targets -- -D warnings
npm run tauri -w @astelume/tauri-app -- build --no-bundle
```

Rust 单元测试使用临时目录和独立 SQLite 数据库。`apps/tauri-app/tests/contract.test.ts` 双向比对桥接层、Rust 注册表、build.rs 和分窗权限。当前主窗口 62 条应用命令，快速提问 4 条。测试不会向真实工具配置写入内容。

## Android 10+（API 29 起）

安装 Android Studio 及随附的 JDK，在 SDK Manager 中安装 SDK Platform、Platform-Tools、Build-Tools、Command-line Tools 和 NDK (Side by side)。选用与生成的 Gradle 项目兼容的 SDK、NDK 和 JDK，准备开启 USB 调试的设备或模拟器。工作区忽略 `src-tauri/gen/`，首次构建需要执行 `android init`。

Windows PowerShell 使用当前会话的环境变量。以下选择默认安装位置中版本号最高的 NDK。

```powershell
$env:JAVA_HOME = "$env:ProgramFiles\Android\Android Studio\jbr"
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:NDK_HOME = (Get-ChildItem -Directory "$env:ANDROID_HOME\ndk" | Sort-Object { [version]$_.Name } | Select-Object -Last 1).FullName
$env:Path = "$env:JAVA_HOME\bin;$env:ANDROID_HOME\platform-tools;$env:Path"
```

macOS 与 Linux 可按实际安装位置设置。若并存多个 NDK，直接把 `NDK_HOME` 指向所用版本目录。

```sh
if [ "$(uname -s)" = Darwin ]; then
  export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
  export ANDROID_HOME="$HOME/Library/Android/sdk"
else
  export JAVA_HOME="/opt/android-studio/jbr"
  export ANDROID_HOME="$HOME/Android/Sdk"
fi
export NDK_HOME="$ANDROID_HOME/ndk/$(ls -1 "$ANDROID_HOME/ndk" | sort -n | tail -1)"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$PATH"
```

以下命令在各平台通用。开发服务使用 1420 端口，真机热更新使用 1421 端口。`android dev` 完成调试后先停止，再运行构建命令。

```sh
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
npm run tauri -w @astelume/tauri-app -- android init
adb devices
npm run tauri -w @astelume/tauri-app -- android dev
npm run tauri -w @astelume/tauri-app -- android build --debug --apk --target aarch64
npm run tauri -w @astelume/tauri-app -- android build --apk --aab
```

Android 入口使用 `tauri::mobile_entry_point`，共享 SQLite、网络和 Keystore，桌面全局快捷键和托盘仅在桌面编译。分发前需配置独立的 Android 发布签名并完成真机验收。仓库未包含 SDK、签名材料、用户令牌、PKCE 服务端或自动更新发布配置。
