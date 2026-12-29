# 多模态工坊与异步持续思考

从「多模态工坊」开始。没有实时网关密钥时使用本地演示，可核对图像或视频参数、推进队列、取消和导出请求示例。演示不连接网关，不生成真实图像或视频。即使配置了推理密钥，工坊初始仍为演示模式。选择实时网关后，需要核对目的地址、参数和可能产生的费用并再次确认。没有定时提交、自动重发或收费降级。

## 两条对话路径

- 工作台的普通发送仍为单次 SSE。Chat、Responses 和 Messages 的 effort、预算、adaptive 和自定义路径都不能注入 `persistent`。双模型对比中不并发提交持续思考任务。
- 选择声明支持 Responses 的兼容网关模型或 `gpt-6-3-astra` 一类模型，输入消息后可点「异步持续思考」。`reasoningCapability(...).persistent` 独立于实时档位，能力声明可显式关闭。兼容协议并不能保证服务端已开放后台推理。请核对网关和模型的支持范围。
- 确认页仅提交本次输入及选择挂载的资料，不携带旧会话、系统提示词或温度。提交后进入工坊。完成后点「导入对话」才写回原工作区。用户和助手消息 ID 由本地任务 ID 派生，重复导入不会重复追加。原线程不存在时重建对应会话，身份不匹配或目标仍在输出时拒绝覆盖。
- [OpenAI 后台模式](https://developers.openai.com/api/docs/guides/background)需要服务端保留可查询的响应数据。敏感输入在提交前应核对供应方的留存政策和费用。关闭应用不能终止已经受理的远端计算。

### 请求方言

`POST /v1/responses` 共用 `model`、字符串 `input` 与 `background: true`。不携带 `stream`。兼容网关使用本项目约定的 effort 格式。

```json
{
  "model": "gpt-6-3-astra",
  "input": "按给定材料整理审阅意见",
  "background": true,
  "reasoning": { "effort": "persistent", "summary": "auto" }
}
```

直接连接 `api.openai.com` 时固定采用[官方持续思考协议](https://developers.openai.com/api/docs/guides/persistent-reasoning)。兼容网关也可显式选择这一格式。两种载荷严格互斥。发生拒绝、超时或未知回执时不会改用另一种格式再发。

```json
{
  "model": "gpt-6-3-astra",
  "input": "按给定材料整理审阅意见",
  "background": true,
  "reasoning": { "experimental": { "persistent": { "deadline": "24h" } }, "summary": "auto" },
  "tools": [{ "type": "clock" }]
}
```

持续思考在明确提交时复用当前模型与分组。专属密钥按[工作台路由规则](WORKBENCH-V4.md)协调，具体分组通过 `X-Astelume-Group` 发送，降级候选限于该模型的可用组。查询和取消仍只使用原任务 ID 与匹配的凭据绑定，不改变密钥分组。

## 提交、轮询和结果

| 类型 | 提交 | 查询与取消 | 结果 |
| --- | --- | --- | --- |
| 持续思考 | `POST /v1/responses` | `GET /v1/responses/{id}`，`POST /v1/responses/{id}/cancel` | `output_text` 或助手 message 的 output_text 片段，可导入、导出 Markdown |
| 图像 | `POST /v1/images/generations`，JSON，单张、尺寸、质量、提示词 | 同步返回时无需查询。有 ID 的兼容网关可扩展 `GET /v1/images/generations/{id}` 和 `POST .../{id}/cancel` | 仅接收内嵌 `b64_json` 的 PNG、JPEG 或 WebP，Base64 字段不超过 16 MiB |
| 视频 | `POST /v1/videos`，multipart/form-data，包含 model、prompt、size、seconds | `GET /v1/videos/{id}`。仅兼容网关可实现 `POST .../{id}/cancel` | 完成后单独点击 `GET /v1/videos/{id}/content` 取回 MP4，最大 64 MiB，不落任务表 |

[Responses 取消](https://developers.openai.com/api/reference/resources/responses/methods/cancel)面向后台任务。参见[图像生成](https://developers.openai.com/api/docs/guides/image-generation)与[视频生成](https://developers.openai.com/api/docs/guides/video-generation)。异步图像查询和媒体取消为可选网关扩展。不会用删除视频的 API 冒充取消。远端未确认时保留可查询状态，并告知仍可能计费。未取得远端 ID 时只能停止本地跟踪。

网关仅接收推理 Bearer，路径由任务类型和受限远端 ID 拼接。任务绑定归一化网关与提交密钥的 SHA-256 指纹，更换凭据后需要切回原身份。指纹用于本地一致性检查，不能代替授权。请求走 `gateway-inference`，拒绝重定向，不追随返回体中的下载地址。图像核对文件头，视频核对类型和 `ftyp`，使用本地 Blob URL 预览。桌面通过用户选择的保存路径写出，扩展名和文件名受限。文件头检查不能替代完整的解码或内容审查。媒体不作为可执行内容打开。

## 状态、存储与恢复

`packages/core-sdk/src/async-tasks.ts` 定义 `AsyncTask` 与转换规则，`packages/platform-bridge/src/async-tasks.ts` 负责网络调用、回执与导入。页面展示原提示词、来源、模型、任务 ID、真实进度（有则展示）、耗时和状态时间线。

| 持久态 | 允许的下一步 |
| --- | --- |
| `queued` | `running / failed / cancelled / expired` |
| `running` | `polling / completed / failed / cancelled / expired` |
| `polling` | 更新进度或转入 `completed / failed / cancelled / expired` |
| 终态 | 不再提交或变更，只允许用户手动删除本地记录 |

1. 先持久化 queued，再持久化 running，最后只允许原始显式调用提交一次。回执中的 `id` 或 `response_id` 一旦绑定就不能换号。重复轮询不堆积时间线。服务端 `410` 视为过期。
2. 网关已经响应但本地写入失败时，当前进程可暂存回执，提示「重试本地保存」。这一操作只重写本地库。关闭应用仍可能丢失未保存回执。提交结果未知时须在网关核对，不自动重投。
3. Web/PWA 在用户确认实时图像或视频生成后跟踪任务。刷新后先读取 IndexedDB，再根据 `astelume.studio.watching.v1` 中的本地 UUID 恢复可见页面的状态查询。须有远端回执和相同的网关、密钥指纹，不会重提生成请求或自动下载视频。凭据缺失或不匹配时等待原身份。暂停会清除该条偏好，其他已打开的标签页也会停止计时。终态、查询异常、回执待补存时停止轮询。关闭页面没有后台轮询。桌面重开和持续思考任务均需手动查询或恢复。演示任务手动恢复后可在 Web 刷新时续跑，全程本地执行。
   `useTaskMonitor` 按本地任务 ID 独立计时，实时每 10 秒，演示每 1.4 秒。切换模块不重置计时，隐藏的浏览器标签页跳过新查询。顶部线程总览可暂停查询或打开对应任务卡。单次查询和取消使用 30 秒超时，提交和视频内容最多等待 180 秒。
4. 本地跟踪期 25 小时，为 24 小时任务预留取回时间。达到期限时停止本地跟踪，服务端的留存和收费以供应方为准。终态不会因重开自动恢复。仅在本地删除一条记录不会删除远端产物。
5. SQLite `PRAGMA user_version=3` 与 IndexedDB `astelume.client.v1` 版本 3 分别在原迁移事务和 versionchange 事务中创建 `async_jobs` 和状态索引。v2 升级不重写会话、消息、凭据或隔离区，v1 先走原会话转换与损坏行隔离。会话载荷本身的 `schemaVersion: 2` 保持兼容。未启用 IndexedDB 时可继续原有会话回退，但不会在缺乏持久队列时发起收费任务。
6. 读写使用 revision 条件更新，阻止旧标签页覆盖较新状态。桌面主窗口仅增加 `astelume_db_jobs`、`astelume_db_save_job`、`astelume_db_remove_job`。Quick Ask 不持有任务权限。本地任务包含正文与可能的媒体，不是加密保险库，请勿在提示词中输入凭据。任务、网关地址和凭据不进入 [E2EE 同步](E2EE-SYNC.md)。

图像对比支持滑块与并排两种模式。并排卡片展示提示词、模型，以及网关明确返回的整数种子和费用。支持 `cost_cny`、`cost_usd` 或同时提供 `cost` 和已知 `currency`，保留零值，缺失时显示「未返回」。点击图片可放大，导出保留原始字节。

## 验证入口

`npm test -- async-tasks.test.ts` 覆盖方言、终态、回执绑定、错误处理、迁移、恢复与媒体边界。Rust 的 `db::jobs` 测试覆盖 SQLite 迁移、失败回滚、持久化与图像编码及类型复核。`npm run test:e2e -- async-tasks.spec.ts` 用 Chromium 路由拦截和本地演示覆盖提交流程、多任务错开恢复、重开、取消、导入与导出。视频用例从本机夹具回取 1 秒 VP9 MP4，实际播放后逐字节核对导出。未向付费模型或真实网关发起生成请求。
