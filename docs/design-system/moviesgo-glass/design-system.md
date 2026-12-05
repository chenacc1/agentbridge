# MoviesGo · Liquid Glass — 设计系统逆向文档

> 基准文件：`D:\DSH-project\苹果液态玻璃\moviesgo-glass.html`
> SHA-256：`76D28303FCE2C9D557E03726A25032CF59EDC68F08E02F3F2DAF0BEADC2D35D7`
> 216,485 bytes / 2,575 行 / CSS 1,234 行（L9–L1234）/ JS 685 行（L1889–L2573）
> 本文所有数值都来自该文件的 CSS/JS 原文，括号里的 `L###` 是文件行号。
> 计算值验证用无头 Chrome（1440×900、390×844）读取 `getComputedStyle`；截图只用于确认状态，不用于取数。
> 可选参考 `liquid-glass-ds.html` 只用于理解材质意图；与 moviesgo 冲突处一律以 moviesgo 为准，冲突项见第 9 节。

---

## 1. Foundations

### 1.1 Color

**文字 / 边界（L13–L18）**

| Token | 值 | 用在哪 |
|---|---|---|
| `--ink` | `#0d1b2a` | 主文字、按钮文字、默认前景 |
| `--ink-2` | `rgba(13,27,42,.64)` | 次级文字（说明、时间、副标题） |
| `--ink-3` | `rgba(13,27,42,.42)` | 三级文字、占位符、标签 |
| `--hair` | `rgba(13,27,42,.10)` | 分隔线（浏览器条 `.bsep` L486、标题下） |
| `--hair-2` | `rgba(13,27,42,.06)` | 二级分隔线 |

**品牌色（L20–L23）**

| Token | 值 | 用在哪 |
|---|---|---|
| `--cyan-1` | `#cdf0ff` | 只出现在调色板声明，未直接使用 |
| `--cyan-2` | `#5fc8ff` | 进度条渐变（L746）、toast 圆点（L1047） |
| `--cyan-3` | `#2d82f5` | 进度条渐变终点（L746） |
| `--cyan-4` | `#91e6ff` | 只出现在调色板声明 |
| `--warm` | `#ff9d6b` | 通知点/脉冲点（L251、L577、L828） |

**玻璃与阴影用到的颜色（不是 token，是配方的一部分）**

- 白：`rgba(255,255,255,.04 / .10 / .12 / .14 / .15 / .18 / .20 / .22 / .24 / .26 / .30 / .32 / .34 / .36 / .38 / .4 / .42 / .5 / .55 / .6 / .62 / .68 / .7 / .72 / .78 / .84 / .9 / .92 / .95)`，按配方逐条出现，不能合并为一个“白”。
- 灰：`rgba(100,100,100,.18/.2/.25)`、`rgba(96,96,96,.08/.1)`、`rgba(150,150,150,.28/.3)`、`rgba(108,108,108,…)` 未使用。
- 黑：`rgba(0,0,0,.04/.05/.06)`（外阴影）、`rgba(0,0,0,.12/.02)`（薄膜渐变）。
- 深底：`#0b0f18`（hero 底 L772）、`#0c1220`（海报底 L901）、`#0d1420`（预告卡底 L700）。

**语义色（只用于状态点）**

| 状态 | 值 | 选择器 |
|---|---|---|
| 在线/就绪 | 绿 `#00a` 系未出现，电影页只有 amber 脉冲点 | `.ptitle .pulse` `#ff9d6b` L577 |
| 通知 | 暖橙 | `.badge` `#ff9d6b` L251 |

> 该页没有红色/绿色状态色；那是目标项目自己的语义层，迁移时不要从电影页硬造。

### 1.2 Typography

- 字体栈（L14）：`"SF Pro Text","SF Pro Display",-apple-system,BlinkMacSystemFont,"Segoe UI Variable Text","Segoe UI","PingFang SC","Microsoft YaHei",sans-serif`
- 等宽（L15）：`"SFMono-Regular","Cascadia Mono","Segoe UI Mono",Consolas,monospace`
- **全站无斜体（`font-style` 未声明）**，与目标项目现有的 italic 800 皮肤相反。
- 字重只用 400 / 420 / 500 / 600 / 800（420 仅出现在分段控件 L296）。

| 用途 | 字号/行高/字重 | 来源 |
|---|---|---|
| 按钮 | 13.5/1 400 | `.btn` L178 |
| 分段选项 | 14.5/1 420 | `.seg .opt` L296；`.navseg .opt` 12.5（L512） |
| 下拉触发器 | 12.5/1 400 | `.select-btn` L260 |
| 输入框 | 12.5/1 400 | `.field input` L362 |
| 页面标题（hero） | `clamp(26px,2.8vw,38px)` / 1.06 / 600 / -0.022em | `.slide-inner h2` L832 |
| hero 正文 | 11.5/1.62 400，`-webkit-line-clamp:2` | `.slide-inner p` L836 |
| hero 元信息 | 9.5/1 mono，字距 .07em | `.slide-meta` L841 |
| eyebrow | 8.5/1，字距 .14em，大写 | `.eyebrow` L825 |
| 面板标题 | 12/1.3 600 | `.ptitle` L574 |
| 卡片标题 | 12.5/1.24 600 | `.poster .pbody b` L920 |
| 海报描述 | 9.5/1.5 | `.poster .pdesc` L925 |
| 侧栏标签 | 12/1 400 | `.rail-label` L671 |
| 侧栏分组 | 10/1 600，字距 .12em | `.rail-group` L647 |
| 预告卡名 | 10.5/1.3 500 | `.tcard .tname` L712 |
| 继续观看标题 | 10.5/1.2 500 | `.cmeta b` L740 |
| 继续观看时间 | 8.5 | `.cmeta .ctime` L743 |
| 详情弹层标题 | 19/1.2 600，-.015em | `.sheet h4` L1013 |
| 详情弹层正文 | 11/1.65 | `.sheet p` L1015 |
| 弹层 meta | 9.5/1 mono | `.sheet .smeta` L1014 |
| 弹层行 | 13/1 400 | `.popover .row` L409 |
| 弹层分组头 | 9/1 mono，.14em，大写 | `.pop-head` L426 |
| toast | 12（手机 11） | `.toast` L1028 / L1164 |
| 用户按钮名 | 10.5/1 500；副标题 8.5 | `.userbtn .who b/span` L547–L548 |
| 数字角标 | 9/1 mono | `.phead .count` L581、`.hero-idx` L853 |
| 分页数字 | 13/1 400 | `.hpage` L1173 |
| 步进器数字 | 14/1 400 tabular | `.stepper .num` L1228 |
| 空状态标题 | 15/1.1 600 | `.like-head h2` L867 |

### 1.3 Radius

**声明的六档（L26）**：`--r-pill:46px; --r-bar:42px; --r-block:30px; --r-pop:26px; --r-row:20px; --r-micro:8px;`

> 注意：这六档只在 `.glass`（`--r-bar`）与少数地方被引用，大多数组件直接写死数值。迁移时以组件实际值为准，不能只交这六档。

实际用到的圆角：`51px`（`.btn`、`.seg .ind`）、`46px`（导航/输入/标签/触发器/胶囊）、`50%`（圆形按钮/球）、`44px`（`.app`）、`34px 34px 0 0`（`.sheet`）、`30px`（`.hero`、手机 `.app`）、`26px`（`.popover`、`.panel`）、`24px`（`.rail`）、`20px`（`.poster`、`.popover .row`、`.switch`）、`16px`（`.sheet-art`、`.md` 无关）、`14px`（`.railbtn`、`.tcard`、`.citem`）、`11px`（`.cthumb`）、`8px`（`.keycap`）。

### 1.4 Shadows

按配方分组，全部来自原文：

| 名称 | 值 | 来源 |
|---|---|---|
| 玻璃内阴影 | `inset calc(-2px*--mk) calc(-2px*--mk) calc(10px*--mk) rgba(255,255,255,.7), inset calc(8px*--mk) calc(8px*--mk) calc(15px*--mk) rgba(100,100,100,.18)` | `.glass` L116–L117 |
| 外落地影 | `0 26px 60px -34px rgba(48,38,32,.5)`，与上面两条合成 `.lift` | L138–L143 |
| 磨砂胶囊 | `rgba(0,0,0,.06) 20px 20px 28px, rgba(255,255,255,.55) -3px -3px 12px inset, rgba(100,100,100,.25) 10px 10px 15px inset` | `.frost` L153–L156、`.btn` L179–L182 |
| 图标钮 | `inset 0 0 10px rgba(255,255,255,.18)` | `.iconbtn` L229 |
| 下拉/用户按钮 | 同磨砂胶囊 | L523–L526 |
| 输入框 | `rgba(0,0,0,.04) 14px 16px 24px -20px, rgba(255,255,255,.55) -3px -3px 12px inset, rgba(100,100,100,.2) 10px 10px 15px inset` | `.field` L338–L341 |
| 标签 | `inset 0 0 12px rgba(255,255,255,.4)` | `.tag` L378 |
| 开关（关） | 同磨砂胶囊；开加 `0 0 16px rgba(90,200,255,.2)` | `.switch` L442–L455 |
| 播放圆钮 | `inset 0 1px 0 rgba(255,255,255,.6), inset 0 0 0 1px rgba(255,255,255,.28), 0 4px 10px -6px rgba(0,0,0,.6)` | `.pbtn` L759–L760 |
| 玻璃球本体 | `rgba(0,0,0,.06) 20px 20px 28px, rgba(255,255,255,.62) -3px -3px 15px inset, rgba(120,120,120,.2) 10px 10px 15px inset, rgba(255,255,255,.1) 0 0 0 1px` | `.gb-body` L593–L597 |
| 弹层（25 面板） | 只有两条内阴影，无外投影 | `html .popover` L1069–L1070 |
| 分页当前球 | 无额外阴影，改 `.gb-body` 背景 | L1183 |

### 1.5 Blur / saturate

| 材质 | 值 | 来源 |
|---|---|---|
| 玻璃面板 | `blur(22px) saturate(130%)` | `.glass` L113–L114 |
| 磨砂胶囊 | `blur(14px) saturate(110%)` | `.frost` L151–L152、`.btn` L183–L184 |
| 图标钮 | `blur(14px) saturate(110%)` | `.iconbtn` L227–L228 |
| 下拉触发器 | `blur(14px) saturate(110%)` | `.select-btn` L265–L266 |
| 分段滑块 | `blur(14px) saturate(110%)` | `.seg .ind` L308–L309 |
| 输入框 | `blur(14px) saturate(110%)` | `.field` L336–L337 |
| 标签 | `blur(14px) saturate(110%)` | `.tag` L376–L377 |
| 开关 | `blur(14px) saturate(110%)` | `.switch` L440–L441 |
| 播放圆钮 | `blur(8px) saturate(120%)` | `.pbtn` L757–L758 |
| eyebrow | `blur(10px)`（无 saturate） | `.eyebrow` L824 |
| 玻璃球 | `blur(10px) saturate(105%)` | `.gb-body` L598–L599 |
| 下拉/详情弹层 | `blur(18px) saturate(125%)` | L1063–L1071、L1073–L1077 |

> `--mk` **不影响 blur 半径**，只缩放描边/内阴影的位移与厚度（见 2.6）。

### 1.6 Rings（七段渐变描边）

统一渐变（`.btn::after` L190–L191）：

```
linear-gradient(135deg,#fff 0%,rgba(150,150,150,.3) 11%,rgba(96,96,96,.1) 22%,
  rgba(96,96,96,.1) 52%,rgba(96,96,96,.1) 77%,rgba(150,150,150,.3) 87%,#fff 100%)
```

- 画法：`padding:1px|2px` + `-webkit-mask` 两段 + `-webkit-mask-composite:xor` + `mask-composite:exclude`（L192–L195）。
- **1px**：`.frost` L158、`.btn` L188、`.seg .ind` L319、`.tag` L381、`.ghost` L883、`.toast` L1038。
- **2px**：`.iconbtn` L233（白色系渐变 `rgba(255,255,255,.9)→.05`）、`.select-btn` L268、`.field` L344（灰阶更浅：`.28/.08`）、`.userbtn` L529、`.stepper` L1215。
- 无描边：`.pbtn`（用 inset 阴影做边）、`.badge`、`.popover`（外侧由 `.gl-ring` 画，见 2.1）、`.sheet`（同上）。

### 1.7 Spacing

- 页面外边距：`.stage{padding:20px; gap:18px}` L467–L470。
- `.app` 内边距 `18px 20px`（L501）；`.app-bar` gap 14、高 46（L506–L507）；`.app-body` gap 16、margin-top 15（L553–L554）。
- `.main` 行间距 13（L558）；`.hero-ui{gap:9px}` L850。
- 面板 `padding:13px`（L567）；`.tlist gap:7px`（L696）；`.clist gap:2px`（L722）；`.like-grid gap:12px`（L896）。
- 弹层 `padding:6px`，行间无 gap（L399）；行内 `padding:0 12px`、`gap:9px`（L407–L408）。
- 底部弹层 `padding:6px 20px 20px`（L1000），内部 grid `gap:14px`（L1006）。
- `.sheet-actions gap:7px; margin-top:13px`（L1016）。
- 播放按钮组 `gap:8px; margin-top:5px`（L844）。

### 1.8 Z-index（全部声明）

| 值 | 元素 | 来源 |
|---|---|---|
| 0 | `.scene`（固定背景） | L55 |
| 1 | `.hero-track`、`.slide-shade`、`.seg .ind` | L775、L810、L304 |
| 2 | `.stage`、`.slide-inner`、玻璃内容层 | L468、L816、L135 |
| 3 | `.rail` | L634 |
| 4 | `.hero-ui` | L848 |
| 6 | `.gl-ring.i1`（黑膜）与共享 Rim `::before` | L128、L161 |
| 9 | `.gl-ring.i2`（亮边） | L131 |
| 10 | `.railbtn .tip` | L681 |
| 70 | `.scrim` | L995 |
| 80 | `.popover` | L399 |
| 85 | `.sheet` | L999 |
| 95 | `.toasts` | L1022 |

> 页面里没有 modal 遮住 popover 的逻辑：popover 打开时 scrim 不动。

### 1.9 Breakpoints

| 断点 | 改什么 | 来源 |
|---|---|---|
| `max-height:800px` | 隐藏 `.slide-meta` | L1097–L1099 |
| `max-width:1180px` | `.stage` 变两列（52 + 1fr），`.app-body` 侧栏 212，`.app-bar` 变 flex，搜索 190，导航自适应 | L1108–L1116 |
| `max-width:1020px` | `.rail` 隐藏、`.app` 取消固定高、`.app-bar` 换行、`.app-body` 单列、`.side` 横排、`.hero` 340、`.like-grid` 230 行高、`.main` auto 行 | L1117–L1133 |
| `max-width:720px` | `.app` 30 圆角/14 内边距、浏览器条 46、`.navseg` 全宽、侧栏改纵排、`.hero` 310、海报 2 列 200 行高、`.sheet` 窄版 | L1143–L1167 |
| `min-width:1600px` | 浏览器条 760、`.app-body` 260、海报 6 列、`.poster.extra` 显示 | L1137–L1142 |
| `min-width:2000px` | 浏览器条 900 | L1134–L1136 |
| `prefers-reduced-motion` | 所有动画 .001s、横滑/弹层动画关闭 | L1100–L1103 |

---

## 2. Materials

### 2.1 玻璃面板 `.glass`（L110–L143）

分层顺序（从后到前）：

1. **body**：`rgba(255,255,255,.15)` + `blur(22px) saturate(130%)`（L112–L114）。
2. **inset**：两条内阴影，按 `--mk` 缩放（L116–L117）。
3. **黑膜 `.gl-ring.i1`**：`position:absolute; inset:0`，内部 `<i>` 铺满整块（`padding:0`、无 mask），背景 `linear-gradient(135deg, rgba(0,0,0,.12), rgba(0,0,0,.02) 50%, rgba(0,0,0,.12))`，`filter:blur(4px*--mk)`，`mix-blend-mode:multiply`，`z-index:6`（L120–L130）。
   > 注意：这是**整面薄膜**，不是 6px 环。6px 环是 DS 原稿的写法，moviesgo 改成了铺满（见第 9 节）。
4. **亮边 `.gl-ring.i2`**：`inset:1px`，内部 `<i>` 用 mask 只留 `2px*--mk` 边，渐变 `rgba(255,255,255,.9) 0%, .05 35%, .05 72%, .9 100%`，`blur(4px*--mk)`，`z-index:9`（L131–L134）。
5. **内容**：`position:relative; z-index:2`（L135）。
6. **外投影 `.lift`**：额外一条 `0 26px 60px -34px rgba(48,38,32,.5)`（L138–L143），由页面按需添加，不是 `.glass` 自带。
7. 伪元素禁用：`.glass::before,.glass::after{content:none}`（L119），环由真实元素注入。

玻璃的 `border-radius` 取 `var(--r-bar)`（L111），每个宿主自己改（`.app` 44、`.rail` 24、`.hero` 30、`.poster` 20、`.popover` 26、`.sheet` 34）。

### 2.2 磨砂胶囊 `.frost` / `.btn`（L148–L166、L171–L218）

1. body 白 10% + `blur(14px) saturate(110%)`。
2. 三条阴影：外投影 `20px 20px 28px rgba(0,0,0,.06)`、右下内光 `-3px -3px 12px rgba(255,255,255,.55) inset`、左上内影 `10px 10px 15px rgba(100,100,100,.25) inset`。
3. 1px 七段描边（`:：after` mask）。
4. `.btn` 额外 `svg.btn-hl`（参考页 52×39 的高光路径，`use #capHl`），绝对定位 `left:-3;top:-3;width:38;height:29`（L197）。
5. `.btn.sel`：白 20% + 白光 70% + `0 0 18px rgba(190,240,255,.16)`；`.btn.solid`：白 68%（L204–L212）。

### 2.3 面板 `.panel`（L565–L584）

- 白 24%→12% 竖向渐变，圆角 26，`padding:13px`，无 blur、无描边。
- 页面里同时挂 `.lift` 才有外投影；`html .panel.glass` 的 26%/12% 变体没有被标记使用（L1088）。

### 2.4 21 玻璃球 `.gball`（L588–L619）

- 盒子 108×108；本体 102×106、圆角 51、`left:3;top:1`。
- 本体背景 `linear-gradient(165deg, rgba(255,255,255,.09), rgba(255,255,255,.016) 52%, rgba(255,255,255,.07))` + 4 条阴影（见 1.4）。
- 三个高光椭圆：`gb-e8` 38.3×63.52 blur 7.5 rotate 45；`gb-e10` 18.8×34.94 blur 7.5；`gb-e9` 10.14×16.73 blur 4，白色 80%。
- 缩放：`.mini{--k}` 通过 `transform:scale(var(--k))`，常用 `--k:.4074`（44 按钮）、`.3704`（40 分页）、`.2037`（22 勾选框）。
- 球按钮 `.ball` 用 `--k` 反算，`.ballbtn` 强制去掉自身背景/模糊/描边（L620–L627）。

### 2.5 25 面板：下拉与详情弹层（L1063–L1086）

- 身体：`rgba(255,255,255,.04)` + `blur(18px) saturate(125%)`。
- 两条内阴影：`inset -2px -2px 10px rgba(255,255,255,.7), inset 8px 8px 15px rgba(100,100,100,.2)`。
- 黑膜/亮边仍由 `.glass` 的 gl-ring 提供（弹层带 `glass` 类）。
- 文字：容器 `rgba(255,255,255,.92)`，行 `rgba(255,255,255,.72)`；**深色观感来自背后的深色海报/hero，不是填充色**（第 9 节会展开）。
- `.sheet` 的标题/正文/标签被单独改成白色（L1078–L1085）。

### 2.6 `--mk` 厚度缩放（L1929–L1946）

```js
measure(el): h = el.offsetHeight || 184
  mk = clamp(.3, h/184, 1.15)，四舍五入到两位
  el.style.setProperty("--mk", mk)
```

- 只作用于：玻璃内阴影位移/模糊（L116–L117）、黑膜 blur `4px*--mk`、亮边厚度 `2px*--mk` 与 blur、`.lift` 的内阴影外投影。
- **不影响**：`backdrop-filter` 半径、body 颜色、圆角。
- 初始化：`bootGlass()` 给每个 `.glass` 注入 `gl-ring i1/i2` 并 measure（L1930–L1949）；`resize`、`load`、`fonts.ready` 都重跑。

### 2.7 组合规则

- `.glass` 的权重是靠 `html .glass` 提高的（L110），所以任何覆盖必须显式写 `html` 前缀（L1055 的注释）。
- `.popover`/`.sheet` 的 fixed 定位也被 `html` 提权（L1063、L1073、L1086），否则被 `.glass` 的通用规则压掉。
- 玻璃内部子元素自动 `z-index:2`（L135），但只排除 `.l` 与 `.gl-ring`。

---

## 3. Components

> 每个组件列：选择器、几何、状态、依赖的 JS。行号均可回查。

### 3.1 场景 `.scene`（L49–L104）
- 固定铺满 `inset:0`，z 0；底色 `linear-gradient(158deg,#e9e1d8,#d2cac2 30%,#b4aba6 62%,#8d8583)`。
- 5 个柔光斑（`.blob.b1–b4`，blur 46–56）+ 5 个家具剪影（`.room.r1–r5`，blur 38–40）+ `.sheen`（113°，screen）+ `.grain`（SVG 噪点 180px，soft-light 12%）+ `.veil`（四层径向/线性叠加）。
- 纯装饰，`aria-hidden`。

### 3.2 外壳 `.stage` / `.shell` / `.browser` / `.app`
- `.stage`：`min-height:100dvh; padding:20px; display:flex; gap:18px`（L467–L470）。
- `.browser`：`width:min(640px,100%); height:50px; margin:0 auto 16px; padding:0 10; radius:46`；内部 `.bicon` 28 圆钮、`.url` 30 高胶囊（白 30%）、`.bsep` 1px（L473–L496）。
- `.app`：`height:calc(100dvh - 106px); min-height:560px; padding:18px 20px; radius:44;` 背景 `linear-gradient(180deg, white .22, white .08 38%, white .14)`（L498–L504）。
- `.shell`：`flex:1 1 auto; display:flex; flex-direction:column`（L471）。

### 3.3 顶栏 `.app-bar`（L505–L513）
- `grid: 226px 1fr auto; height:46; gap:14`；三段：搜索、分段导航、动作区。
- 手机断点变 flex + 换行（L1111、L1121）。

### 3.4 用户按钮 `.userbtn` + `.avatar` + `.badge`
- 44 高、`padding:4px 11px 4px 4px`、radius 46、白 22%、14/110 模糊、磨砂三阴影、2px 七段描边（L515–L537）。
- `.avatar` 34 圆、径向渐变 `#ffe2c4→#e8a06a 58%→#b5643c`、内高光（L539–L545）。
- 展开时箭头 `rotate(180deg)`（L550）。
- `.badge` 7px 暖橙 + 8px 光晕 + 2px 白环（L249–L252）。

### 3.5 分段导航 `.seg` + `.opt` + `.ind`（L288–L327）
- 轨道：46 高、padding 4、gap 4、radius 46、`touch-action:none`；**轨道本身无背景无阴影**（靠 `.frost` 类，L1390）。
- 选项：38 高、flex:1、radius 46、420 14.5（nav 12.5）。
- 滑块：绝对定位 top 4 left 4、38 高、radius 51、白 10% + 14/110 模糊 + 三条阴影 + 1px 七段描边；宽度由 JS 量出（L1984–L1995）。
- 状态：`aria-checked=true` 文字 `#0f2034`；hover 无独立样式。
- JS：拖拽 + 点击 + 方向键（L1978–L2073），详见 4.4。

### 3.6 输入框 `.field` + `.keycap`（L332–L370）
- 42 高、radius 46、padding 0 14、gap 9、白 20%、14/110、三条阴影、2px 七段描边（L332–L352）。
- 聚焦：`box-shadow` 追加 `inset 0 0 0 1px rgba(120,190,235,.55), 0 0 22px rgba(120,200,255,.18)`（L353–L358）。
- `.keycap` 20 高、radius 6、mono 9、白 34%（L366–L370）。

### 3.7 标签 `.tag`（L372–L392）
- 24 高、padding 0 10、radius 46、白 20%、14/110、`inset 0 0 12px white .4`、1px 七段描边；字号 10.5。
- `.on` 白 36%；`.on-dark` 白 14% + 白字 92%；`.dot` 4px。

### 3.8 按钮 `.btn`（L171–L218）
- 44 高、padding 0 20、radius 51、gap 8、13.5/1、白 10%、14/110、三阴影、1px 描边。
- hover：白 18%；`.sel` 白 20% + 白光 70% + 冷色外发光；`.solid` 白 68%；`on-dark` 白 10% 白字。
- disabled：opacity .4。
- 高光：`svg.btn-hl`（L197）。
- JS：`data-press` → 弹簧 620/30 缩到 .95（L2075–L2083）。

### 3.9 圆形图标钮 `.iconbtn`（L223–L247）
- 42 圆、白 22%、14/110、`inset 0 0 10px white .18`、2px 白色系七段描边。
- hover 白 38%；`.dark` 白 12%；`.sm` 34。
- JS：`.pbtn, .iconbtn.dark, #bellBtn, #sheetClose` 会被注入 108 球（L2426–L2449），并把自身背景/模糊/描边清空（L620–L627）。

### 3.10 下拉触发器 `.select-btn`（L256–L283）
- 32 高（**已知特例**）、padding 0 12、radius 46、白 22%、12.5、2px 七段描边、三阴影。
- `aria-expanded=true` 箭头旋转 180°；hover 白 30%。

### 3.11 下拉面板 `.popover`（L398–L432、L1063–L1071）
- 26 圆角、padding 6、fixed、z 80、白 4% + 18/125 模糊 + 两条内阴影。
- 行：40 高、padding 0 12、radius 20、13、白字 72%；hover/焦点 白 10% + 纯白字；选中 `inset 0 0 0 1px rgba(180,235,255,.38)`。
- `.sep` 1px 白 14%；`.pop-head` 9 mono 大写 .14em。
- 动画：`pop .24s var(--ease)`（L402–L403）。
- JS：定位、外部点击、Esc、互斥（L2116–L2165）。

### 3.12 开关 `.switch`（L436–L462）
- 轨道 64×40、radius 20、白 10%、14/110、磨砂三阴影；开态叠加 `linear-gradient(white .22, cyan .26)` + `0 0 16px rgba(90,200,255,.2)`。
- 球 34、`left/top:3`，行程 24（JS `width-6-knob`）。
- JS：`kx 430/30`、`ky 150/7`，按下 `pressing` 背景白 72%，水平拉伸 `1+(1-ky)*.6`（L2085–L2114）。

### 3.13 侧栏 `.rail` + `.railbtn` + `.tip`（L630–L693）
- 收起 56×348、radius 24、padding 10 6、z 3；展开 224 × `calc(100dvh - 40px)`。
- 按钮 44、radius 14；展开后 100% 宽、`gap:10; padding:0 10`；选中态展开时白 55% + 内高光 + 下投影。
- 文字延迟淡入：`railIn .2s .18s/.2s/.22s`（L642、L650、L673）。
- `.tip` 深色提示（白字，`rgba(12,20,30,.84)`），只在收起态显示。
- JS：`.railToggle` 切换 `.stage.expanded`（L2451–L2461）。

### 3.14 预告卡 / 继续观看 / 播放钮
- `.tcard` 76 高、radius 14、底 `#0d1420`、hover 上移 2 + 投影（L697–L716）。
- `.citem` padding 5 6、radius 14、hover 白 26%（L728–L733）；缩略图 40、radius 11（L734–L737）；进度条 3px 青渐变 + 光晕（L744–L747）；播放钮 hover 才出现（L748–L750）。
- `.pbtn` 28 圆、白 26%、8/120 模糊、三条阴影（L753–L765）。

### 3.15 主视觉轮播 `.hero`（L770–L861）
- 30 圆角、底 `#0b0f18`、`isolation:isolate`、`touch-action:pan-y`、`user-select:none`。
- 轨道 flex、每张 100%；`.slide-art` 三层径向渐变 + 噪点；`.slide-shade` 双重遮罩。
- 文案：eyebrow 21 高、genres、h2 clamp、p 2 行截断、meta 9.5 mono、按钮 38 高（hero 内覆盖 `.btn` 高度与字号，L845–L847）。
- 控件：`.hero-ui` 右下 16/14；`.hpage` 40 球（见 3.20）；`.hero-idx` 9 mono。
- JS：拖拽、阈值 `min(90, 0.16*w)`、自动播放 9s（`document.hidden`/拖拽时暂停）、悬停暂停（L2260–L2347）。
- 无障碍：`aria-roledescription="carousel"`、`aria-hidden` 切换、分页 `aria-current`。

### 3.16 猜你喜欢 / 海报 `.like-*` / `.poster`
- `.like-head` h2 15、p 9.5；`.ghost` 26 高（L869–L893）。
- 网格 4 列 gap 12；≥1600 6 列；≤1020 行高 230；≤720 两列 200（L895、L1132、L1140、L1161）。
- `.poster` radius 20、hover `translateY(-4px)` + `drop-shadow(0 22px 26px rgba(30,22,16,.28))`（L898–L905）。
- 内容：`.pshade` 双渐变、`.pbody` 11/11/11、标题 12.5、描述 9.5、播放 30（L908–L932）。

### 3.17 纯 CSS 画面 `.art`（L957–L989）
- 三层：`radial(16% 6%) var(--a3)`、`radial(84% 18%) var(--a2)`、`linear(158deg) var(--a1)→#070b12`。
- `::before` 高光 blur 16 + screen；`::after` 底部暗角。
- 10 套配色 `.a-*`（L976–L985），每套三个变量。

### 3.18 筛选勾选 `.fcheck` / `.fbox`（L1194–L1208）
- 行 32 高、radius 12、13、hover 白 7%。
- 方框 22 圆、`mini --k .2037`、未选 opacity .85（**已知特例**）、悬停 1、选中 1。
- 勾：`stroke-dasharray:17; dashoffset:17→0`，300ms。
- JS：勾选回弹 500/22 从 .84 到 1（L2490–L2499）。

### 3.19 步进器 `.stepper`（L1211–L1233）
- padding 3、gap 2、radius 46、白 10% + 三阴影 + **2px** 七段描边（**已知特例**）。
- 按钮 34 圆、17px 字形、hover 白 8%、disabled opacity .28。
- 数字 min-width 44、14 tabular、白色；端点禁用由 JS。
- JS：0.5–2、step .25、端点禁用、`520/24` 缩放（L2463–L2488）。

### 3.20 分页 `.hpage`（L1171–L1185）
- 40 圆、透明、13 数字；`.mini --k .3704`，未选 opacity .55，hover/当前 1。
- 当前页：文字 `#0f2034`、`.gb-body` 背景白 34%（**已知特例**，不是实心白圆）。
- 箭头页用 14 图标。

### 3.21 详情弹层 `.sheet`（L998–L1019、L1073–L1086）
- `width:min(460px, 100vw-20px)`、`bottom:0`、`radius:34px 34px 0 0`、`padding:6px 20px 20px`、z 85。
- `.grab` 38×5、radius 3、`rgba(13,27,42,.22)` → 深色场景改白 30%（L1082）。
- 内容 grid 104px + 1fr，gap 14；封面 104×148 radius 16；h4 19；p 11。
- 文字：h4 白、p 白 68%、meta 白 45%、tag 白 14%/字白 92%、按钮白字。
- JS：上滑打开（340/30），下拉关闭（位移 > .46 或点击 ×/遮罩），Esc（L2349–L2424）。

### 3.22 提示条 `.toast`（L1021–L1048）
- 容器 fixed、bottom 26、居中、列布局、gap 8、z 95、`pointer-events:none`。
- 条：radius 46、padding 10 16、12、**深色字 `var(--ink)`**、白 10%、14/110、三阴影、1px 七段描边、4px 青色圆点。
- 手机：宽度 `calc(100vw - 32px)`、允许换行、11px（L1163–L1164）。
- JS：`360/26`、从 -14px 弹入、2.6s 后退出（L1952–L1976）。

### 3.23 遮罩 `.scrim`（L994–L997）
- fixed 全屏、`rgba(8,12,20,.42)`、z 70、opacity 0 / visibility hidden；由 `.sheet` 的 JS 同步透明度。

---

## 4. Motion

### 4.1 弹簧积分（L1897–L1927）

```
a = -k * (v - target) - d * vel
vel += a * dt; v += vel * dt
dt 上限 0.032s
收敛：|v-target| < 0.0015 且 |vel| < 0.02
```

- 单一 rAF 循环，所有弹簧共享；`prefers-reduced-motion` 时 `to()` 直接跳值。

### 4.2 弹簧表（全部 11 处）

| k / d | 用在哪 | 来源 |
|---|---|---|
| 360 / 26 | toast 入场（-14px → 0） | L1961 |
| 380 / 30 | 分段滑块 X、hero 轨道 X | L1999、L2267 |
| 260 / 18 | 分段滑块横向拉伸 | L2000 |
| 320 / 24 | 分段整体缩放（1.06 / 1） | L2001 |
| 620 / 30 | 所有 `data-press` 按钮 1 → .95 → 1 | L2077 |
| 430 / 30 | 开关球 X（行程 24） | L2094 |
| 150 / 7 | 开关球纵向压扁（.78） | L2095 |
| 340 / 30 | 详情弹层上滑/下拉（0 → 1） | L2358 |
| 520 / 24 | 步进器数字缩放（.8 → 1） | L2470 |
| 500 / 22 | 勾选框缩放（.84 → 1） | L2495 |

> 没有第 11 类；共 10 组不同参数（11 个实例，其中 380/30 用了两次）。

### 4.3 非弹簧动效（CSS）

| 动效 | 值 | 来源 |
|---|---|---|
| `--ease` | `cubic-bezier(.22,1,.36,1)` | L16 |
| 弹层出现 `pop` | `.24s var(--ease)`：opacity 0→1、translateY(-6)→0、scale(.97)→1 | L403 |
| 侧栏宽度/高度 | `.36s / .38s var(--ease)` | L634 |
| 侧栏文字 `railIn` | `.2s`（延迟 .18/.2/.22s），translateX(-4)→0 | L693 |
| 海报 hover | `.35s var(--ease)` | L902 |
| 卡片入场 `cardIn` | `.5s var(--ease)`，4 张依次延迟 0/.04/.08/.12 | L947–L952 |
| 刷新旋转 | `.6s` | L1094 |
| 加载条 | `1.2s cubic-bezier(.2,.8,.2,1) infinite` | L737 |

### 4.4 阈值 / 计时器

| 值 | 含义 | 来源 |
|---|---|---|
| 0.95 | 按压缩放 | L2079 |
| 1.06 | 拖拽时分段整体放大 | L2024 |
| 1.12 | 拉伸上限（速度 3000 → +12%） | L2035 |
| 90ms | 拖拽停止后回弹拉伸 | L2041 |
| 3px | 分段钳制边距 | L2037 |
| 9s | 轮播自动播放 | L2338 |
| `min(90, w*0.16)` | 轮播拖拽切页阈值 | L2321 |
| 0.46 | 弹层下拉关闭比例 | L2415 |
| 2600ms | toast 停留 | L1975 |
| 420ms | toast 退出后再移除 | L1974 |
| 0.5–2.0 / .25 | 步进器范围/步长 | L2469 |
| 4.2s | 目标项目的 toast，不属于本页 | — |

### 4.5 Reduced motion（L1100–L1103、L1895、L1901–L1904）

- CSS：`*{animation-duration:.001s; animation-delay:0s; transition-duration:.001s}`；`.popover.open{animation:none}`。
- JS：`RM` 为真时 `Spring.to()` 直接赋目标值，跳过 rAF。
- 轮播自动播放：`RM` 时 `startAuto()` 直接 return（L2332）。

---

## 5. Layout & responsive

- 桌面：`stage` 横向 flex：rail(56) + shell（browser 条 + app 窗口）。
- `app` 内部：`app-bar`（46）+ `app-body`（232 侧栏 + 主区）。
- 主区三行：hero `minmax(214px,44%)` / like-head auto / grid 1fr。
- 1020：rail 消失、app 高度改 auto、side 变横排两面板、hero 340、日志式内容变长页。
- 720：单列、app 30 圆角、nav 全宽、hero 310、海报 2 列、sheet 窄版。
- 1600：6 列海报、`.poster.extra` 显示、app 侧栏 260。
- 2000：浏览器条 900。

---

## 6. JS 架构（供迁移还原行为）

- IIFE 单文件、无依赖（L1890）。
- 工具：`$`/`$$`（L1893–L1894）、`clamp`（L1927）。
- 玻璃：`decorate`/`measure`/`bootGlass`（L1929–L1949）。
- toast：`toast(text)`（L1952–L1976）。
- 分段：`buildSeg(dock, ind)`（L1978–L2073），返回 `{refresh, index}`，派发 `segchange`。
- 按压：`[data-press]`（L2075–L2083）。
- 开关：`initSwitch`（L2085–L2114）。
- 弹层：`showPop/closePops` + 外部 pointerdown + Esc（L2116–L2165）。
- 排序：改 DOM 顺序 + toast（L2167–L2188）。
- 搜索/筛选：即时过滤，标题/副标题/空态切换，`/` 聚焦，Esc 清空，Enter 打开第一张（L2190–L2237）。
- 分类：`segchange` 切副标题 + 重放入场（L2239–L2258）。
- 轮播：拖拽/按钮/分页/自动播放（L2260–L2347）。
- 弹层：上滑/下拉/遮罩/×/Esc（L2349–L2424）。
- 玻璃球：`pbtn, iconbtn.dark, #bellBtn, #sheetClose` 注球（L2426–L2449）。
- 侧栏：`#railToggle`（L2451–L2461）。
- 步进器（L2463–L2488）、勾选（L2490–L2499）、其余小交互（L2501–L2560）。

---

## 7. Scene adaptations（为浅色场景做的改动，必须保留）

1. `.glass` 白底 4% → **15%**（L107 注释、L112）：浅色场景里 4% 几乎看不见。
2. `.userbtn`/下拉触发器白底 10% → **22%**（L518–L520）：奶白页头上不糊。
3. `.btn.solid` 白 20% → **68%**（L200–L203）：近黑大图上 20% 分不出主次。
4. `.app`/`.panel` 用渐变而非纯白（L502、L568）。
5. `html .sheet` 文字改白（L1078–L1085）：弹层压在深色海报上。
6. `.lift` 外投影给浅色场景一个落地影（L138–L143）。
7. 场景本身用米色照片式模糊底 + 噪点，而不是 DS 的演示背景（L49–L104）。

> 这些是“厚薄”调整，配方结构不变；迁移时不能用“更接近”的灰度替代，必须按上面的数字。

---

## 8. 与任务书的冲突（需你裁决）

| 任务书说法 | 文件实际 | 证据 | 影响 |
|---|---|---|---|
| toast 是深色玻璃 + 浅色文字 | toast 是**白 10% 玻璃 + 深色字** `var(--ink)` | L1026–L1029 | 迁移后 toast 会是浅底深字；若强行改深色，就不是 1:1 |
| 侧栏收起 56×336 | **56×348** | L630 | 12px 高差，影响展开前的高度与居中 |
| 6px 黑膜 | moviesgo 的黑膜是**铺满整面**的黑 12/2/12 渐变（padding 0），6px 环只存在于 `liquid-glass-ds.html` | L128–L130 vs DS L96–L100 | “6px”若写死会改变面板边缘观感 |
| 导航/按钮/toast 描边 1px | 1px 只覆盖 `.btn`、`.seg .ind`、`.tag`、`.ghost`、`.toast`、`.frost`；`.iconbtn`、`.select-btn`、`.field`、`.userbtn`、`.stepper` 是 **2px** | 1.6 节 | “所有按钮 1px”会改掉图标钮/下拉/输入 |
| 下拉/详情弹层“深色玻璃” | 填充是白 4%；深色观感来自背后深色海报/hero + 黑膜 | L1063–L1077 + 1440 实测 | 放到浅色背景上会变成“白玻璃白字”，必须决定是否保留原样 |

其余特例与文件一致：下拉触发器 32（L258）、勾选未选 85%（L1201）、分页当前 34% 球（L1183）、展开 224（L636）、文字延迟淡入（L642/L673）、筛选“类型或 / 类型与年份与”（JS L2205–L2209）。

---

## 9. 追溯索引

| 区块 | 行范围 |
|---|---|
| tokens | L13–L31 |
| 场景 | L49–L104 |
| 玻璃 / 磨砂 / lift | L106–L166 |
| 按钮 / 图标钮 / 标签 / 胶囊 | L168–L392 |
| 下拉 / 开关 | L394–L462 |
| 外壳 / 顶栏 / 侧栏 | L464–L765 |
| 轮播 / 海报 / CSS 画面 | L767–L989 |
| 弹层 / toast | L991–L1048 |
| 动效与细节 | L1050–L1103 |
| 响应式 | L1105–L1167 |
| 分页 / 筛选 / 步进器 | L1169–L1233 |
| 结构 HTML | L1236–L1887 |
| JS | L1889–L2573 |
