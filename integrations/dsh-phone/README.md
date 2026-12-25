# @chenacc/dsh-agentbridge

[![npm version](https://img.shields.io/npm/v/@chenacc/dsh-agentbridge?color=2f6f7e)](https://www.npmjs.com/package/@chenacc/dsh-agentbridge)
[![license](https://img.shields.io/badge/license-noncommercial%20%7C%20commercial%20on%20request-orange)](./LICENSE)
[![stars](https://img.shields.io/github/stars/chenacc1/agentbridge?style=social)](https://github.com/chenacc1/agentbridge/stargazers)

AgentBridge 的 DSH Desktop 集成插件。在某个项目会话里执行 `/phone`，把**屏幕上那一条** live Agent 会话接到手机控制台：手机扫码后可以发消息、审批、切换模型、停止任务，桌面与手机看到同一份事件流。

| 手机端：对话 | 手机端：会话抽屉 |
|---|---|
| <img src="./assets/phone-conversation.png" alt="手机端对话：接管 DSH Desktop 当前会话" width="280" /> | <img src="./assets/phone-agents.png" alt="手机端会话抽屉：按 Agent、项目、会话导航" width="280" /> |

![桌面端控制台：左侧是 Agent / 项目 / 会话三级导航，右侧是同一段对话与工具活动](./assets/desktop-console.png)

一条命令装进当前 profile：

```powershell
cd "$env:USERPROFILE\.dsh\profiles\desktop"; pnpm add @chenacc/dsh-agentbridge@latest
```

重启 DSH Desktop，在项目会话里输入 `/phone`——二维码默认就是公网地址，手机用流量也能打开。

- 精确绑定当前会话：会话 ID、项目目录、provider / 模型都取自真实会话，不是新建一个"类似的"会话。
- 电脑始终是唯一执行端：凭据和文件访问留在本机，手机只下发命令。

> 觉得有用就给主仓库点个 star：[chenacc1/agentbridge](https://github.com/chenacc1/agentbridge) —— 不影响任何功能。

## 前置条件（重要）

这个插件**只是一个桥接层**，真正的服务端是本机运行的 AgentBridge 桥（默认 `http://127.0.0.1:8787`）。

从 0.2.0 起，桥作为依赖随插件一起安装，**DSH Desktop 启动时插件会自己在后台把桥拉起来**，所以正常情况下你什么都不用敲，重启桌面后直接 `/phone` 就行。

从 0.3.0 起，插件默认还会**自动开一条 Cloudflare 隧道**，把桥映射成一个公网 https 地址——手机用流量、在外地都能扫码打开，不必和电脑连同一个 Wi-Fi。

## Tailscale Funnel 首次配置

从 0.5.2 起，`/phone` 会先探测当前可以选择的手机访问方式，再弹出选择卡片；确认后自动启动对应方式，并打开本机管理页 `http://127.0.0.1:8788`。每个 DSH 进程只自动打开一次管理页；之后需要时手动打开该地址。

如果电脑装了 Tailscale 但还没有开启 Funnel，选择卡片会显示 **Tailscale Funnel（需先开启）**。选中它不会立刻切换，而是返回下面的配置步骤：

1. 确认 Tailscale 已登录并在线（Windows 上保持 Tailscale 桌面客户端打开；如果 `tailscale status` 显示 `NoState`，先启动 `tailscale-ipn.exe` 或打开 Tailscale 客户端），MagicDNS 和 HTTPS Certificates 已开启。
2. 在 Tailscale 管理台打开 **Access controls → Funnel → Add Funnel to policy**，或直接执行第 3 步，在浏览器弹出的授权页里批准。
3. 以管理员身份打开 PowerShell，执行：
   ```powershell
   & "C:\Program Files\Tailscale\tailscale.exe" funnel --bg --https=443 http://127.0.0.1:8787
   ```
4. 运行 `tailscale funnel status`，确认出现 `Funnel on`。
5. 回到 DSH 重新输入 `/phone`，选择 **Tailscale Funnel（固定公网地址）**。

目标必须是 `8787`（公网端口），不是 `8788`（管理端口）。手动执行 Funnel 命令后，当前 Bridge 会立即通过 Funnel 可达；建议马上回到 `/phone` 选择 Funnel，让插件重启 Bridge 并启用访问密钥门禁。

这一步需要一个叫 `cloudflared` 的小工具（Cloudflare 官方客户端）。**你不用管它**：插件会先在本机找，找不到就自己从 Cloudflare 官方的 GitHub Releases 下载一份到 `~\.agentbridge\bin\cloudflared.exe`（约 55 MB，只下一次，不用管理员权限，删掉那个文件夹就等于卸载）。下载完还会跑一次 `cloudflared --version` 验证，验不过的文件不会留在磁盘上。

想自己装也行，插件优先用系统里已有的那份：

```powershell
winget install --id Cloudflare.cloudflared
```

下载不到（断网、公司代理拦着）也能用，只是退回到"手机和电脑同一个 Wi-Fi"，日志里会说明原因。

只有自动启动失败时（沙箱限制、端口被占、装在非常规位置）才需要手动起桥：

```powershell
npx @chenacc/agentbridge
```

想长期用、或要改配置（项目白名单、远程通道、通知推送）：

```powershell
npm install -g @chenacc/agentbridge
agentbridge phone --agent claude
```

也可以从仓库跑：`git clone` → `npm install` → `npm start`。

桥起不来时 `/phone` 会把上面这些命令直接印在会话里，不会让你对着一个报错发呆。

要求：DSH Desktop 已安装（存在 `%USERPROFILE%\.dsh\profiles\desktop\package.json`），Node.js 22+。

## 安装

通过 DSH Desktop 的插件市场安装，或手动装进当前 profile：

```powershell
cd "$env:USERPROFILE\.dsh\profiles\desktop"
pnpm add @chenacc/dsh-agentbridge@latest
```

然后确认 profile 的 `package.json` 里有：

```json
{
  "dsh": { "profile": { "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "@chenacc/dsh-agentbridge"] } }
}
```

改完重启 DSH Desktop 才会加载命令。

## 使用

1. 重启 DSH Desktop。几秒后插件会把桥拉起来，再开一条 Cloudflare 隧道，二维码里就是公网地址——手机用 Wi-Fi 或流量都能打开。
2. 在 DSH Desktop 里打开目标项目会话，输入 `/phone`。
3. 会话里出现一次性二维码（5 分钟有效、只能用一次）。用微信扫一扫，进入手机控制台。
4. 配对成功后，下次直接从手机页进入，不必再扫。

更新或重启 DSH Desktop 时**不用重新 `/phone`**：插件重新加载后，会向桥查询哪些会话还在等桌面端，把其中已经配对过的自动接回来——只接回已有配对的，从未配对的会话不会被悄悄新建。会话是在更新后重新打开时才恢复的，打开旧会话时手机自己就亮了。手机端登录在使用中自动续期，长期不用才会过期。

关于公网地址，有两件事值得知道：

- **地址会变。** `trycloudflare.com` 的免费域名每次隧道重建都会换一个，所以别把旧地址当书签。要保持固定地址，去 Cloudflare 建一条命名隧道，然后把 `AGENTBRIDGE_PUBLIC_ORIGIN` 设成自己的域名（这时插件就不再自己起隧道）。
- **它是对公网开放的。** 所以插件在开隧道时**强制打开访问密钥**，二维码里带着 `?key=…`；拿到二维码的人就能控制这台电脑，别截图外传。

## 配置

| 变量 | 默认值 | 含义 |
|---|---|---|
| `AGENTBRIDGE_ORIGIN` | `http://127.0.0.1:8787` | 插件连接的 AgentBridge 地址；桥换了端口时设置它 |
| `AGENTBRIDGE_DATA_DIR` | `~/.agentbridge`（自动启动时） | 桥的会话、配对、密钥与日志目录，不会写进 `~/.dsh` |
| `AGENTBRIDGE_NO_AUTOSTART` | 未设置 | 设为 `1` 关掉"插件加载时自动起桥"，只保留 `/phone` 里的手动提示 |
| `AGENTBRIDGE_REMOTE` | `auto` | 走哪条路径：`auto` / `cloudflare` / `named` / `funnel` / `tailscale` / `zerotier` / `lan` |
| `AGENTBRIDGE_NO_TUNNEL` | 未设置 | 设为 `1` 只用局域网（等价于 `AGENTBRIDGE_REMOTE=lan`） |
| `AGENTBRIDGE_PUBLIC_ORIGIN` | 未设置 | 自己指定对外的地址；设了它插件不再挑路径 |
| `AGENTBRIDGE_TUNNEL_URL` | 未设置 | 直接指定一个隧道域名；主要给测试和"隧道自己管"的人用 |
| `AGENTBRIDGE_CLOUDFLARE_TUNNEL` / `AGENTBRIDGE_CLOUDFLARE_HOSTNAME` | 未设置 | 用已经建好的 Cloudflare 命名隧道 + 自己的域名 |
| `AGENTBRIDGE_CLOUDFLARED` | 自动查找 | 用你自己那份 `cloudflared`；设了它插件既不搜索也不下载 |
| `AGENTBRIDGE_NO_DOWNLOAD` | 未设置 | 设为 `1` 禁止插件自动下载 `cloudflared`（会退回局域网） |
| `AGENTBRIDGE_CLOUDFLARED_URL` | 官方 GitHub Releases | 换一个下载源（内网镜像之类）；下载后照样要过 `--version` 校验 |
| `AGENTBRIDGE_TAILSCALE` / `AGENTBRIDGE_ZEROTIER` | 自动检测 | 手动指定 Tailscale 可执行文件 / ZeroTier 的 IPv4 |
| `AGENTBRIDGE_NOTIFY_IMPORT` | 未设置 | 通知设置（`notify.json`）留在旧数据目录时，指向它一次即可自动迁到 `~/.agentbridge` |

> 通知配置跟着桥的数据目录走。插件把数据目录定在 `~/.agentbridge`，如果你早先用仓库里的 `npm start` 配过通知，那份 `notify.json` 还留在仓库的 `.agentbridge` 下——设一次 `AGENTBRIDGE_NOTIFY_IMPORT=<仓库路径>` 重启即可自动迁过来。桥启动日志会打印 `Notifications: pushplus/clawbot` 或 `Notifications: off — no webhook configured in …`。

路径选择由桥包的 `@chenacc/agentbridge/remote` 负责，CLI 与插件共用同一份实现：同一个顺序、同一把访问密钥。当前实际走的是哪条，看 `/api/health` 的 `remoteProvider` 字段。

变量要设在**真正启动 DSH Desktop 的环境里**（插件读 `process.env`），不是设在跑 bridge 的终端里。

## 卸载

在插件市场里卸载，或：

```powershell
cd "$env:USERPROFILE\.dsh\profiles\desktop"
pnpm remove @chenacc/dsh-agentbridge
```

并把 `dsh.profile.bundles` 里的 `@chenacc/dsh-agentbridge` 删掉，然后重启 DSH Desktop。

## 兼容性

| 版本 | 需要 |
|---|---|
| 插件 0.1.x | DSH Desktop（`@deepseek-ai/dsh-commands`、`@deepseek-ai/cordis` 由 DSH 提供）、AgentBridge `0.1.x` |
| 插件 0.2.x | 同上；桥随插件安装并由插件自动拉起 |
| 插件 0.3.x | 同上 + 默认开 Cloudflare 隧道；`cloudflared` 缺了自动下载到 `~/.agentbridge/bin` |
| 插件 0.4.x | 同上；手机端可切换权限预设、手机代批、按真实目录选模型与推理档位（需桥 `0.2.x`） |
| 插件 0.5.x | 需桥 `0.3.x`；公网 8787 / 本机管理 8788 双监听器，支持 Funnel 和旧手机登记新手机 |

当前版本：插件 `0.5.10` / 桥 `0.3.6`。插件把隧道逻辑交给桥包（`@chenacc/agentbridge/tunnel`），所以 CLI 的 `/phone` 和这里用的是同一份实现、同一条隧道、同一把访问密钥。

从 0.5.2 起，输入 `/phone` 会先探测当前可以直接使用的远程方式，再弹出选择卡片；确认前不会启动或下载新的隧道，选择后会切换到所选方式并记住它。

升级时如果旧版插件留下的 Bridge 还占着 8787，新版插件会在启动前检查并安全停掉它。只有由插件自动启动、且当前没有运行中任务的旧 Bridge 才会被停；手工启动的旧桥或正在跑任务的旧桥不会被自动关闭，日志会写明原因。

插件与 bridge 之间有一份集成版本号握手：bridge 侧要求的最低集成版本比插件旧时，手机端会提示"桌面端集成是旧版"，升级插件即可。

## 许可证

PolyForm Noncommercial License 1.0.0：个人学习、研究、试验、业余项目与教学使用免费；商业用途需要单独授权，请联系 [@chenacc1](https://github.com/chenacc1)。完整条款见仓库根目录的 `LICENSE`。
