# Windows 网络中心

默认不启动内核、不修改 Windows 代理，也不发起出口探测。桌面端可先让指定应用访问本地混合端口，再决定是否接管当前用户的系统代理。Web 和 PWA 可管理 Xboard 套餐、编辑两跳模板、切换查看并导出脱敏的 mihomo YAML 或 sing-box JSON，浏览器实际网络路径服从浏览器和操作系统设置。

## 从统一账户同步订阅

在「网络中心」点「打开账户网络中心」，在自己的账户下生成一次性同步码。桌面工作台收到唤起请求后会等待确认。浏览器未能唤起应用时，也可以在桌面网络中心粘贴完整短码。请先核对来源。短码在生成后 120 秒内有效，服务端只允许兑换一次。忽略陌生请求，勿把同步码、订阅链接或登录凭据发给他人。

确认后，桌面端直接与统一账户服务交换订阅。通过校验后替换本机 Xboard 授权，并在支持本地内核的平台更新候选节点。签名地址和独立授权仅保存在系统密钥链。若只收到订阅地址，显示的是最近一次同步时的套餐摘要。更新候选节点失败时可以单独点「同步 Xboard 节点」。遇到结果不明的提示，先检查「读取已授权套餐」，需要重新交换时再生成新码。

## 配置第一条链

1. 完成上面的统一账户同步，或在「资产与密钥」或「网络中心」配置 Xboard 的 HTTPS 根站点和独立授权值。手动授权后，在「节点订阅」同步。客户端只接受同源订阅，Astelume 官方站点还可使用 `sub.astelume.cc.cd`。跨站订阅需用户自行核对并单独导入。清除 Xboard 授权后可另行清空候选列表。停止内核会释放内存中的运行配置。
2. 也可单独输入公开 HTTPS 订阅地址。仅支持 443 端口，拒绝凭据型 URL 用户信息、重定向、本机、私网及特殊用途 IP。订阅 URL 可能含短期签名，仅本次拉取使用。请勿将链接粘进工单或聊天。Xboard 账户授权头不会转发给订阅源。
3. 选择一个前置节点，再填写自己的 SOCKS5 或 HTTP 出口。账号和密码须成对填写或一并留空。保存到独立密钥链后页面只显示协议、主机、端口和认证状态。切换或删除落地前先停止内核。
4. 在「代理内核」明确选择 mihomo 或 sing-box。从可信渠道取得对应的 Windows 可执行文件和 SHA-256，填入预期摘要，再通过系统文件选择器导入。校验成功后才运行 `mihomo -v` 或 `sing-box version`。摘要只能验证与所给指纹一致，请独立核对发布方、程序来源与版本，尤其是在管理员上下文运行前。客户端不会自动下载内核。
5. 指定 1024 至 65535 的空闲本地端口，点击「验证并启动」。应用先检查 TCP 和 UDP 端口，再验证受控配置。启动成功后，指定应用可连接 `127.0.0.1` 上的混合端口。切换前置后选择「校验并热重载」。更换监听端口或内核、变更 TUN 路由前，必须停止并确认系统代理与 TUN 租约已解除。校验失败、运行异常、重载失败和启动恢复均不得切换到另一内核。

前置与落地仅接受公开域名或公网 IPv4，启动前解析并固定连接地址。订阅支持含 `proxies` 的 Clash YAML、JSON 或直接节点数组，最大 1 MiB，最多 512 项。可解析 VLESS、VMess、Trojan、Shadowsocks、Hysteria2、TUIC、SOCKS5 和 HTTP 的受限字段。Base64 URI 集合、脚本、任意插件、外部规则、证书跳过、控制器和 DNS 覆盖均不作为运行配置。校验报告按节点序号和固定原因列出拒绝或剥离项。更新候选列表不会自动重载已启动的内核。

## 路由和运行边界

| 用途 | 原生出站 |
| --- | --- |
| `gateway-inference` | 主工作台默认直连，可切至托管代理或固定当前落地 ID。本次启动有效。固定落地不匹配或内核停止时请求失败。快速提问只直连 |
| `gateway-account` | 账号、报价、账本等始终直连 |
| `subscription` | Xboard 与外部订阅直连，检查解析结果后固定目标地址 |
| `core-update` | 仅导入本机文件，保留直连策略 |
| `payment` | 在系统浏览器打开套餐站点，由站点处理订单 |
| `remote-control` | 直连自有主机，独立于托管代理 |
| `workspace-sync` | 只允许独立 HTTPS 直连，Bearer 仅留本次会话，禁止重定向，见[加密同步协议](E2EE-SYNC.md) |
| `diagnostic` | 网关探针、MCP 单项检测直连。出口面板显式对比直连与运行中的托管代理 |

直连指客户端不主动选用托管代理。系统路由、TUN、上游 VPN 或 Web 浏览器代理仍可能影响实际出口，请勿把远控或同步端点加入 TUN 目标。异步任务也使用 `gateway-inference`，切换网关或账号后不能用新凭据继续查询旧任务。

## 双内核运行和热重载

两套本地安装清单 `installed.json`（兼容原 mihomo）与 `sing-box-installed.json` 独立校验。`selected-core.json` 持久化显式选择。旧版只有 mihomo 清单时保留原选择。已装第二内核却丢失选择记录、记录损坏或选中内核摘要不匹配时，必须重新确认或修复。安装校验、受控配置检查、启动都核对相应程序。重新导入时，只有已校验的文件、所选内核和原安装清单中的 SHA-256 全部匹配，才允许原子替换损坏的托管副本。无法确认归属的同名文件保持原样。程序在 Windows Job Object 内运行，配置从标准输入传递，不为口令生成配置文件。日志丢弃内核原始输出。

落地节点通过 [mihomo 的 dialer-proxy](https://wiki.metacubex.one/config/proxies/dialer-proxy/) 或 sing-box 的 `detour` 引用前置 ID。受控路由只将接入端口的 TCP 请求交给该链，UDP 转发被拒绝。部分前置协议自身使用 UDP，前置到落地的链路仍需支持 TCP。HTTP 和 SOCKS5 落地认证没有额外的端到端加密保证，请确保前置和出口可信。系统代理不会强制所有应用使用该端口，也不接管系统 DNS、IPv6 或 TUN。导出的 YAML 和 JSON 仅用于核对拓扑和字段，省略口令及私有传输参数，不能当作已验证的完整订阅。

sing-box 配置只生成回环 `mixed` 入站、固定公网 IPv4 的前置出站和经前置拨号的落地出站。禁止重复 ID、循环引用和解析后两跳指向同一端点。保留 TLS 服务器名与允许的传输字段，任何混入本机或特殊地址的解析都将被拒绝。依据 [sing-box 路由规则](https://github.com/SagerNet/sing-box/blob/v1.12.0/docs/configuration/route/rule.md)，传输层使用 `network: "udp"` 与 `action: "reject"`，`protocol` 用于应用协议。支持该字段的出站指定 `network: "tcp"`，[HTTP CONNECT](https://github.com/SagerNet/sing-box/blob/v1.12.0/option/simple.go#L19-L40) 省略此字段。DNS 使用 `ipv4_only` 并拒绝 `ip_version: 6`，不向内核传入未知的顶层 `ipv6` 字段。

mihomo 启动与校验通过 [mihomo 标准输入](https://github.com/MetaCubeX/mihomo/blob/Meta/main.go) 传输配置，受控 [配置重载接口](https://wiki.metacubex.one/api/) 绑定带随机认证的回环端口。客户端核对监听 PID，丢弃内核日志，在内存中保存上一次可用配置。重载失败时回退，再失败则停止内核并尝试安全解除系统代理。

sing-box 先执行 `check -c stdin`，通过后才执行 [`run -c stdin`](https://github.com/SagerNet/sing-box/blob/v1.12.0/cmd/sing-box/cmd_run.go)。[上游的 Clash 兼容接口](https://github.com/SagerNet/sing-box/blob/v1.12.0/experimental/clashapi/configs.go#L66-L68)不能证明配置已重新加载。客户端保持固定的 TCP 回环入口，将新子进程置于另一个私有回环端口，核对监听 PID 和就绪状态后才切换转发目标。成功后关闭旧进程，已有连接可能需要重连。预检或候选启动失败保留旧实例，恢复失败时停机并恢复托管。TUN 模式需要停机后重新确认，禁止并行创建两个同名设备。

## 受控 TUN 与特权能力

主窗口调用 `astelume_network_capabilities`，平台桥把 `windowsTun`、`macosNetworkExtension`、`linuxNetAdmin` 映射为 `state`、`guidance`、`conflicts` 和 `destinations`。下列状态只描述相应模式。外部程序或驱动版本仍需在启动时校验。

| 状态 | 含义与操作 |
| --- | --- |
| `unsupported` | Web/PWA 或非对应系统，不显示可执行的接管操作 |
| `not_installed` | 未检测到 Wintun 内核驱动服务，或平台扩展、专用服务未随包安装 |
| `permission_required` | Windows 当前令牌未提升或 Linux 缺少有效能力，必须由用户核对并处理 |
| `available` | Windows 驱动和权限预检通过，无冲突，仍须校验内核、链路及具体地址 |
| `running` | 当前进程、租约、网卡、路由和系统代理互斥条件均已核实 |
| `degraded` | 探测失败、第三方冲突、租约待恢复或运行前提变化，拒绝新接管 |

- Windows 读取 `TokenElevation`、Wintun 服务类型、`GetAdaptersAddresses` 和 [IPv4 路由表](https://learn.microsoft.com/en-us/windows/win32/api/netioapi/nf-netioapi-getipforwardtable2)。不会发起 UAC、安装驱动或停止其他服务。管理员启动会把所选程序置于更高权限，请先核验官方来源和摘要。TUN 要求内核支持关闭自动路由与 DNS 接管，包括 [sing-box TUN 的 `dns_mode`](https://sing-box.sagernet.org/configuration/inbound/tun/)（1.14 起）或 [mihomo 的 `dns-mode`](https://wiki.metacubex.one/config/inbound/tun/#dns-mode)。版本不兼容时应停用 TUN。
- macOS 需要独立签名的 [Network Extension Packet Tunnel Provider](https://developer.apple.com/documentation/networkextension/packet-tunnel-provider)、系统批准和 VPN 授权。本包未内置扩展，报告 `not_installed`。
- Linux 读取 `/proc/self/status` 的 `CapEff` [第 12 位](https://github.com/torvalds/linux/blob/master/include/uapi/linux/capability.h)。不可读取时报 `degraded`。即使当前进程有 `CAP_NET_ADMIN`，专用服务尚未安装，后续仍需限制服务权限并核对 `/dev/net/tun`。不要给整个 GUI 提权。

### 安全启停与强杀恢复

1. 先停内核并解除系统代理，保留现有远控通道。检测到 Tailscale 名称、`100.64.0.0/10`、WireGuard、OpenVPN、TAP、其他 TUN/Wintun、分流路由或地址重叠时默认阻止。优先改用回环混合端口，保留 Tailscale 网段与 Remote Host。排除目标不代表可以越过冲突检查。
2. 只输入 1 至 32 个唯一公网 IPv4。明确确认后为每个目标添加一条临时 `/32` 路由，**影响同机所有应用**。目标 UDP 会被拒绝，IPv6、默认路由与系统 DNS 保持原有策略。既有更具体路由、系统 DNS、两跳固定地址和非公网地址不可选。无全局接管、DNS 防泄漏或应用级隔离承诺。
3. `network/tun-lease.json` 在启动前保存随机接口名、目标、时间和随机跃点值，用独立域 `astelume.tun.v1` 和本机密钥认证。内核创建地址为 `198.18.0.1/30` 的临时接口，客户端重新核对权限及代理版本，补记 PID、启动时间和 LUID，再逐条[写入临时路由](https://learn.microsoft.com/en-us/windows/win32/api/netioapi/nf-netioapi-createipforwardentry2)，全部读回后才标记运行。任一步失败都停止并尝试回收。
4. 持续检查子进程、租约、网卡、DNS 和路由，异常、停止或退出时回收。主程序被强杀后 Job Object 关闭子进程，下次启动自动复核签名租约。所有权匹配才[删除对应路由](https://learn.microsoft.com/en-us/windows/win32/api/netioapi/nf-netioapi-deleteipforwardentry2)并清理本次临时地址。不会强删第三方网卡。签名失败、权限不足、接口换名、LUID 复用或路由被改写时保留记录并提示恢复，核对后在原权限下重试「紧急恢复系统网络」。进程未重启或归属不明时不能承诺立即清理。

自动化验证使用注入的 `Probe`、注册表替身、离线子进程和回环。未对真实系统代理、网卡、路由和第三方正式内核执行接管验收。

## 所有权与故障处理

- 「启用系统代理」仅影响当前用户。已有代理时需手动确认接管，PAC 或不能安全保存的字段会阻止写入。接管前将原始 ProxyEnable、ProxyServer、ProxyOverride、托管端点、监听进程 PID、监听启动时间和过渡阶段写入应用本地目录的 `network/proxy-lease.json`，用独立系统密钥认证。sing-box 的公用回环端口由桌面进程持有，租约保留该进程身份，界面显示的后端 PID 可随重载变化。每一步都读回核对，并发送 [WinINet 刷新通知](https://learn.microsoft.com/en-us/windows/win32/wininet/option-flags)。
- 正常停用、退出、内核崩溃和应用下次启动时，都先核对当前设置与本机记录。管理进程强杀后，Windows 作业对象关闭子进程。原始代理在**下次启动**时恢复，重启前可能暂时无法联网。不要删除快照或凭据服务。
- 点击「紧急恢复系统网络」会丢弃未完成的同步结果并尝试恢复。仅恢复仍符合托管记录的设置。若用户或其他应用已经修改代理，选择「保留外部设置并解除」可清除托管记录。若只改过例外列表且仍指向托管端点，可核对后选择「停用冲突的本机端点」，仅将 ProxyEnable 置为关闭，保留地址和例外。未知记录、PAC、认证失败或非常规多协议地址请在 Windows「网络和 Internet → 代理」中手动核对。
- `network/recovery.jsonl` 记录时间和事件名称，排障时优先核对最近恢复、冲突或写入失败事件。日志不收集内核原始输出、订阅地址和账号密码。

## 出口诊断

点击检测后才会向 ipwho.is、api6.ipify.org、Google DNS 和所选 AI 站点发出请求，对方可以看到对应出口 IP。站点检测只发往根路径的 HEAD 请求，不调用推理接口。首包估时计至收到响应头，4xx 同样可以证明 HTTP 站点可达。地区和组织取自服务返回值，DoH 的 A 记录仅代表本次查询。相同 IPv6 出口提示可能绕行，未测得表示未知。结果带时间戳，仅用于判断当时的网络状态。
