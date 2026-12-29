# Astelume 官方多端客户端 · 产品与技术架构总规划

> **品牌定位**：Astelume — *一束微光，连接多元智能*（Optical Laboratory v3 视觉语言）  
> **规划范围**：桌面端（Windows / macOS / Linux）、移动端（Android）、浏览器端（Web / PWA），及后续轻量化伴侣端（HarmonyOS NEXT / 微信小程序）  
> **核心理念**：基于 Astelume 现有统一入口 `https://astelume.cc.cd/v1`、实时模型/报价体系与 React 19 前端资产，打造**轻量、零配置门槛、系统级一键接入**的官方全端 AI 工作台与控制中心。

---

## 当前实现与规划的关系

本页保留最初的产品目标、Phase 路线图和设计来源，不能用作各平台已通过发布验收的依据。当前实现以[工作台 v4.2](WORKBENCH-V4-2.md)、[工作台 v4.1](WORKBENCH-V4-1.md)、[旗舰工作台 v4](WORKBENCH-V4.md)、[Suite 分波计划](SUITE-UPGRADE-PLAN.md)和下方各模块的实现边界为准。Windows 提供双内核受控运行路径，Web/PWA 负责脱敏模板预览。桌面主窗口与 Web/PWA 共享任务队列和加密同步。Android VPN、鸿蒙和小程序交付待对应工具链验证的工程脚手架。Quick Ask 使用独立权限清单。

## 1. 产品定位与核心差异化价值

为什么用户要安装 **Astelume 官方客户端**，而不仅仅是打开网页控制台？

1. **系统级「一键接入」杀手锏（桌面端核心壁垒）**
   - 直接在本地探测已安装的 AI 开发与对话工具（**Claude Code、Codex CLI、Cursor、OpenCode、Cline、Roo Code、Cherry Studio、Continue** 等）。
   - 一键生成或选择专属范围 API Key，安全备份原配置后自动写入对应工具的配置文件/环境变量，并内置**一键连通性握手测试**与**一键回滚原配置**。
2. **低延迟原生多模型工作台（对话 + 对比 + 随时呼出）**
   - 依托 Astelume 刚刚上线的 Cloudflare 边缘择优 + 港美 TLS 1.3/HTTP2 持久连接池，客户端支持多模型同屏对话/切换、Thinking 推理过程折叠、代码高亮与 KaTeX 数学公式流式渲染、附件/图片多模态输入。
   - 桌面端支持**全局快捷键呼出 Quick Ask 迷你浮窗**（例如 `Alt+Space` / `Option+Space`）与**系统托盘常驻**（实时显示余额、最近调用状态与节点延迟）。
3. **透明的资产与模型罗盘**
   - 聚合 Astelume 现成公开与鉴权数据：实时模型目录、分组报价对比、协议支持标签（OpenAI Responses / Chat / Anthropic Messages / Gemini）、余额与近 7 天消耗趋势、API Key 生命周期与限额管理。
4. **本地加密资产主权**
   - 对话历史、Prompt 模板、工作区预设存储在本地 SQLite（可导出 JSON/Markdown 备份），API Key 存入操作系统安全密钥链（Windows Credential Manager / macOS Keychain / Linux Secret Service / Android Keystore），绝不明文落盘。

---

## 2. 终端覆盖分级与技术栈选型

### 2.1 平台分级策略

| 分级 | 目标端 | 形态与定位 | 首批优先级 |
| :--- | :--- | :--- | :---: |
| **Tier 1A（主力生产力）** | Windows 10/11、macOS (Apple Silicon + Intel)、Linux (AppImage/deb) | 完整工作台 + 一键接入中心 + 全局浮窗 + 系统托盘 + 本地 SQLite | **P0–P1** |
| **Tier 1B（零安装入口）** | Web / PWA（`app.astelume.cc.cd` 或独立路由） | 同源 UI、零安装即用，支持离线缓存与移动端主屏安装（一键接入降级为脚本/命令复制） | **P1** |
| **Tier 1C（移动随行端）** | Android 10+（APK / 可选 Google Play） | 移动优先手势布局：流式对话 + 语音/拍照提问 + 余额/密钥查看 + 服务状态告警 | **P2** |
| **Tier 2（生态轻伴侣）** | HarmonyOS NEXT（ArkTS/ArkUI）、微信小程序 | 独立轻量化伴侣壳，聚焦余额与用量、模型查询、轻对话和远控审批只读视图 | **P3** |

### 2.2 推荐技术栈：Tauri v2 + React 19 / TypeScript + Rust（核心五端同构）

```mermaid
flowchart TB
  subgraph UI["共享 UI 与业务层 (packages/app-shell + packages/core-sdk)"]
    React["React 19 + TypeScript + Tailwind CSS v4"]
    Router["TanStack Router + TanStack Query + Zustand"]
    Render["Markdown / Shiki 代码高亮 / KaTeX 公式 / 流式 SSE"]
    Tokens["Optical Laboratory v3 Design Tokens"]
  end

  subgraph Bridge["统一跨端适配层 (PlatformAdapter Interface)"]
    P1["SecureStore 密钥存储"]
    P2["LocalDB 对话与缓存库"]
    P3["NetClient 流式请求/测速"]
    P4["ToolIntegrator 本地工具一键接入"]
    P5["NativeShell 托盘/快捷键/深链"]
  end

  subgraph Runtimes["Tier 1 五端同源运行壳"]
    Desktop["Tauri v2 Desktop (Win / macOS / Linux)<br/>Rust Keyring + SQLite + FS + Tray"]
    Android["Tauri v2 Mobile (Android)<br/>Rust + Kotlin Keystore + Biometric"]
    WebPWA["Web / PWA (Rsbuild/Vite)<br/>WebCrypto + IndexedDB + Clipboard"]
  end

  subgraph Tier2["Tier 2 独立轻量化伴侣端 (共享 OpenAPI + Tokens)"]
    HM["HarmonyOS NEXT (ArkTS / ArkUI)"]
    WX["微信小程序 (WXML / JS)"]
  end

  UI --> Bridge
  Bridge --> Desktop
  Bridge --> Android
  Bridge --> WebPWA
  Tokens -. "design-tokens.json" .-> Tier2
```

### 2.3 为什么这套架构是最优解？

| 维度 | **Tauri v2 + React 19（推荐）** | Electron + React Native | Flutter 全端 |
| :--- | :--- | :--- | :--- |
| **复用 Astelume 现有资产** | **极高（~85%）**：可直接复用现有控制台的 React 19、Tailwind v4、TanStack、Shiki、KaTeX、流式 Markdown 与 API 类型 | 中等（桌面与移动需写两套 UI） | 低（需 Dart 从零重写所有流式渲染与业务模块） |
| **安装包与内存占用** | **极轻量**：安装包 ~10–18 MB，空载内存 ~45–70 MB，适合全天托盘常驻 | 重（安装包 120–200 MB，空载 250 MB+） | 中（桌面生态与原生文件/托盘/快捷键插件成熟度弱于 Rust） |
| **系统级「一键接入」能力** | **极强**：Rust 原生读写 JSON/TOML/YAML、检测 PATH 与 CLI 版本、安全备份与回滚、系统密钥链 | 强（Node.js），但移动端需另起炉灶 | 需写多端 C++/Swift/Kotlin FFI 胶水 |
| **五端覆盖成本** | **1 套前端 + 1 套 Rust 核心 = Win / macOS / Linux / Android / Web·PWA** | 至少维护 2 套完全不同的前端工程 | Web 端 CanvasKit 体积大、中文输入法与选中复制体验不及 DOM |
| **鸿蒙 / 小程序兼容性** | 明确解耦为 Tier 2 独立轻壳，共享 OpenAPI 与 Design Tokens，不拖慢主线 | 同左 | 微信小程序不支持 Flutter |

> [!TIP]
> **Android 端体验保障**：Tauri v2 Android 使用系统现代 WebView（Android System WebView / Chrome 内核），通过**响应式移动端布局 + 底部手势导航 + 44px 触控热区 + 原生 Safe Area 注入 + Rust 侧 HTTP/SSE 与 SQLite 卸载主线程压力**，确保流畅度接近原生且与桌面端 100% 共享业务代码。

---

## 3. Monorepo 工程目录规划

仓库由 npm workspaces 管理。下列为当前主要模块。

```text
astelume-client/
├── design/
│   ├── DESIGN.md                     # Stitch 单一真相源（Optical Laboratory v3）
│   └── tokens.json                   # 跨端共享设计 Token（同步给 CSS / ArkTS / 小程序）
├── packages/
│   ├── core-sdk/                     # 纯 TS：Astelume API 客户端、SSE/Responses 流解析、计价与模型过滤
│   ├── ui-kit/                       # Optical Laboratory v3 共享组件与生成样式
│   ├── platform-bridge/              # PlatformAdapter 接口定义 + Tauri/Web 双实现
│   └── app-shell/                    # 完整五端业务页面（对话、模型广场、密钥余额、一键接入、设置）
├── apps/
│   ├── tauri-app/                    # Tauri v2 壳（Win / macOS / Linux / Android）
│   │   ├── src-tauri/
│   │   │   ├── src/
│   │   │   │   ├── network/         # 双内核、受控路由、系统代理、TUN 与租约恢复
│   │   │   │   ├── keyring.rs        # 系统密钥链加密读写
│   │   │   │   ├── db.rs            # SQLite v3 会话、消息与 db/jobs.rs 异步队列
│   │   │   │   ├── integrators.rs   # 本地接入配置与回滚
│   │   │   │   ├── quick_ask.rs     # 桌面全局快捷键浮窗
│   │   │   │   └── probe.rs         # 连通性与延迟探针
│   │   │   └── capabilities/         # 主窗口和 Quick Ask 分权
│   ├── web-pwa/                      # Web / PWA 入口（Manifest + Service Worker + 离线骨架）
│   ├── android-companion/            # 原生 VpnService 冲突验证工程
│   ├── harmony-companion/            # HarmonyOS NEXT ArkTS 轻伴侣
│   └── wechat-miniprogram/           # 微信小程序轻伴侣
└── e2e/                              # Playwright，单元测试随各模块维护
```

---

## 4. 与现有 Astelume 后端的零侵入对接契约

客户端严格遵循「**只消费现有公开与鉴权接口，不破坏现有 New API 架构与计费逻辑**」原则：

| 业务能力 | 现有 Astelume 接口 / 机制 | 客户端适配设计 |
| :--- | :--- | :--- |
| **同源账号** | `POST /api/user/auth/refresh`、`POST /api/user/auth/logout`，`GET /api/user/self`、`/api/user/self/groups` 与 `/api/user/models` | 受信任网页使用既有浏览器登录态。仅刷新和退出请求携带 Cookie，其余认证调用从内存读 Bearer。手动网关配置独立。 |
| **工作台专属密钥** | `/api/token/`、`/api/token/auto-groups`、`/api/token/{id}/key` | 登录后读取并识别绑定，创建必须显式确认。按模型筛选分组，必要时写回专属密钥并复核。普通密钥只能沿用绑定组。 |
| **统一推理调用** | `https://astelume.cc.cd/v1/chat/completions`、`/v1/responses`、`/v1/messages` | 客户端内建多协议适配层，支持流式 SSE、推理 `reasoning_content` 展示、Token 用量与本次预估花费显示。 |
| **模型目录与报价** | `/astelume/live-model-directory`、`/astelume/live-group-quotes` | 本地缓存 + 后台 SWR 刷新；严格遵循 Astelume 数据规则——未知价格展示「待确认」，`VERIFIED` 仅凭实测证据显示，不虚构折扣或指标。 |
| **服务健康状态** | `/astelume/service-status.json` | 顶栏/托盘轻状态点展示，超 15 分钟未更新显式标注过期；无数据时显示 `UNKNOWN`。 |
| **密钥与账本** | `/api/user/self`、`/api/token`、`/api/log/self`、`/api/astelume/dsh/usage` | 查看余额、按天/模型维度的真实消耗统计、创建/禁用/复制/删除 API Key（创建 Key 仅弹窗展示一次，支持直接写入 Keyring 或一键接入）。 |

---

## 5. 核心功能模块

### 模块 A：AI 工作台（Chat Workbench）
- **空间与状态**。`AppShell` 持续挂载工作台。`Workbench` 由会话区、居中编辑画布和按需显示的右侧面板组成。桌面可收起到图标轨，窄屏面板使用带焦点管理的抽屉。`ModelStudio` 和分组快捷菜单共用目录、账号授权与价格投影。
- **多会话执行**。`useHistory` 用会话 ID 分开保存控制器、当前版本、未读与写入冲突。`useConversations` 构造计划，`runTurn` 消费各自的流。Arena 同步发起 2–4 个通道，裁判仅接收已完成的候选。流水线串行接力，支持中断和从指定步骤重跑。`useTaskMonitor` 只跟踪用户主动恢复的工坊任务，远控总览只观察已连接主机。
- **协议与路由**。`core-sdk` 负责三协议图片块、文本上下文、分组价格、裁判投影与版本切换。`GatewaySessionManager.dispatcher` 在同源锁中读取专属密钥，按需要 PUT 并回读，收到推理响应头即释放锁，各路响应体继续并行。跨设备修改与网关内部实际选路须由服务端保证。
- **内容与安全**。Prism 分词交由 React 文本节点呈现。KaTeX 与 Mermaid 按需加载。产物在不透明源 iframe 中运行，脚本型页面只允许固定启动器执行，用户程序进入解释器。SVG 和图表经双重清洗后在无脚本沙箱显示。具体策略、限制和缓存清单见[工作台 v4](WORKBENCH-V4.md)。
- **本地持久化**。SQLite 与 IndexedDB 继续使用数据库 v3、会话元数据 v2。可选字段支持项目、分支、收藏、额外通道、节点快照、回答版本和附件。旧数据保留原有迁移路径。Quick Ask 的四条权限和单次提问边界保持独立。

### 模块 B：模型广场与实时报价（Model Plaza & Quotes）
- 筛选维度：供应商家族、能力标签（推理 / 视觉 / 工具调用 / 长上下文 / 生图）、分组名称、协议标签（`OpenAI` / `Anthropic` / `Gemini`）、验收状态（`已验收` / `未测试` / `异常`）。
- 卡片与表格双视图切换；点击任意模型可查看详细信息，并直接点击「**立即在工作台试用**」或「**一键配置到编程工具**」。

### 模块 C：一键接入中心（One-Click Connect Hub — 核心杀手锏）
- **自动扫描本机工具**：检测 Claude Code (`~/.claude/settings.json`)、Codex CLI (`~/.codex/config.toml`)、OpenCode、Cursor / Cline / Cherry Studio、环境变量等是否已安装与当前配置状态。
- **安全写入闭环**：
  1. 选择要绑定的 API Key（或一键新建专属命名 Key，如 `claude-code-win`）与推荐模型分组；
  2. 预览精确的 **配置 Diff**（只修改 Base URL 与 Key 字段，脱敏展示）；
  3. 自动备份原配置文件至本地时间戳快照目录；
  4. 原子写入配置 + 执行无计费连通性检查（`/v1/models` 鉴权握手）；
  5. 任何时候支持「**一键恢复备份**」。
- **Web / Android 降级体验**：自动生成可直接复制的配置片段、PowerShell / Bash 一行脚本或客户端深度链接导入。

### 模块 D：密钥、余额与消耗账本（Wallet & Keys）
- 顶部紧凑资产概览（可用余额、近 7 日消耗、活跃密钥数、当前账号等级/分组；数据全部来自真实 API，无数据时显示占位而非假数据）。
- 密钥管理列表：支持按名称/状态筛选、新建（设置名称、额度上限、过期时间、允许模型分组）、快捷复制、启停与吊销。
- 消耗明细与图表：按模型/时间维度的真实 Token 与费用汇总，支持快速跳转官网完成充值（不在客户端内嵌支付页，规避应用商店政策与支付风控）。

### 模块 E：账号、主题与连接设置（Settings & Diagnostics）
- 主题模式：跟随系统 / **日光瓷白（Light）** / **烟熏陶黑（Dark）**，以及减弱动效（`prefers-reduced-motion`）与减少透明效果开关。
- 连接与代理设置：默认直连统一入口 `https://astelume.cc.cd/v1`，支持自定义系统代理 / HTTP 代理与一键端到端延迟诊断（不消耗计费额度）。
- 数据主权：本地历史导出（JSON / Markdown 为明文，应妥善保管）、独立 E2EE 同步包、清理本地缓存。

---

### 模块 F · Windows 网络中心

`NetworkPurpose` 从 SDK 传到平台桥。订阅、诊断直连探针、主机握手、更新和 `workspace-sync` 不继承托管链。托管出站仅在当前进程持有回环端口时生效。`network/core.rs` 内两个 `ProxyCoreAdapter` 独立校验和存储，选择内核必须显式停机。`CoreSupervisor` 管理进程，mihomo 经认证控制口重载，sing-box 经回环转发器切换同一内核已验收的新进程。失败保留或恢复同一内核的旧配置，绝不自动更换内核。

`SystemProxyManager` 与 `tun.rs` 互斥，`RecoveryManager` 分别认证系统代理和 TUN 的写前记录。Windows TUN 只向指定的公网 IPv4 添加临时主机路由，同机其他应用也受影响。入口检查进程权限、驱动、现有 VPN、DNS 和路由，关闭及异常时只回收可证明归属本次租约的状态。macOS Network Extension 与 Linux CAP_NET_ADMIN 仅报告结构化前提。见[网络中心操作与异常恢复](NETWORK.md)。

### 模块 G · BYO 远控

独立 `remote-host` 进程负责工作区授权、结构化会话、一次性审批和任务执行。GUI 只包含设备端的安全通道、签名和主窗口 IPC。主机先持久化消费记录再执行，客户端丢失回执后按原审批 ID 对账。见[远控主机配置与审批流程](REMOTE-HOST.md)。

### 模块 H · MCP 管理

原生扫描与探测使用不同命令。前端仅持有服务元数据、配置版本和快照 ID。写入前核对版本并保存认证快照，恢复只替换目标 MCP 配置段。便携包只封装脱敏清单，脚本、参数和凭据无法从便携包导入。见[MCP 使用边界](MCP.md)。

### 模块 I · 持久化异步任务

`core-sdk/src/async-tasks.ts` 定义状态与协议，`platform-bridge` 统一任务调度和持久化。SQLite 和 IndexedDB 在升级事务中追加 `async_jobs`，数据库版本 3 保留 v2 会话记录。工作台的 Responses 持续思考与工坊图像、视频共享队列。只有显式确认才提交实时请求。重启展示本地任务。显式恢复后可跨模块查询，隐藏窗口暂停。只查询原远端 ID，禁止自动重发。演示任务不消费网关额度。见[异步任务与网关协议](ASYNC-TASKS.md)。

### 模块 J · 独立端到端加密同步

客户端按允许字段构造快照，并在本地加密。离线文件和自托管 HTTPS 共用 `astelume.sync.v1` 信封，云端只处理密文、公开元数据和并发版本。口令与传输授权分离，Bearer 只在当前会话内存。合并使用稳定记录 ID、版本、内容摘要和删除标记，同 ID 不同内容逐条确认。同步不依赖远控配对。会话按 v1 白名单传输当前版本的可移植内容，项目绑定、历史版本、附件、协作设置、凭据与异步任务留在本机。见[加密同步协议与冲突处理](E2EE-SYNC.md)。

### 模块 K · 移动伴侣

[Android 验证工程](ANDROID-VPN-TAILSCALE.md)以系统 VPN 和用户授权为状态机输入，有活动 VPN 时保留现有通道。Kotlin 和 TS 共用决策向量。独立的[鸿蒙与微信工程](MOBILE-COMPANIONS.md)从共享协议与设计令牌生成平台资产，只为轻量查询、显式对话与只读审批提供接口，默认无账号、无联网。三者均未交付真机安装包。

## 6. 安全与工程红线

1. **凭据零明文落盘**：Access Token 与 API Key 仅存操作系统密钥链（Keyring/Keystore），SQLite 与日志严禁记录完整 Key 或认证查询串。
2. **配置文件写前必备份**：一键接入修改任何第三方工具配置前，强制落盘 SHA-256 校验的备份副本，采用临时文件 + 原子替换写入，严禁破坏用户原有 MCP 或插件配置。
3. **验证与合规边界**：绝不内置任何绕过 Cloudflare Turnstile 的逻辑；登录/注册一律走官方系统浏览器回调或官方 API 鉴权；所有自动更新包必须经过 Ed25519 签名验证。
4. **隐私与数据诚实**：本地会话默认不参与同步。用户选择同步历史后，仅通过离线加密包或已确认的 HTTPS 端点传输加密快照。界面不得伪造耗时、可用性或价格。
5. **窗口与命令隔离**：主窗口允许 62 条应用命令，Quick Ask 保留原 4 条受限命令。新增命令须同步构建清单、窗口权限和处理器注册。通用 `astelume_secret_get` 仅接受指定演示条目。主配置和额外网关各用专用命令读取。Windows 框选和划词仅能由已注册的全局快捷键触发，前端没有捕获命令。
6. **工作台执行边界**。受控 MCP 的服务端点、配置修订、会话授权和一次性票据由 Rust 核对。网页读取逐跳验证 DNS 并固定解析结果。用户选择的本机目录只授予相对路径读取能力。脚本、Python 和预览使用隔离运行环境。项目索引与向量独立保存在本机，端到端同步仍使用白名单投影。详见[工作台 v4.2](WORKBENCH-V4-2.md)。

---

## 7. 初始产品路线图（与 Suite 波次分别验收）

| 阶段 | 目标与交付物 | 预计周期 | 验收标准 |
| :--- | :--- | :---: | :--- |
| **Phase 0：视觉定稿与工程骨架** | 用 Stitch 完成首批 6 张多端高保真设计稿并定稿；搭建 Monorepo、`packages/core-sdk`、`DESIGN.md` 与 `tokens.json` | 3–5 天 | Stitch 视觉签收；`core-sdk` 单元测试全绿；可跑通 `/api/status` 与目录拉取 |
| **Phase 1：桌面端 + Web/PWA MVP** | Windows / macOS / Linux + Web·PWA 跑通：PKCE/Key 登录、流式多模型对话、模型广场与实时报价、余额与密钥管理 | 2 周 | 4 端可打包运行；内存 < 80 MB；对话/密钥/模型主流程端到端验证通过 |
| **Phase 2：一键接入中心与桌面增强** | 实现 Claude Code / Codex / Cursor / Cherry Studio 自动探测、Diff 预览、原子写入与回滚 + 全局 Quick Ask 浮窗 + 系统托盘 + 签名自动更新 | 1–2 周 | 本地实测至少 3 款工具一键写入、握手通过与一键回滚 100% 成功 |
| **Phase 3：Android 移动正式版** | Tauri v2 Android 适配（手势底栏、Safe Area、Android Keystore 密钥存储、语音/拍照提问、服务状态通知）并打包签名 APK | 1–2 周 | 真机实测流畅无横向滚动、冷启动 < 2s、流式对话与密钥管理全通 |
| **Phase 4：鸿蒙 / 微信小程序伴侣端** | 基于共享 OpenAPI 与 `tokens.json`，交付轻量化余额、模型、对话与审批查看伴侣应用 | 按需排期 | 满足华为/微信审核规范，聚焦高频查询与轻对话场景 |

---

## 8. Stitch UI / UX 首批设计稿生成清单

为保证视觉从第一天就达到商业级水准且跨端高度一致，建议在 Stitch 中先导入配套的 **[DESIGN.md](../design/DESIGN.md)**（Optical Laboratory v3 设计系统），随后按以下 **6 张核心高保真页面** 分批生成与微调：

| 序号 | 画面名称 | 目标端 | 核心布局与验证要点 |
| :---: | :--- | :---: | :--- |
| **S1** | **桌面端 · AI 工作台（主对话界面）** | Desktop (`1440×900`) | 左侧极简导航轨 + 会话列表、中部高可读性流式对话（含 Thinking 折叠块 + Shiki 代码块）、右侧可收起的模型参数与状态侧栏 |
| **S2** | **桌面端 · 一键接入中心（Connect Hub）** | Desktop (`1440×900`) | 非对称双栏：左侧已探测本机工具矩阵（Claude Code / Codex / Cursor / Cherry Studio 状态标签），右侧配置 Diff 预览 + 密钥选择 + 写入与回滚操作区 |
| **S3** | **桌面端 · 模型广场与实时报价** | Desktop (`1440×900`) | 顶部多维筛选条（协议/能力/分组/验收态）+ 高密度清晰表格与详情抽屉，等宽字体对齐价格与上下文规格，杜绝花哨卡片堆砌 |
| **S4** | **桌面端 · 密钥与余额账本** | Desktop (`1440×900`) | 顶部克制数据条（余额/近 7 日消耗/活跃密钥）+ 消耗趋势折线图 + 密钥管理表格与新建 Key 抽屉 |
| **S5** | **Android 移动端 · 随行对话工作台** | Mobile (`390×844`) | 顶部精简模型选择胶囊与状态点、单栏全宽对话流、底部胶囊式多模态输入栏 + 44px 触控底栏（对话/模型/密钥/我的） |
| **S6** | **Android 移动端 · 密钥与资产总览** | Mobile (`390×844`) | 单栏紧凑资产卡片、快速一键复制 API Key、服务健康指示器与快捷进入模型广场入口 |

---

## 9. 融合会话 `5eac9ebb` 核心资产与已落盘 Stitch 浅色设计稿

结合会话 [5eac9ebb-892f-49f1-b449-f774432c3bb1](conversation://5eac9ebb-892f-49f1-b449-f774432c3bb1) 的落地成果，本多端规划与视觉体系已完成以下深度融合：

1. **统一材质与色彩层级（Optical Laboratory v3 · Daylight Porcelain × Liquid Glass）**：
   - 客户端默认采用浅色日光瓷白（`#F4F7FC` 画布 + `#FFFFFF` 纯白不透明瓷面 + `#EEF1F6` 内凹槽 + `#1E63D5` 行动钴蓝），并完整配套深色烟熏陶黑（`#0E121B` / `#161C29`）与 `astelume.appearance.v2` 外观偏好（预留纯客户端莫奈 HCT 种子色与密度三档开关）。
   - **Liquid Glass 严格分层**：高密度正文、代码块与表格始终使用不透明实体瓷面；悬浮玻璃材质仅用于桌面端左侧悬浮导航轨、Quick Ask 浮窗、弹出层与移动端悬浮底部胶囊 Dock，且尊重 `prefers-reduced-transparency`。
2. **品牌标识与无外部 CDN 字体栈**：
   - 采用 `5eac9ebb` 最终定版的 **P0 · Prism 对称四芒星光学棱镜主标**（及 [star-prism.svg](../design/assets/star-prism.svg) / 棱镜光学视觉语言），搭配 `Lora 500` 字标 + 自托管本地 `Geist` / `Geist Mono`（`tabular-nums`）+ 系统中文无衬线，实现零外部字体 CDN 依赖。
3. **直接承接已验证的高价值交互范式**：
   - **A 版模型广场**：桌面端双列独立展开卡片（互不拉伸）+ 内置分组成本估算器（`default / plus / vip` + `短对话 / 长文档 / 代码任务` 预设），统一修正未定价倍率一律诚实显示 `—`（同时保留合法的 `0`），不继承旧版详情抽屉 `|| 1` 的回退隐患。
   - **控制台与 DSH 生态**：复用 7 日用量柱状趋势条、权限过滤的移动端底部玻璃胶囊 Dock 与 DSH 设备授权/一键接入语义，将网页端配置导出升级为桌面端 Rust 原生探测 + Diff 预览 + 原子备份写入 + 一键回滚。
4. **首批 6 张浅色 Stitch 设计稿已全部生成并可轮播审阅**：
   - Stitch 项目：`Astelume Client — Optical Laboratory v3 (Light)`（`projects/11206191056971604866`，Design System `assets/ecc1afc052334181b1b71edfe8b4c228`）
   - 配色、排版和组件规范见[设计规范](../design/DESIGN.md)。

---

### 当前发布验证边界

Windows 交付未签名 x64 验证包。自动化使用临时数据库、注入的系统接口、离线内核子进程、回环和浏览器拦截。真实驱动与管理员系统接管、第三方正式内核、真实网关与同步服务、代码签名、移动端编译及真机测试须分别验收，详见[升级计划](SUITE-UPGRADE-PLAN.md)。
