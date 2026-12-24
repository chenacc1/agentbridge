# AgentBridge 功能情况说明

> 统计时点：2026-12-15
> 对应版本：桥 `@chenacc/agentbridge` 0.2.29，DSH Desktop 插件 `@chenacc/dsh-agentbridge` 0.4.18
>
> 本文描述当前实现与交付状态，取代 2026-12-07 的 [软件功能与前端执行逻辑](./软件功能与前端执行逻辑.md) 中的过时内容；旧文保留作历史记录。

## 一、结论

**AgentBridge 已经可以日常使用：手机扫码进入电脑上正在跑的某条 Agent 对话，能看流式输出、继续发消息、回答审批与提问、切换模型、停止任务；电脑始终是唯一执行端。**

- 当前覆盖 4 种真实 Agent 入口：Claude Code、Codex、DeepSeek Harness（ACP）、DSH Desktop；另有 Echo 用于自检，ZCode 只提供官方入口跳转。
- 手机端与桌面端共享同一份事件流，不是两套各自猜测的界面。
- 定位仍是单机自用：没有多用户账号、云端中继、日志静态加密；部分能力取决于对应 Agent 的安装状态和公开接口。

**阅读说明：** 第四章的「现状」列只在有前提时写清前提，不逐行重复「已完成」。第五章的 ✔ 表示能力存在，— 表示不存在；带 * 的在表下单独说明。第七章单列仍然缺真实环境验收的部分。

## 二、它解决什么问题，怎么运转

Agent 在电脑上跑，人离开后需要知道进展、批准危险操作或叫停。AgentBridge 让手机继续操作同一条对话，但不在手机上执行 Agent。

系统分三块：

- **手机端**：浏览器里的 H5 控制台，桌面和手机用同一套响应式页面。负责显示、发消息、审批、停止；不保存任何模型凭据。
- **桥**：电脑上的 Node 服务。负责配对、设备、工作区、会话、事件日志和实时推送。其中「会话」（Bridge Session）指桥为电脑上一条 Agent 对话建立的稳定记录；「事件日志」是按顺序记下的消息、工具调用、审批和状态变化。
- **适配器**：每个 Agent 一个，把 Codex、Claude Code、DeepSeek Harness、DSH Desktop 各自的消息格式和审批请求，翻译成桥里同一种事件。

一条消息的路径：

```text
手机浏览器 ──HTTPS / 局域网──> 桥（本机 8787） ──适配器──> 电脑上的 Agent 进程
     ^                             │
     └──────── SSE 事件流 ─────────┘
```

四条固定原则：

1. 电脑是唯一执行端，Agent 凭据和文件访问不离开电脑。
2. 手机和电脑消费同一份事件流，同一轮对话不会各说各话。
3. 能力由 Agent 实际声明：没有审批接口就不显示审批按钮，没有模型目录就不让选模型。
4. 手机只能提交已登记工作区的别名，不能提交任意电脑路径。

## 三、版本、安装与交付

| 包 | 版本 | 用途 |
| --- | --- | --- |
| `@chenacc/agentbridge` | 0.2.29 | 桥、`agentbridge` 命令行、Claude / Codex 技能安装器 |
| `@chenacc/dsh-agentbridge` | 0.4.18 | DSH Desktop 插件，提供 `/phone` 命令 |

- 运行要求：Node.js 22 或更高。
- 最省事的入口：`npx @chenacc/agentbridge`，起桥并打印二维码。
- 长期使用：`npm install -g @chenacc/agentbridge`，再用 `agentbridge phone --agent <agent>`。
- DSH Desktop：插件市场安装，或在 profile 里 `pnpm add @chenacc/dsh-agentbridge@latest`；从仓库装用 `npm run install:dsh-phone`。
- Claude Code / Codex：先安装技能、重启客户端，再在项目会话里输入 `/phone`。安装命令分别是 `agentbridge install-claude-skill --user` 和 `agentbridge install-codex-skill --user`。
- 系统：Windows 有局域网 / Tailscale / ZeroTier / Cloudflare 四个一键启动脚本和安全停止脚本；Linux / macOS 用 `npm start`，远程隧道按 README 的环境变量配置。
- 发布：两个包各自打 tag（`bridge-v*`、`dsh-v*`），由 GitHub Actions 发布到 npm；`npm run verify:release` 检查插件打包。

## 四、功能清单

### 4.1 接入、登录与安全

| 能力 | 现状 |
| --- | --- |
| 一次性二维码 | 默认 5 分钟有效、只能换一次设备凭据；二维码在本机生成。有效期可用 `AGENTBRIDGE_PAIRING_TTL_MS` 调整 |
| 设备登录 | 设备 cookie 闲置 30 天后过期（HttpOnly、SameSite=Strict），使用中自动续期；设备 token 只存 SHA-256 摘要 |
| 固定回访入口 | 配对后收藏手机页根地址即可回来；按设备记住最近一条会话；桌面端可打印固定入口二维码 |
| 公网访问密钥 | 走公网隧道时强制开启。扫码链接已带 `?key=`，换 90 天 cookie；密钥保存在本机文件，同一数据目录下重启、换端口、换隧道地址都不变 |
| 设备管理 | 桌面端可查看已配对设备并撤销；撤销后该设备 cookie 立即失效 |
| 防误用 | 修改型请求检查同源；命令带 `commandId` 幂等去重；本机管理接口只监听 `127.0.0.1` 管理端口（默认 8788，与公网入口分离）；DSH 通道用一次性 token |
| 凭据隔离 | 模型凭据、Agent 子进程、文件都只在电脑上；手机上没有任何供应商密钥 |

### 4.2 工作区与会话

| 能力 | 现状 |
| --- | --- |
| 工作区登记 | 本机路径按「别名=绝对路径」登记并持久化，默认把启动目录登记为 `workspace`；手机只看到别名 |
| 会话目录 | 桥为每条对话建稳定记录，重启后先显示 offline，发送消息时按需恢复 |
| 新建与接续 | 新建、附着、恢复都由适配器能力决定。Codex、Claude Code、DeepSeek Harness 可在桥里新建；DSH Desktop 主要在桌面已有会话上执行 `/phone` 附着，新建需要桌面端伴生通道在线 |
| 历史发现 | 只有 Codex 支持「同步历史」（走 app-server 的历史接口按目录读取）；其余 Agent 只能恢复已知会话 ID 或附着已有会话 |
| 历史与搜索 | 会话历史分页加载，可继续加载更早；抽屉先做本地过滤，输入 2 个字符以上触发服务端全文搜索（消息正文与工具命令），按会话限额、按字节预算截断 |
| 会话状态 | 会话头部显示 Agent、项目、状态、模型、轮次与工具次数、错误原因；失败会明确显示原因，不把失败报成「已完成」 |

### 4.3 对话与输入

| 能力 | 现状 |
| --- | --- |
| 流式回复 | 桥用 SSE 推送，增量约 120ms 合并一次；断线按事件游标补发，重复片段按 offset 去重 |
| 内容显示 | 安全 Markdown：标题、列表、强调、引用、行内代码、代码块（语法高亮）、表格、公式（KaTeX）；原始 HTML 与链接语法不转成可执行内容 |
| 工具活动 | 每次工具调用一行时间线，可复制命令；超过 240 字符的输出默认折叠，可展开看完整内容 |
| 附件 | 图片 / 文件随下一条消息发出：单文件 8 MB、每条消息最多 6 个、全库 400 个、每会话 60 个。图片不超过 5 MB 时内联给 Claude / ACP，其余以本机路径交给 Agent |
| 语音输入 | 浏览器支持语音识别时才显示麦克风；多数微信内置浏览器不支持，此时按钮不出现，不放一个点了没反应的按钮 |
| 消息排队 | Agent 忙时仍可发送，最多排 5 条，当前回合结束自动发出，可撤回；第 6 条明确报错 |
| 输入控制权 | 同一会话同一时刻只有一个控制设备；发送、审批、停止、改模型都要在租约内，可显式接管。租约 5 分钟，使用中自动续 |
| 停止 | 手机端两次点击（5 秒内）确认，服务端复核；发送不出去或 Agent 20 秒没有回声时本地收尾并解锁；回合发出后 60 秒毫无进展则判定 Agent 没接单并释放输入 |
| 用量 | 会话头部显示轮次与工具次数；token 只在 Agent 真实上报时显示，不估算 |

### 4.4 审批、提问、权限与模型

| 能力 | 现状 |
| --- | --- |
| 审批卡片 | 当 Agent 要求确认时出现，提供「仅本次批准 / 拒绝」。审批绑定具体动作、只生效一次；重复回答返回「已处理」，没有控制权或审批已结束会被拒绝 |
| 提问卡片 | 支持 Claude 的 AskUserQuestion、Codex 的 requestUserInput、ACP 的 elicitation 和 DSH 的提问；选项、单选多选、自填都会校验 |
| 限时自动放行 | 5 / 10 / 30 分钟档位，最长 30 分钟；可选全部工具或指定工具；需要控制权；到期自动失效；命中时卡片自动变为已处理，处理失败会说明原因 |
| 手机代批 | **仅 DSH Desktop**。默认关闭，审批留在电脑上回答；手机需先接管输入，点「手机代批」打开后才由手机回答。通道重建后回到关闭 |
| 权限预设 | **仅 DSH Desktop**：手机可查看并切换当前会话的权限预设（同时决定沙箱范围和审批策略），服务端会再校验 |
| 模型切换 | 选项只能来自 Agent 上报的目录，不能手填；回合运行中不能切。Codex 和 DSH Desktop 支持模型与推理档位，目录很长时支持搜索；Claude 只在 CC Switch 当前厂商为 Kimi 时提供三档白名单；DeepSeek Harness 不提供模型切换 |

### 4.5 远程接入、通知与运维

| 能力 | 现状 |
| --- | --- |
| 远程路径 | 按「命名隧道 → Funnel → Cloudflare 临时隧道 → Tailscale → ZeroTier → 局域网」顺序尝试，成功即停；可用 `AGENTBRIDGE_REMOTE` 指定只走某一条；`/api/health` 报出当前路径与对外地址 |
| cloudflared | 缺失时自动下载到 `~/.agentbridge/bin`，下载后先验版本；失败则退回局域网并在日志逐条说明原因 |
| 地址变化通知 | 隧道重建换了域名时，通过已配置的通知渠道告诉已配对设备 |
| DSH 插件 | 启动时自动起桥、自动开隧道；`/phone` 精确绑定屏幕上的会话，并把二维码图片发进当前对话；桥重启后通道自动重新登记；插件版本落后时手机提示「桌面端集成是旧版」 |
| 通知推送 | 审批、提问、回合完成、回合失败、会话失败、地址变化、测试报文。格式支持通用 JSON、企业微信、Telegram、ServerChan、PushPlus；同一会话同类型 15 秒去重；不转发流式增量；手机上可静音；通知链接默认不带访问密钥 |
| 桌面端管理 | 本机页面可查看设备、显示固定入口二维码、轮换一次性配对码、发送通知测试、安全停止桥；其中管理接口只监听 `127.0.0.1` 管理端口（默认 8788），插件重启桥还需要自己的一次性 token |
| 一键脚本与日志 | Windows 四个启动脚本、安全停止脚本、快捷方式安装脚本；日志在 `.agentbridge/logs` |
| 发布与自检 | 语法检查、单元与集成测试、插件打包验收、真实隧道验收、12 个无头浏览器界面验收脚本 |

### 4.6 稳定性与自愈

- 手机页面每 20 秒收到心跳；连接断了自动重连，连续 60 秒无事件也会主动重连；页面从后台回到前台会补拉最近历史并合并，重复事件按 id 去重。
- SSE 用 `Last-Event-ID` 断点续传；新页面只回放最近 500 条，更早的内容由历史接口翻页读取。
- 回合与停止都有看门狗：回合 60 秒无任何进展就报「Agent 没有开始执行」并释放输入；停止 20 秒无回声就本地收尾，保证手机不会永远卡在「执行中」。
- DSH Desktop 通道每 45 秒没心跳就判离线，不再把命令塞进死通道；桥重启导致通道失效时，插件自动重新登记（1 秒起步、逐步退避到 30 秒，最多 6 次），不重新发配对码，也不抢占手机的控制权。
- Claude 首包 30 秒超时、人工交互 5 分钟超时；DeepSeek Harness 的长回合不再被 30 秒请求超时误杀。
- 事件日志若留下半行或损坏行，启动时跳过并从最后一条完整事件续号，不会因此起不来。
- 静态资源按内容哈希缓存：JS、CSS、背景图长缓存，`index.html` 不缓存，改完代码刷新即生效。

## 五、各 Agent 对照

| Agent | 连接方式 | 新建会话 | 找回旧会话 | 流式 / 停止 | 审批 / 提问 | 模型 / 推理 | 权限预设 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Echo Demo | 进程内 | ✔ | — | ✔ / ✔ | — / — | — | — |
| Codex | `codex app-server --stdio` | ✔ | ✔（可历史发现） | ✔ / ✔ | ✔ / ✔ | 模型 + 推理档位 | — |
| Claude Code | `claude --print --input-format stream-json` | ✔ | ✔（需已知会话 ID） | ✔ / ✔ | ✔ / ✔ | 模型（CC Switch Kimi 白名单） | — |
| DeepSeek Harness | `dsh --profile acp` | ✔ | ✔（session/resume） | ✔\* / ✔ | ✔ / ✔ | — | — |
| DSH Desktop | 桌面伴生通道 + `/phone` | 需桌面在线 | ✔（只能在桌面已有会话上附着） | ✔ / ✔ | ✔ / ✔ | 模型 + 推理档位 | ✔ |
| ZCode | 官方 Remote Control / Bot Channel 跳转 | — | — | — / — | — / — | — | — |

\* DeepSeek Harness 的流式取决于 ACP 运行时是否发增量；有的版本只发最终文本，手机就按整段显示，不伪造逐字输出。

各 Agent 的关键说明：

- **Claude Code**：`/phone` 用官方 `${CLAUDE_SESSION_ID}` 精确绑定当前对话；接管期间原终端要保持空闲，避免两个进程写同一会话。适配器用 `--permission-mode manual --permission-prompts host` 启动，把需要人工确认的工具调用交给手机。模型切换只在 CC Switch 当前厂商是 Kimi 时可用。
- **Codex**：`/phone` 默认在同一项目目录新建会话（Codex 不对外提供当前线程 ID）；已知 thread ID 时用 `agentbridge phone --agent codex --session <thread-id>` 精确附加。会话以 `on-request` 审批策略和 `workspace-write` 沙箱启动，只有超出沙箱等需要批准的操作才会弹卡。
- **DeepSeek Harness**：没有 `/phone` 技能，直接用 `agentbridge phone --agent deepseek-harness`；走官方 ACP profile。图片以 prompt 块发送，其他附件以本机路径交给 Agent。
- **DSH Desktop**：唯一能精确附着「屏幕上那条会话」的入口，也只有它支持手机代批与权限预设。`/phone` 二维码会直接出现在对话里。更新插件后需要重启 DSH Desktop 再重跑 `/phone`。
- **ZCode**：只展示官方 Remote Control / Bot Channel 说明并跳转，不伪装会话接口，不代管。
- **Echo**：不接触任何 AI 工具，只验证「手机 ↔ 桥 ↔ 会话」链路和断线补拉，不产生审批，也不能选模型。

## 六、一轮对话的执行顺序

1. **配对**：电脑上的 Agent 执行 `/phone` 或用户运行 `agentbridge phone --agent ...`，桥登记工作区、建会话、出一次性二维码；手机扫码后拿到设备 cookie，选中那条会话。
2. **发消息**：手机提交正文、附件和 `commandId`。桥检查控制权；会话离线就先恢复；Agent 正在跑就进入队列。写入用户消息和 `turn.started` 后交给适配器。
3. **执行**：Agent 进程产生增量文本、工具调用或审批请求；适配器翻成统一事件，桥先写事件日志再通过 SSE 发给手机。
4. **需要人**：审批或提问到达手机；用户回答后按同一个 id 回给 Agent，卡片标记为已处理。自动放行和手机代批都在这条路径上生效。
5. **收尾**：Agent 结束（完成、失败或取消）后释放运行状态，队列里的下一条自动发出，并按配置推送通知。
6. **异常**：断线用游标补发；没有回复由看门狗收尾；通道失效自动重连；服务重启后会话回到 offline，下一条消息再恢复。

**手机页面打开顺序：** 从地址栏读取访问密钥（如有）并换取 cookie → 交换一次性配对码（如有）→ 拉取状态 → 恢复会话（优先二维码指定的会话，其次 URL 参数，其次该设备上次的会话）→ 渲染界面 → 建立 SSE。访问密钥或配对失败时停在对应页面，不进入半截控制台。桌面端用同一页面，在本机额外显示当前配对码、设备列表、通知设置与集成版本。

## 七、验证情况

**仓库里的验证入口：**

| 命令 | 覆盖内容 |
| --- | --- |
| `npm run check` | 服务端、前端、脚本、插件的语法检查 |
| `npm test` | 单元与集成测试：配对、幂等、控制租约、事件日志、适配器映射、审批、排队、通知、安装等，44 个测试文件 |
| `verify:mobile` / `verify:navigation` / `verify:blocks` / `verify:scrim` / `verify:models` / `verify:notify` / `verify:attach` / `verify:features` / `verify:quicknav` / `verify:questions` / `verify:responsive` / `verify:guide` | 12 个真实浏览器界面验证，需要 Chrome 或 Edge |
| `verify:release` | 插件打包与可安装性验收 |
| `verify:remote` | 真实 Cloudflare 隧道端到端，需要网络与 cloudflared |

**已有的记录：**

- 2026-12-07 功能审查：未发现阻断级问题，发现 4 个重要问题、5 个建议、4 个优化；审查覆盖手机端、桥、适配器、网络通道四块。
- 2026-12-08 修复记录：4 个重要问题与 7 项建议 / 优化已完成；全量单测 298/298 通过，测试进程正常退出。保留 2 项渲染与写盘优化未做（见第八节）。
- 2026-12-06 至 2026-12-11 的提交以模型选择器、`/phone` 二维码和隧道地址识别修复为主；本次写文档时 `npm run check` 通过。

**仍待真实环境验收：**

- 在真实手机和真实 tailnet / ZeroTier 网络上验证扫码、发消息、收流；当前只能确认代码路径与本地测试。
- 每个真实 Agent 的长任务、真实审批、真实模型切换，都依赖本机已安装并登录对应工具；自动化测试主要用模拟进程验证协议，具体账号环境仍需现场确认。
- DSH Desktop 的「手机代批」需要真实的「手机接管 + 审批由手机回答，桌面不再等待」现场验收；升级插件后要重启桌面并重跑 `/phone`。
- 部分平台组合（例如某些微信内置浏览器）会挂起后台页面或禁用语音识别，这些属于浏览器限制，已做对应降级，但仍需按手机型号验证。

## 八、已知限制与未做

1. **单机自用定位**：没有多用户账号与权限体系、没有云端中继、没有日志静态加密、重启后不恢复正在运行的 Agent 子进程（会话回到 offline，下一条消息再恢复）。
2. **事件日志会持续增长**：历史读取按会话扫描日志，长期使用、日志很大时翻历史会变慢；按会话分片或定期归档还没有做。
3. **两项已知的性能优化未做**：转写全量重建（长会话流式时有开销）与会话目录写盘去抖（关键事件会全量写盘）；都属于优化，不影响功能。
4. **模型与权限的边界**：模型只能从 Agent 上报的目录里选；DeepSeek Harness 不支持选模型；只有 DSH Desktop 能切换权限预设；手机代批默认关闭，通道重建后回到关闭。
5. **接入方式的边界**：Codex 的 `/phone` 默认新建会话；Claude Code `/phone` 接管时原终端需保持空闲；DSH Desktop 必须先有桌面会话；`/phone` 的精确绑定依赖客户端提供的会话标识。
6. **协议边界**：未识别的反向请求会被明确拒绝而不是悬挂（例如 Codex 的 MCP elicitation）；ACP 流式取决于运行时是否发送增量；没有原生 iOS / Android 客户端，手机入口是浏览器 H5 与微信内置浏览器。
7. **平台差异**：一键启动、快捷方式等 Windows 脚本只适用于 Windows；其他系统走 `npm start`。

## 九、常用命令速查

```powershell
# 起桥并打印二维码（最省事）
npx @chenacc/agentbridge

# 长期安装 + 针对某个 Agent 配对
npm install -g @chenacc/agentbridge
agentbridge phone --agent claude
agentbridge phone --agent codex --session <thread-id>
agentbridge phone --agent deepseek-harness

# 给 Claude Code / Codex 安装 /phone 技能（装完重启客户端）
agentbridge install-claude-skill --user
agentbridge install-codex-skill --user

# 从仓库跑、安装 DSH Desktop 插件
npm start
npm run install:dsh-phone

# 验证
npm run check
npm test
npm run verify:release
npm run verify:remote
```

在 Claude Code、Codex Desktop、DSH Desktop 里安装并重启后，在项目会话中输入 `/phone` 即可。

## 十、相关文档与代码入口

**文档：**

| 文档 | 内容 |
| --- | --- |
| [README](../README.md) | 安装、远程网络、访问密钥、手机端稳定性、发布 |
| [CONTEXT](../CONTEXT.md) | 统一术语：Host、Workspace、Provider、Bridge Session、控制租约等 |
| [架构说明](./architecture/wechat-multi-agent-remote-control.md) | 为什么这样分层、审批与断线重放的设计取向 |
| [功能审查](./reviews/2026-12-07-AgentBridge-功能审查.md) | 2026-12-07 的审查结果与 2026-12-08 修复记录 |
| [安装验收清单](./verify-plugin-install.md) | 从安装到端到端验收的步骤 |
| [发布流程](./PUBLISHING.md)、[发版说明](./RELEASING.md) | 插件市场与 npm 发版 |

**代码入口：**

| 文件 | 职责 |
| --- | --- |
| `src/server.js` | HTTP / SSE 接口、鉴权、二维码、本机管理接口 |
| `src/session-manager.js` | 会话状态机、控制租约、排队、审批、自动放行、看门狗 |
| `src/event-store.js` | 事件日志、断线回放、历史分页、全文搜索 |
| `src/adapters/` | Codex、Claude Code、DeepSeek Harness、DSH Desktop、Echo、ZCode |
| `src/remote.js`、`src/tunnel.js` | 远程路径选择、Cloudflare / Tailscale / ZeroTier / cloudflared |
| `src/notifier.js` | 审批、提问、回合结果等推送 |
| `public/app.js`、`public/transcript.js` | 手机会话界面与事件渲染 |
| `integrations/dsh-phone/lib/index.js` | DSH Desktop 插件、`/phone`、审批与提问通道 |
| `scripts/` | 启动、停止、安装与各条验证脚本 |

## 附：本次核实记录（2026-12-15，仅涉及写作时的本机状态）

- `npm run check` 通过。
- 本机管理地址 `http://127.0.0.1:8788/api/health`（或公网入口 8787）返回 `ok: true`，有桥在运行。
- 当前 desktop profile 中的桥与插件版本与仓库一致（0.2.29 / 0.4.18）。
- 本次没有重跑全量单测；最近一次有记录的全量结果是 2026-12-08 的 298/298，当前测试文件仍为 44 个、共 298 个顶层测试。
