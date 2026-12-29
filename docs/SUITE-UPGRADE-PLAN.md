# Astelume 多功能集合工作台 · v3 最终执行蓝图（融合双模型架构评审）

> **定稿依据**：融合用户全部核心需求与 **GPT 6.3 Astra** 只读架构评审的 12 项 P0 修正建议。
> **核心原则**：**AI 工作台始终是主产品**；先收紧权限边界、升级存储与能力矩阵底座，再按严格分波验收推进网络中心（单核优先）与 BYO 结构化 Agent 远控，绝不把未隔离的高危能力塞进同一个 WebView，也绝不留半成品。

---

## 1. 架构硬性红线（P0 底座原则，贯穿所有波次）

1. **窗口与 IPC 最小权限隔离（P0-06）**：
   - 在 `src-tauri/build.rs` 与 `capabilities/` 中显式拆分主窗口与 `quick-ask` 权限；`quick-ask` 使用独立精简入口，禁止调用无关高权限命令（代理/远控/工具写盘/账本）。
   - 新增模块（网络代理、Xboard 套餐、BYO 远控、MCP）严禁依赖前端通用 `getSecret(name)` 读取明文密钥，采用按用途隔离的受控原生凭据接口（Xboard 凭据与 New API 凭据严格分库隔离，P0-07）。
2. **分层增量存储与版本迁移（P0-04 / P0-05）**：
   - 修正 `db.rs` 每次启动重写 `PRAGMA user_version=1` 的隐患，建立正式的 SQLite & IndexedDB 版本迁移（`schemaVersion`），无损兼容旧版 `thinking: boolean` 会话（`false → default`，`true → 保留原协议等价配置`），损坏记录隔离跳过绝不拖垮整个历史库。
   - 改为 `listConversationSummaries(scope, cursor, limit)` 分页摘要 + 增量消息追加 + 跨窗口 `revision` 乐观并发锁，彻底消除全表删写与 N+1 读取。
3. **能力驱动平台模型（`PlatformCapabilities`）**：
   - 将网络、远控、MCP、知识库能力从单一 `PlatformAdapter` 中解耦为按域注册的 `PlatformCapabilities`（含 `unsupported / not_installed / permission_required / available / running / degraded` 运行态），杜绝靠 `isDesktop` 硬判权限。
4. **内部网络请求按用途路由（防代理死循环）**：
   - 统一定义 `NetworkPurpose`（`gateway-inference` / `gateway-account` / `subscription` / `core-update` / `payment` / `remote-control` / `workspace-sync` / `diagnostic`），每类请求显式声明 `direct / system / managed-proxy / specific-outbound`，防止开启系统代理后订阅更新或网关探针陷入死循环。

---

## 2. 思考等级与协议能力矩阵（P0-02 / P0-03）

告别 `thinking: boolean` 和把所有协议强揉进单一枚举的做法，引入 **`模型 × 协议 × 网关` 能力矩阵**（`ReasoningCapability`）与可区分联合类型 `ReasoningIntent`：

```ts
export type ReasoningIntent =
  | { mode: 'default' }                         // 完全省略思考参数，跟随模型/网关默认
  | { mode: 'off' }                             // 仅对支持显式关闭的模型发送关闭参数
  | { mode: 'effort'; effort: string }          // OpenAI Chat/Responses (low/medium/high/xhigh/max) 或网关自定义扩展
  | { mode: 'adaptive'; effort?: string }       // Claude thinking.type='adaptive' + output_config.effort
  | { mode: 'budget'; tokens: number }          // Claude 兼容模型 thinking.budget_tokens
  | { mode: 'custom'; field: string; value: string } // 高级网关扩展（如标明“网关自定义、未经官方验证”的 ultra）
```

- **明确边界**：
  - OpenAI 官方固定档按模型/协议开放 `none / minimal / low / medium / high / xhigh / max`；`ultra` 不作为官方默认项，放入「网关高级自定义值」并明确标注“网关自定义扩展，未经官方协议验证”。
  - **`persistent`（持续思考）**：只通过 [异步任务](ASYNC-TASKS.md) 提交。兼容网关使用 `background: true` 和 `reasoning.effort=persistent`，官方格式使用 `reasoning.experimental.persistent.deadline=24h` 和 `clock`。单次 SSE 仍拒绝 persistent。
  - **Claude**：拆分「思考模式（默认 / 自适应 / 手动预算 / 关闭）」与「努力程度（`output_config.effort`）」两维控制，自动留足 `max_tokens`。
  - **Gemini**：明确区分「经 OpenAI 兼容网关调用」与「Gemini 原生协议」；未接入原生解析的模型显式标注不静默回退 Chat；`minimal` 显示为「最低」而非「关闭」。
  - **温度与双模型解耦**：温度是否发送由能力矩阵的 `temperaturePolicy`（`allowed / omit / conditional`）单独决定；双模型对比两路各自持有独立协议、模型、思考意图与温度参数。

---

## 3. UI 与信息架构（4 大分区 × 11 模块 + 主流线性工作台）

- **修复 `<select>` 双箭头真实根因**：先按计算样式/DOM 实查（含 `-webkit-appearance: none`、WebView 覆写、PWA 缓存及非 `SelectField` 裸控件）彻底根治并补 E2E 断言。
- **Codex / Claude Code / Antigravity 风格线性 Agent 对话工作台**：
  - 在现有线性阅读流基础上进一步打磨为高可读性技术文档流（克制微凹用户指令块 + 平铺纯白瓷面/烟熏陶面 AI 正文 + 单行折叠 `思考过程 / 步骤 / Diff` 卡片 + SSE 增量批处理防长流卡顿）。
  - 底部一体化悬浮指令台保持克制（`[模型 ▾]` + `[思考意图 ▾]` + `[@挂载 / 附件]` + `[发送/停止]`，不堆砌成复杂仪表盘）；右侧参数抽屉默认收起。
- **4 大分区两级可折叠悬浮玻璃侧栏 + 路由级懒加载**：
  - 分区：**AI 创作**（对话工作台、Prompt 与本地知识库、多模态工坊）、**开发与接入**（模型广场、一键接入中心、MCP 管理、开发者工具箱）、**网络与远控**（网络中心、远控工作台）、**资产与系统**（资产/密钥/套餐、设置与诊断）。
  - 所有非首屏模块采用 **React 路由级 `lazy()` 懒加载 + 能力注册表**；改造 PWA Service Worker 策略，不再全量预缓存所有可选模块 chunk，保证首屏极致轻快。
  - 移动端底栏保持 4+1 悬浮液态玻璃胶囊 Dock（`对话 / 网络 / 远控 / 资产 / 更多` 抽屉）。

---

## 4. 分阶段严格落地路线（每波全绿验收后再进下一波）

### Wave 1：AI 工作台 v2 + 底层架构加固（核心基石）
- **交付清单**：
  1. 定位并彻底修复 `<select>` 双箭头视觉瑕疵；
  2. SQLite（`db.rs` 正式 `user_version` 迁移 + 损坏行隔离 + 分页摘要/增量保存）与 IndexedDB/local-db 迁移升级，100% 无损迁移 v1 历史会话；
  3. Tauri `capabilities/` 与 `build.rs` 命令/窗口分权 + `quick-ask` 精简独立入口 + `PlatformCapabilities` 能力注册表；
  4. `ReasoningCapability` 能力矩阵 + `ReasoningIntent`（Chat / Responses / Messages 独立序列化、温度解耦、双模型独立参数、自定义扩展安全护栏）；
  5. 对话工作台升级为 Codex/CC/AGY 线性文档流 + 一体化底栏 + SSE 增量批处理 + 右侧抽屉默认收起；
  6. 4 大分区两级可折叠悬浮玻璃侧栏 + `Ctrl+K` 命令面板 + 路由级懒加载 + PWA 分级缓存策略 + 精简 `ShellContext`（目录/账本按需加载，不全局空转轮询）；
  7. 轻量 **Prompt 预设管理**、**开发者工具箱（Token/费用估算 + JSON/YAML/TOML Diff）**、**Xboard 付费套餐只读展示与官方续费入口**、以及其余模块按能力状态清晰注册的占位/配置视图。
- **验收门槛**：v1 数据库无损迁移测试通过；全协议请求体单测通过；双模型独立参数互不污染；Quick Ask 权限隔离验证通过；`npm run typecheck` + `npm test` + `npm run build` + `cargo test` 全绿。

### Wave 2：Windows 网络中心 MVP（单核优先、安全可恢复）
- **Wave 2A（单核代理与链式出站）**：
  - Xboard 独立凭据隔离与订阅同步 + 受限外部订阅安全解析（防恶意配置字段注入）；
  - 抽象 `ProxyCoreAdapter`（预留 `sing-box` 扩展位），**Windows 首版打穿 `mihomo` 单核**：按 SHA-256 校验安装/启动/停止/回滚；
  - **前置 VPN 节点 → 落地 SOCKS5/HTTP 代理**（TCP 链式出站 `dialer-proxy` 配置生成、循环引用与节点 ID 校验、落地认证入系统密钥链、UDP/IPv6/DNS 诚实边界提示）；
  - 本地应用混合代理端口 + 客观出口诊断面板（IP / ASN / 地区 / DNS / IPv6 / 目标站点连通，不做“绝对纯净”虚假承诺）；
  - `NetworkPurpose` 显式路由策略，杜绝客户端更新订阅/探针陷入自我代理死循环。
- **Wave 2B（系统代理所有权与崩溃恢复）**：
  - 拆分 `CoreSupervisor`、`SystemProxyManager`、`RecoveryManager`；
  - Windows 系统代理快照 + 写入后读回校验 + 所有权检测（不覆盖用户手动切换的其他代理）+ 进程崩溃/强制结束/重启后自动恢复测试。
- **验收门槛**：覆盖内核崩溃、主程序强杀、端口占用、已有其他代理、订阅畸形等全部异常场景回归测试，零遗留断网风险。

### Wave 3：BYO Agent 远控工作台 MVP（结构化安全审批）
- **Wave 3A（独立 Remote Host 与只读观察）**：
  - 拆分独立受控进程 `Remote Host`（与主 GUI 隔离），支持 Tailscale / LAN / 用户自建 WSS 通道；
  - 单主机配对与设备撤销 + Codex / Claude Code 结构化事件流订阅、会话列表、只读查看与断线恢复。
- **Wave 3B（受控任务提交、Diff 与单次审批）**：
  - 工作区目录白名单授权、有限任务提交、Diff 查看、**绑定精确执行意图的单次审批状态机**（防重复执行与结果对账）、脱敏审计日志；
  - 明确**不自研远程桌面**（提供外部 RustDesk/Sunshine 快捷联动）、**不开放任意命令终端作为默认入口**、**不做“限时全权托管”高危开关**；
  - MCP 配置查看与受控测试按单独权限接入。

### Wave 4 · 以 `6644025` 为基线的实现与验收范围

| 阶段 | 工作区交付 | 独立验收重点 |
| --- | --- | --- |
| 4A | [双内核](NETWORK.md)分别校验 SHA-256、版本和受控配置。mihomo 用 dialer-proxy，sing-box 用 detour 和候选进程切换。Web/PWA 可预览并导出两种模板 | 停机和租约校验后才显式切换。缺失或错误的选择记录不得绕过检查。失败回滚、同端点与环路拒绝、DNS 结果固定 |
| 4B | [受控 TUN](NETWORK.md) 仅接管确认过的公网 IPv4 /32。管理员和驱动前置检查、虚拟网卡与路由冲突、认证租约和启动恢复 | 注入模拟未提权、第三方 VPN、系统代理互斥、启动部分失败、进程强杀、租约篡改与所有权变化。macOS/Linux 只提供前提和能力状态 |
| 4C | [工坊](ASYNC-TASKS.md)统一任务状态机、SQLite 和 IndexedDB v3 迁移、持续思考、图像与视频参数、可控轮询、取消、导入和导出 | 队列重开不重投。实时任务单次确认，保留未知回执与未确认取消提示。单次 SSE 不接受 persistent |
| 4D | [独立端到端加密同步](E2EE-SYNC.md)以 AES-256-GCM 信封交换文件或访问自建 HTTPS 端点 | 字段白名单、会话可选、随机盐与 IV、独立口令、篡改拒绝、逐条冲突及 ETag 条件写入。不得绑定远控或暴露通用密钥访问 |
| 4E | [Android 共存验证](ANDROID-VPN-TAILSCALE.md)及[两个轻伴侣](MOBILE-COMPANIONS.md)的工程脚手架 | TS/Kotlin 共享向量、保留活动 VPN、只读投影和显式轻对话。未提供 APK、HAP 或小程序发布产物 |

验收使用根目录 README 的类型、单元、构建、脚本、Rust、格式和 Chromium 命令。真实系统代理、网卡、驱动、凭据和付费调用均由模拟或回环替代。签名、真实代理链路、移动 IDE 编译和真机兼容性属于后续集成验收。
