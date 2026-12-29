# Astelume 旗舰工作台 v4

本页说明 v4.0 的基础行为。客户端 0.2.0 新增的费用估算、记忆、本地解析、托盘与生态联动见 [v4.1 操作与实现说明](WORKBENCH-V4-1.md)。

## 从新对话开始

桌面工作台把模块入口、会话和项目放在左侧。点击收起导航的按钮进入专注模式，只保留 48 px 图标轨。移动端从左上角打开会话列表，从底部「更多」切换模块。新对话的架构审查、组件原型、多模型评测和 Debug 卡片先填入内容，发送由用户决定。

| 目标 | 操作 |
| --- | --- |
| 找到合适的模型 | 按 `Ctrl+M` 或 `⌘M`，也可以点输入岛的模型名。支持模糊查找、厂商与能力组合筛选、星标置顶。搜索框用上下键高亮，回车按当前偏好选择。在面板其他位置按 `/` 返回搜索框 |
| 确定线路 | 先选模型，再点分组卡片。紧邻模型名的分组胶囊可快速改选。选择按模型和工作区记忆。账号权限或目录变化后会重新校验 |
| 设置思考与协议 | 在输入岛切换思考意图。会话参数面板可选择 Chat、Responses、Messages，调整温度或填写系统提示。协议不支持的温度或思考参数按适配规则禁用或省略 |
| 复用提示和资料 | 输入 `/`，用上下键和回车选择本地预设或快捷动作。点 `@` 挂载参考资料。桌面按回车发送，`Shift+Enter` 换行。中文输入法组合期间不发送 |
| 管理历史 | 点标题内联改名。在会话菜单置顶、星标、改名、归类或导出单条 JSON / Markdown。搜索覆盖标题、模型、正文和其他回答版本。可拖入项目或在菜单选择项目 |
| 调整分屏 | 产物、协作设置和会话参数共用一块面板。桌面拖动分隔条或聚焦后按左右键调整，比例按钮切换常用宽度。窄屏使用抽屉，`Esc` 关闭 |
| 回到任务 | 点顶部线程总览，选择运行中的对话、流水线、未读结果、工坊任务或已连接 BYO 主机的待审批项。切换会话或模块不会停止另一个会话的生成 |

## 账号、密钥与路由

### 登录和绑定

仅当构建开启 `VITE_ASTELUME_SAME_ORIGIN=true`、页面实际位于官方源且设置使用默认网关时，Web/PWA 启用浏览器会话。桌面、开发代理和第三方网关不能借用该登录态。

1. 同源 `POST /api/user/auth/refresh` 使用 `credentials: 'same-origin'`，从 v4.5 起另允许同源 `POST /api/user/auth/logout` 使用 `credentials: 'include'`。账号、密钥和推理请求使用 `omit`，禁止重定向。读取账号、分组、模型、密钥列表与自动顺序后，优先匹配已绑定 ID，其次识别 `Astelume Web 工作台`。停用或已过期的专属密钥仍保留绑定，可在抽屉处理。
2. 未绑定时，「直接启用」和自定义抽屉里的「确认创建」才触发创建。从旧版本恢复普通密钥时，也可点「稍后启用」收起提示。默认值为 `model_limits_enabled=false`、`unlimited_quota=true`、`expired_time=-1`、`group=auto`、`auto_groups_mode=inherit`、`cross_group_retry=true`。无限额指此密钥没有单独额度上限，账号计费仍生效。写入前再次读取列表，遇到并发新增、无法确认完整列表或不唯一的创建回执时，先刷新核对。
3. 点余额或钥匙图标可修改名称、额度、有效期、IP 和模型白名单、失败降级、自动组顺序，或禁用与确认撤销。手动选用普通密钥只在抽屉内提供，客户端不改写普通密钥的路由。兼容原有 ID 偏好，新记录按已核实的账号 ID 分开存放。自定义名称的绑定依赖本机偏好，清除站点数据或换设备后，需先在控制台核对，避免重复创建。
4. 登出和会话变更会清空内存授权并使旧请求失效。链接只消费 `tokenId`、`model`、`group` 等选择信息，清理已识别的凭据参数。请勿生成含凭据的链接，浏览器抵达应用前的请求不受页面清理保护。服务端返回的会话令牌与专属推理密钥不写入本地偏好、手动凭据库或同步记录。

### 每次请求如何选组

可用分组来自账号 `/api/user/self/groups`、目录 `/astelume/live-model-directory` 与报价 `/astelume/live-group-quotes`。优先采用明确的模型分组列表，缺失时参考倍率和报价键，再回退到账号可用组。保留真实零倍率。单边或附条件报价不能推导另一边，无可比价格时显示待确认。

| 用户选择 | 推理头 | 专属密钥目标 |
| --- | --- | --- |
| 自动优选或旧记录未指定 | 不指定具体组 | `group=auto`，`auto_groups_mode=inherit` |
| 具体组，降级关闭 | `X-Astelume-Group` 为所选组 | `group=所选组` |
| 具体组，降级开启 | `X-Astelume-Group` 为所选组 | `group=auto`，`auto_groups_mode=custom`，首项为所选组，后接按顺序筛选的可用备选组 |

`GatewaySessionManager` 在进程内排队，并在支持 Web Locks 的浏览器里协调同源标签页。持锁时重读密钥，核对状态和模型限制，只有目标变化才 `PUT /api/token/`，保留现有名称、额度、到期日及白名单。回读不匹配就取消本次推理。拿到推理响应头后释放锁，后续 SSE 解析和渲染可并行。持续思考只在显式提交时走这条路径，查询或取消不切组。

这个锁不能协调其他设备、直接调用控制台的操作或不支持 Web Locks 的其他窗口。服务端需在受理请求时确定路由，代理需透传自定义头并及时转发 SSE。开启降级意味着首选组可能因服务端失败策略而改变。实际命中和最终扣款以网关记录为准。

## 协作、分支与项目

- **Arena** 支持 2–4 个通道。每路独立设置模型、分组、协议、思考意图和温度。至少两路成功后，可单独选裁判模型和分组。点击汇总时，裁判收到原问题、允许的上下文和候选正文的结构化投影，不包含候选思考过程或工具明细。点击采纳某路或裁判会切回单对话，并在后续上下文中只选用被采纳的回答。
- **流水线** 内置软件工程闭环、深度研判辩论和写作精修。可新增、编辑、移动和删除步骤并保存为本地模板。每个节点有独立角色、系统提示和推理设置。按顺序传递上一步正文。失败或停止后不启动剩余步骤。重跑某一步时重新执行下游，并为旧回答保存版本。
- **历史** 从任意消息分叉时复制到该消息为止的上下文并标记父会话和来源消息。编辑历史问题在新分支中重答。回答可以续写、换模型或分组重答、切换版本、复制纯文本或 Markdown。确认删除会同时删除该回答的其他版本。
- **项目** 使用项目 ID 关联会话，发送时按项目解析本地资料引用，组合项目提示、资料和会话系统提示。引用内容只加入该次请求。移动会话会保留旧对话里已经出现的文字。删除文件夹会解除分类并保留会话和原始资料。
- **运行与费用** 各条会话持有独立的中止控制器和草稿。线程抽屉可停止指定线程。实时模式下每一路、每一步、裁判、重跑和续写都可能单独计费。停止读取不能撤销已受理的请求。工坊轮询和审批边界详见[异步任务](ASYNC-TASKS.md)和[远控工作台](REMOTE-HOST.md)。

首字延迟 TTFT 从该路开始处理到首个非空正文片段计时，含路由等待。吞吐量按服务端输出 Token 除以首字后到当前或结束的秒数计算，缺少可靠数据时不展示。输入岛在发送前估算文本、历史和项目上下文，多路按通道合计，不含图像、协议开销与尚未生成的接力内容。自动组显示同币种最低已知参考价，混合币种不强行合计。演示数据有单独标识。

## 附件与渲染

- 支持粘贴、拖到对话画布或文件选择。一次最多 8 个文件。PNG、JPEG、WebP、GIF 单张不超过 5 MiB，校验格式和文件头。UTF-8 文本或代码单个不超过 512 KiB，保留文件名与估算 Token。发送前会检查参与模型的视觉能力。Windows 主窗口配置 `dragDropEnabled: false`，让 WebView2 接收 HTML5 拖放，参见 [Tauri 窗口配置](https://v2.tauri.app/reference/config/#dragdropenabled)。
- [Chat](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) 使用 `image_url.url` 数据 URL，[Responses](https://developers.openai.com/api/docs/guides/images-vision) 使用 `input_image.image_url`，[Messages](https://platform.claude.com/docs/en/build-with-claude/vision) 使用 `image.source` 中的媒体类型与 Base64。文本文件在发送时作为带边界的上下文拼接，输入正文保持独立。实际服务商还可限制格式、总字节数和模型能力。
- 普通 Markdown 跳过原始 HTML，外链图片不自动加载。代码由 Prism 分词后作为 React 文本呈现，可切换行号和换行、复制、折叠超过 30 行的片段。表格支持横向滚动、复制和导出 CSV，导出会处理公式前缀。数学公式支持 `$...$`、`\(...\)`、`$$...$$` 与 `\[...\]`，[KaTeX](https://katex.org/docs/options.html) 采用 `trust: false`、严格报错与展开限制。
- 完整的 HTML、CSS、JS、SVG、Mermaid、Markdown、Diff 围栏和长文档可生成产物卡。右侧可切换同类产物版本、源码和预览，也可复制、下载或全屏查看。未闭合的流式代码不会启动脚本预览。长代码与 Diff 使用源码视图。

### 预览隔离

1. `parse5` 在创建真实 DOM 前重建受限 HTML，移除嵌入网页、跳转、外部脚本等主动内容。脚本页面使用 [iframe](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe) 的 `sandbox="allow-scripts"` 与 `referrerpolicy="no-referrer"`，不授予同源权限。文档前部的 [CSP](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CSP) 默认拒绝资源，禁用联网、表单、子框架、Worker 和媒体，只允许本地内联样式、数据字体与 data/blob 图像。
2. 脚本型页面同时应用两条策略。第一条允许内联脚本，第二条只允许固定启动器的 SHA-256 摘要。模型代码作为转义数据传入本地解释器，只能访问受限的文本、样式、简单节点和事件接口。没有宿主窗口、父级 DOM、网络或存储接口。每次运行限制为 60,000 步或 350 ms，最多注册 256 个事件处理器。现代框架、异步 API 与部分 JS 语法可能回退到静态内容或源码。下载的是原始文件，外部运行不受预览沙箱保护。
3. [Mermaid](https://mermaid.js.org/config/usage.html) 在本机以 `securityLevel: 'strict'` 渲染，禁用文档配置覆盖和点击指令。SVG 和图表先做节点与属性过滤，再经 DOMPurify，最终放入 `sandbox=""` 的禁脚本框架。无效产物保留源码。
4. 渲染依赖通过 Vite 动态导入。PWA 首次安装只预缓存应用外壳。已访问的静态模块按清单缓存，设置里的「准备离线渲染资源」可主动拉取当前构建的全部渲染依赖。只接受作用域内页面的固定消息，不接受调用方指定 URL。版本更新或浏览器清理缓存后需重新准备。不要把缓存命中解释为网关可用。

## 存储与升级

SQLite 和 IndexedDB 保持库版本 3、会话元数据版本 2。v1 的 `thinking` 仍由原迁移转成协议对应的思考设置。v2 升到 v3 时只增加任务队列。v4 使用可选字段保存分组、额外通道、节点、裁判、项目 ID、父会话、历史回答版本、遥测和附件。老会话缺少这些字段时仍可读。会话偏好、收藏和模板保存在本地，项目引用按本地资料 ID 解析。

每次提交先保存问题和排队记录。流式片段在内存中合并，生成期间约每两秒增量保存，结束时写入最终状态。写入以修订号检测跨窗口冲突，可重新载入或另存副本。重开不会自动重发未完成的推理。普通 JSON 和 Markdown 均为明文，JSON 可能包含完整附件。加密同步仍使用[单独的字段清单](E2EE-SYNC.md)，不打包本地数据库。

## 本地验收与交接

在 Windows 仓库根目录运行。首次默认构建、同源 `/client/` 构建与最后恢复默认的构建都会通过 `npm run build` 自动执行 `scripts/check-dist.mjs`。若环境脚本不存在，需另行准备 Node、Chromium、Rust 和离线 Cargo 缓存。

```powershell
. .\.work\verification\native-env.ps1
npm run typecheck
npm test
Remove-Item Env:VITE_PUBLIC_BASE, Env:VITE_ASTELUME_SAME_ORIGIN -ErrorAction SilentlyContinue
npm run build
$env:VITE_PUBLIC_BASE = '/client/'
$env:VITE_ASTELUME_SAME_ORIGIN = 'true'
npm run build
Remove-Item Env:VITE_PUBLIC_BASE, Env:VITE_ASTELUME_SAME_ORIGIN
npm run build
cargo test --locked --offline --manifest-path apps/tauri-app/src-tauri/Cargo.toml
cargo clippy --locked --offline --manifest-path apps/tauri-app/src-tauri/Cargo.toml --all-targets -- -D warnings
npm run test:e2e
npm run test:scripts
```

产物检查覆盖根路径和子路径、关键 JS 的 gzip 预算、可选渲染资源与固定启动器摘要。更新解释器依赖或 `preview-runtime.js` 时需重新审阅脚本并同步 Tauri 策略摘要。Quick Ask 仍只允许状态、单次流式提问、中止和转入主窗口四条命令。

浏览器套件通过回环地址、拦截请求和模拟 IPC 验证交互。自动化结果不涵盖真实扣费与跨设备路由、读屏器实测、Windows WebView2 原生交互、安装包签名与线上更新。由 Overseer 独立复核变更，重新构建 Windows NSIS 与 `/client/` 产物并负责发布。默认 `/` 产物仅用于本地验收。
