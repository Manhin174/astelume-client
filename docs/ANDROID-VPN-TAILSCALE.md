# Android VPN 与 Tailscale 共存验证

`apps/android-companion/` 是 Android Studio 工程脚手架。当前交付了可审计的生命周期、可注入的转发接口、共享测试向量和待真机执行的方案。未安装 Android SDK/NDK，未编译 APK，未连接用户的 VPN 或 Tailnet。

## 决策依据

Android 在同一用户或工作资料内一次只允许一个活动 `VpnService`。新服务启动会停止原服务，授权给其他应用也可能撤销原授权。即便只给 Astelume 自身设置路由，仍占用这个槽位。因此在 Tailscale 已运行时，不能指望“先建第二个 VPN 再绕过 100.64.0.0/10”保住已有通道。参见 [Android VPN 指南](https://developer.android.com/develop/connectivity/vpn)、[VpnService 生命周期](https://developer.android.com/reference/android/net/VpnService) 和 [Tailscale 与其他 VPN](https://tailscale.com/docs/reference/faq/other-vpns)。

| 观察结果或需求 | Astelume 行为 | 可选协同方式与验证重点 |
| --- | --- | --- |
| 当前资料已有活动 VPN，包括 Tailscale、WireGuard、OpenVPN | `occupied`，阻止 prepare 与建立操作 | 保持现状。用户确认正在使用 Tailscale 后，可在其客户端选择已授权的 [exit node](https://tailscale.com/docs/features/exit-nodes)。检查远控、局域网访问、DNS 和出口变化 |
| 用户希望保留 Tailscale，同时只有 Astelume 的请求走代理 | 不占用 VPN 槽位 | 明确指定经过审核的 `socks5://127.0.0.1:端口` 或 `http://127.0.0.1:端口`，仅供应用网络栈。不可自动发现、自动回退或对 LAN 开放 |
| 正在使用 BYO Remote Host | `remote_active`，阻止切换 | 继续已有连接，或用户先安全结束会话并主动重新检查。断线后按事件游标对账，禁止重复提交审批 |
| 始终开启 VPN、工作资料策略、网络不可见、权限不足、快照不完整 | 发现活动连接或返回 `unknown` 时阻止启动 | 保持系统策略，向资料管理员确认。资料之间不可推导状态，禁止改系统策略和强制断开 |
| 网络可见，无活动 VPN，未注入转发器 | `no_engine`，仅展示检查结果 | 默认交付路径。不请求授权，不创建黑洞隧道 |
| 明确要求测试，转发器已注入，检查为 `clear` | 用户点击后才调用 `VpnService.prepare`，系统同意后再次核验 | 用户仍可拒绝或在系统设置撤权。启动时只为自身包注册一个文档测试地址 |
| 授权中出现 VPN、服务启动前冲突、转发失败、系统撤权 | 拦截、关闭引擎和文件描述符、退出前台 | 不启动替代服务，不自动恢复，不承诺系统会自动重新连接先前 VPN |

Tailscale 的[用户态网络模式](https://tailscale.com/docs/concepts/userspace-networking)描述了支持该模式的 `tailscaled` 进程如何提供 SOCKS5/HTTP 服务。Android 官方客户端不能据此假定存在开放的代理端口。要么使用经独立验证、同设备回环监听且有访问保护的用户态实现，要么继续使用 Tailscale 自身出口。回环端口不能识别调用应用，仍需鉴权和流量范围约束。应用内代理需要单独验证 DNS 解析位置、IPv6、UDP 与连接失败时停止发送。当前 SDK 只给出建议，不修改客户端或打开端口。

## 实现边界

- `VpnRuntime.kt` 同时观察 [TRANSPORT_VPN](https://developer.android.com/reference/android/net/NetworkCapabilities#TRANSPORT_VPN) 的网络回调和启动前可见网络快照。请求移除了默认 `NET_CAPABILITY_NOT_VPN`。遍历包括非默认网络，缺失能力、没有活动网络或观察失败都保守阻止。`getAllNetworks` 在较新系统上已弃用，仅作即时交叉检查，不进行周期枚举。不读安装列表，不凭 VPN 标志断定供应商。用户确认 Tailscale 只改变建议。
- `MainActivity.kt` 的授权入口只响应按钮操作。`VpnPolicy.kt` 与 `packages/core-sdk/src/mobile.ts` 在申请、收到同意、服务建立前分别执行状态检查。`ready` 只能从本次等待授权进入，迟到的结果不能唤醒已停止的会话。`VpnService.prepare` 返回空值仍需重新探测。平台没有跨应用原子“仅在空闲时建立”接口，最终探测和系统切换之间仍有竞态。检测范围仅限应用可见网络，无法证明整机没有 VPN。
- `CompanionVpnService.kt` 由 `BIND_VPN_SERVICE` 保护，禁用 Always-on，返回 `START_NOT_STICKY`。只允许显式就绪状态启动。Android 14+ 的 `systemExempted` 仅适用于符合条件的 VPN，须在目标 ROM 和系统 VPN 设置中验证资格。前台启动失败直接清理。参见 [Android 前台服务类型](https://developer.android.com/develop/background-work/services/fgs/service-types#system-exempted)。
- `PacketEngine` 默认未注入。实验引擎须在连接前成功调用 `protect(fd)`，阻止出口套回隧道。`attach` 必须快速返回，独立工作线程负责转发，失败调用回调。`close` 必须可重复、不中断主线程。服务独占并关闭 TUN 描述符。测试包仅允许本应用，地址 `192.0.2.1/32`，目的 `198.51.100.27/32`，不设默认路由和 DNS。禁止将该测试配置用于真实流量。
- 不在应用包里放管理令牌、设备私钥或长期网关密钥。注入 `remoteInUse` 时应绑定真实远控生命周期，集成状态不明须阻止接管。

## 可重复验证

当前 Node 测试用 `npm test -- packages/core-sdk/tests/mobile.test.ts`。同一份 `app/src/test/resources/vpn-policy.tsv` 的 26 条向量供 TS 与 Kotlin JUnit 使用。Node 还枚举 8 种状态、8 种事件和 4 种阻断条件。源码检查不能替代 Kotlin 编译或 Android 生命周期测试。

后续在隔离测试机导入 `apps/android-companion`，使用 JDK 17、Gradle 8.9 与 Android SDK 35，最低 API 29。工程没有捆绑第三方 Gradle 二进制。配置本机 SDK 及依赖后，从该目录执行 `gradle :app:testDebugUnitTest :app:lintDebug :app:assembleDebug`。版本参考 [AGP 8.7 兼容性](https://developer.android.com/build/releases/agp-8-7-0-release-notes)。

1. 在测试设备分别覆盖 Android 10、12、14/15，检查前台通知、工作资料和旋转重建。记录 OS、系统 VPN 状态、授权对话框次数和应用状态，禁记凭据、完整 IP 或会话正文。
2. 先在无引擎包测试拒绝分支。再注入本地无外发实验转发器，覆盖拒绝授权、重复点击、屏幕重建、同意后撤权、连接失败、重复关闭。只允许人工点击启动。
3. 在专用测试 Tailnet 上观察只读 Remote Host 事件。分别使用普通连接与出口节点，验证点击检查时没有系统授权请求，原 VPN 保持活动、事件序号连续。另测第三方 VPN、非默认 VPN、始终开启、不可见网络。
4. 在授权弹窗期间与建立前切换测试 VPN，验证迟到通知被拒、能识别的冲突不会触发 `establish`。如发生抢占、断开或不可识别的冲突，记录为发布阻断项。
5. 检查停止、系统撤权、任务划除、进程被终止和重启后均无自启、孤立通知或残留测试路由。核实其他应用未经过该隧道。真实转发、后台限制、分发政策和真机共存仍待专门验收。
