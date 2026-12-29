# 轻伴侣工程接入

`apps/harmony-companion/` 与 `apps/wechat-miniprogram/` 均为**待对应 IDE 编译的工程脚手架**。本次交付工程清单、界面源码、离线协议实现、设计资源与 Node 契约测试。没有在 DevEco Studio 或微信开发者工具运行、签名、预览或发布。Android 的独立验证工程见 [VPN 共存方案](ANDROID-VPN-TAILSCALE.md)。

## 默认体验

打开首页可搜索示例模型、选择模型、撰写一条消息并预览 JSON。余额和本月消费显示空值，无审批时显示空态。没有默认连接、自动刷新、实际计费或伪造账本。明暗色由平台资源或系统配色决定，默认 Daylight Porcelain，深色 Smoked Ceramic。玻璃层只用于顶部品牌区域，正文使用陶面。字体栈保留 Geist、Geist Mono、Lora 并允许系统回退。工程未外链或嵌入第三方字体文件。

## 共享协议与边界

`packages/core-sdk/src/companion.ts` 提供可信端投影 `projectCompanion(ledger, catalog, approvals)`。`companion-contract.ts` 提供可移植的 `CompanionClient`、`CompanionPort` 和数据类。两个工程使用同一份源生成的本地模块，导入 IDE 时无需安装仓库的 React、Tauri 或 Rust 依赖。

| 能力 | 可见字段和操作 | 必须排除 |
| --- | --- | --- |
| 余额与用量 | `Ledger.balance / monthlySpend / currency`，非有限数值显示空值 | 密钥数组、分组授权、交易明细、充值与管理操作 |
| 模型广场 | 同一真实来源下支持 `openai-chat` 的模型 ID 和厂商，去重，最多 500 项 | 原始网关配置、任意 URL、未知协议或伪造实时数据 |
| 轻量对话 | 用户选中目录内模型，单条 `user` 文本最多 2,000 字符。`POST /v1/chat/completions`，`stream: false` | 自动重发、工具、附件、任意思考扩展、历史记录、后台任务与管理授权 |
| BYO 审批查看 | `action / status / expiresAt`，最后一项映射自秒级 `Approval.expires_at`，最多 100 条 | 设备私钥、主机地址、审批 ID、意图哈希、补丁和执行输出。没有同意、拒绝、撤销或任务写入方法 |

`CompanionPort.read()` 返回 `CompanionOverview` 实例，`chat(request)` 只返回单条助手正文。接口是未来适配边界，仓库没有默认在线后端。要接入真实数据，先在可信侧验证用户身份、范围和主机访问权，再按字段投影。移动端只持有短期最小权限会话，独立管理读权限与计费能力。禁止把主端 Key、管理 Token、同步口令、Xboard、MCP、设备或落地代理凭据放入包、页面数据、日志或持久化存储。远控连接和签名审批始终留在已配对且有权限的主端。同步协议另见 [E2EE 同步](E2EE-SYNC.md)。

显式刷新收到 `source=live` 后才显示实时入口。发送前冻结用户看到的模型和消息，二次确认费用，拒绝并发提交、明显凭据和未列出的模型。失败不自动重试，只显示通用提示。后续网络适配还要做 HTTPS 目的地白名单、拒绝跳转、请求上限、超时、中止、响应模式验证、跨身份切换清理与限流。费用确认不能取代服务端鉴权。优先在隔离测试环境注入假服务，禁止凭真实用户密钥试跑。

## 工程入口与验证步骤

### HarmonyOS

1. 用安装 HarmonyOS 5.0.0（API 12）环境的 DevEco Studio 导入 `apps/harmony-companion`。检查根及模块 `build-profile.json5`、`hvigor/`、`oh-package.json5`、`AppScope/app.json5` 和 `entry/src/main/module.json5`。工程使用 Stage 模型，参见 [华为构建配置说明](https://developer.huawei.com/consumer/en/doc/HarmonyOS-Guides/ide-hvigor-build-profile-app/)。
2. `EntryAbility.ets` 载入 `pages/Index.ets`，引用 `ets/common/CompanionGenerated.ets`。默认不声明联网权限。首次集成网络端口时再按实际用途审查权限、隐私清单、应用标识与签名。
3. 用 IDE 校验 ArkTS 语法、资源引用及 Hvigor 同步，先预览离线页，再在专用设备执行查询、无结果、长消息、横竖屏、深色和无障碍测试。签名材料只留在本机。

### 微信小程序

1. 用开发者工具导入 `apps/wechat-miniprogram`，`project.config.json` 指向 `miniprogram/`，`touristappid` 是本地占位。若工具要求 AppID，在受控环境选用测试项目，不将项目私有配置或密钥纳入仓库。
2. `app.json` 注册 `pages/home/index`。`theme.json` 与 `tokens.generated.wxss` 配置明暗主题。`sitemap.json` 禁止索引页面。伴侣只用本地生成的 CommonJS 客户端，无需构建第三方 npm 包。
3. 保持请求域名校验。上线前须用真实 IDE 复核基础库对深色模式、样式选择器、文本长度和确认对话框的支持，配置测试 HTTPS 域名并验证取消确认时零请求。不要将开发者工具本地豁免作为生产方案。

### 仓库检查

- 改设计令牌或共享协议后执行 `npm run tokens`。`scripts/companion-assets.mjs` 输出 Android 明暗色、ArkUI 颜色表与共享类、微信样式、主题和客户端。`npm run typecheck` 与 `npm run build` 在源与生成物不一致时失败。
- `npm test -- packages/core-sdk/tests/mobile.test.ts` 验证状态机、可信端字段白名单、显式费用确认、并发保护、工程配置和资源引用，并在 Node 沙箱执行实际小程序 Page 处理函数与生成的客户端。静态检查不覆盖 Kotlin、ArkTS、WXML 编译、系统 VPN、字体渲染、签名或真机联网行为。
