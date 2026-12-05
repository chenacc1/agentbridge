# 严格对齐实施记录（liquid glass → AgentBridge）

> 基准：`moviesgo-glass.html`（SHA-256 `76D283…2D35D7`）。
> 目标：`AgentBridge` 前端（纯 HTML/CSS/JS，无构建，无新依赖）。
>
> **第二轮补全**：上一版只覆盖了按钮/输入/弹层的材质，漏了圆球按钮、按钮高光、
> 配对/返回/预览面板、图标尺寸；本版已补齐，见第 6 节。

## 0. 第二轮补齐清单

| 缺的东西 | 补法 | 实测 |
|---|---|---|
| 圆球型按钮 | JS 给 `.icon-button/.send-button/.drawer-toggle/.quick-nav-btn/.attach-button` 注入 108 玻璃球，`--k = 实际宽度/108`，宿主清空背景/模糊/描边 | 9 个宿主：44→.4074、42→.3889、48→.4444 |
| 按钮高光 | 复制源文件 `#capBlur/#capP0/#capP1/#capShape/#capHl`，JS 注入 `svg.btn-hl`（38×29，left/top −3） | `.primary/.secondary/.danger` 全部带高光 |
| 按钮图标尺寸 | 按钮 16、图标钮 18（源 L199/L243） | 覆盖全局 `svg{20}` |
| 其余面板 | `.pairing-strip`、`.return-entry`、`.preview-banner` 套玻璃层；`.session-error` 套磨砂胶囊 | 玻璃层 15% + 22/130 + 双层 gl-ring |
| 动态渲染的按钮 | MutationObserver 节流 120ms，只对“还没有球且已有宽度”的宿主补装饰 | 会话异步渲染后发送/附件/快捷导航也能得到球 |
| 首屏焦点环 | `setDrawerOpen(false)` 只在“确实开过”时把焦点还给汉堡，避免首屏一直挂焦点环 | 首屏无多余 outline |

## 1. 已对齐的参数（源值 → 目标 computed）

| 组件 | 源参数（行号） | 目标 computed | 结论 |
|---|---|---|---|
| 玻璃本体 | 白 15%（L112）+ `blur(22px) saturate(130%)`（L113） | `rgba(255,255,255,0.15)` + `blur(22px) saturate(1.3)` | ✅ |
| 玻璃内阴影 | `-2/10 white .7` + `8/15 gray .18`，按 `--mk`（L116） | `--mk:1` 时同值 | ✅ |
| 玻璃黑膜 / 亮边 | gl-ring i1 满铺黑 12/2/12 multiply；i2 2px×`--mk` 白边（L120–L134） | 注入两层元素，`padding:2px`（mk=1）、`mask-composite:exclude` | ✅ |
| 按钮 | 44 高 / r51 / 13.5 400 / 白 .10 / 14-110 / 三阴影 / 1px 七段（L171–L188） | 44 / 51 / 13.5 400 / .106 / 14-1.1 / 三阴影 / 1px | ✅ |
| 主按钮 | `.solid` 白 68%（L212） | `.primary-button` 白 .68 | ✅ |
| 图标钮 | 42 / 50% / 白 .22 / 14-110 / inset 10 白 .18 / 2px（L223–L233） | `.icon-button` 42 / 50% / .216 / 14-1.1 / inset 10 / 2px | ✅ |
| 输入 | 42 / r46 / 白 .20 / 14-110 / 三阴影 / 2px / 12.5（L332–L344） | 42 / 46 / .20 / 14-1.1 / 三阴影 / 2px 实色 / 12.5 | ⚠️ 环为实色（见 3.1） |
| 分段轨道 | 46 / padding 4 / gap 4 / r46（L288–L291） | 46 / 4 / 4 / 46 | ✅ |
| 分段选项 | 38 高 / r46 / 14.5 420（L293–L298） | 38 / 46 / 14.5 420 | ✅ |
| 分段滑块 | 38 / r51 / 白 .10 / 三阴影 / 1px（L303–L327） | 38 / 51 / .10 / 三阴影 / 1px | ✅ |
| 开关 | 64×40 / r20 / 白 .10 / 三阴影（L436–L446） | 64×40 / 20 / .10 / 三阴影 | ✅ |
| 开关球 | 34 的 108 玻璃球，`--k .3148`（L461、L588） | 注入 `.mini>.gball`，34 / .3148 | ✅ |
| 开关行程 | `width-6-knob` = 24（L2092） | `translateX(24px)` | ✅ |
| 标签 | 24 / r46 / 白 .20 / 10.5 / 1px（L372–L388） | 24 / 46 / .20 / 10.5 / 1px | ✅ |
| 下拉触发器 | 32 / r46 / 白 .22 / 2px / 12.5（L256–L268） | 32 / 46 / .22 / 2px / 12.5 | ✅ |
| 25 面板 | 白 .04 / 18-125 / 26 / padding 6 / 白字（L1063–L1071） | .04 / 18-1.25 / 26 / 6 / 白字 | ✅ |
| 弹层行 | 40 / r20 / 13 400 / 白 .72（L406–L408） | 40 / 20 / 13 400 / 白 .72 | ✅ |
| 底部弹层 | 白 .04 / 18-125 / 34 上圆角 / 6 20 20 / 白标题（L998–L1013、L1073–L1085） | 同值 | ✅ |
| Toast | r46 / 10 16 / 12 400 / 深字 / 白 .10 / 1px / 4px 青点（L1026–L1047） | 同值 | ✅ |
| 抽屉卡 | `.panel` 24→12、r26、padding 13、`.lift`（L565–L583） | 24→12 / 26 / 13 / lift | ✅ |
| 弹簧 | 620/30、380/30、260/18、320/24、430/30、150/7、340/30、360/26、520/24、500/22 | 未改，逐项沿用 | ✅ |

## 2. 验证

- `node scripts/verify-workspace-ui.mjs`：PASS（已改为按皮肤断言：liquid 卡片 r26、无模糊；sx 仍 r20、与弹层同模糊）。
- `node scripts/verify-responsive.mjs`：PASS（320–430 无横向溢出）。
- 交互实测：按压 .950→1.000；分段拖拽落到 30、滑块 206.7px 对齐第三段；点击回 5、滑块 4px；开关压扁 0.817→1.000；弹层下拉关闭；Toast 0.738→1.000。
- 计算值：见上表，`getComputedStyle` 读取。

## 3. 偏差清单

### 3.1 输入框 2px 环是实色，不是七段渐变
- 原因：源文件把环画在 `.field` 容器的 `::after` 上；本项目的输入是独立原生控件，不能挂伪元素。
- 影响：2px 环少了渐变里的明暗变化，宽度与颜色接近。
- 解决需要改 DOM（给每个输入加 wrapper），按“不擅自改结构”的约定留待确认。

### 3.2 按钮左上角的 `btn-hl` 高光未实现
- 源文件每个 `.btn` 内嵌 52×39 的模糊高光 SVG（L197、L1253–L1256）。
- 影响：按钮少一层角部高光；其余材质不变。
- 需要把 SVG 复制进目标或改由 CSS 渐变模拟（会与源值有差），待确认。

### 3.3 目标端专有尺寸保留
- `.drawer-toggle` 44（源图标钮 42）、`.send-button` 48、`.quick-nav-btn` 44：这些是目标应用的触控组件，源文件没有对应物，保留原尺寸，只套用图标钮的材质与 2px 环。
- `.return-actions .secondary-button` 手机端 34 高（可折叠窄条），与源文件无关，保留。

### 3.4 弹层白字在浅色背景上不可读
- 源文件 25 面板是白 .04 + 白字，它的深色观感来自背后的深色海报/hero；本项目的弹层悬在浅色对话上，白字只剩 1.1–1.6:1。
- 这是“严格照抄参数”的直接后果，**需要裁决**（见第 4 节）。

### 3.5 小尺寸触控目标
- 下拉触发器 32、标签 24 等按源值落地；低于 44px 触控建议。是否扩热区待裁决。

### 3.6 没有对应物的组件未移植
- hero 轮播、海报网格、预告卡、继续观看、侧栏 56↔224、筛选勾选、步进器、分页球：目标应用没有这些页面结构。它们的参数已写入 `tokens.json` / `design-system.md`，等有对应视图时再实现。

### 3.7 目标端自有排版未改
- 会话标题、抽屉标题等保持原有 italic 800；已对齐的是设计系统组件（按钮 13.5/400、标签 10.5/400、弹层行 13/400、输入 12.5/400、Toast 12/400）。

## 4. 待裁决（各两套方案）

### A. 25 面板文字颜色
1. **保持严格**：白 .04 + 白字（现状）。与源页面逐值一致；浅色背景上正文对比约 1.2:1。
2. **套用源文件自己的场景适配**：材质不变，浅色宿主下文字改回 ink（深色）。源文件第 7 节记录过同类做法（`.sheet` 压深色海报时把文字改白）。对比回到 6:1 以上。

### B. 触控尺寸
1. **保持严格**：触发器 32、标签 24。
2. **视觉不变、热区扩到 44**：用透明伪元素或 padding 外扩，外观仍 32/24，点击区 44。

### C. 按钮高光
1. 复制源 SVG（最接近 1:1，增加 DOM）。
2. 用 CSS 渐变近似（不改 DOM，但值不是源值）。

## 5. 复现

```bash
npm start
# 浏览器打开后，抽屉底部「外观」可在液态 / 磨砂之间切换
node scripts/verify-workspace-ui.mjs
node scripts/verify-responsive.mjs
```


## 6. 第二轮后的偏差（更新）

- **按钮高光已实现**（上一版列为未做，已移除）。
- **圆球按钮已实现**：9 个宿主；分页球、勾选球、侧栏球在目标端没有对应视图，未移植。
- **输入框 2px 环仍是实色**：原生控件不能挂伪元素，需要加 wrapper 才能画七段渐变环。
- **25 面板白字在浅色背景不可读**：仍是待裁决项（保持严格 vs 按源文件的场景适配改深色）。
- **下拉触发器 32、标签 24**：严格按源值，低于 44 触控建议。
- **目标端专有尺寸**：汉堡 44、发送 48、快捷导航 44、返回条按钮 34，保留。
- **没有对应视图的组件**：hero、海报、预告、继续观看、侧栏 56↔224、筛选、步进器、分页。

## 7. 按钮改按 DS `.btn`（磨砂胶囊）参数

依据 `liquid-glass-ds.html` L328–L350，而不是 moviesgo 的 `.btn`（L171–L218）：

| 参数 | DS `.btn` | 目标 computed / CSS |
|---|---|---|
| 高 / 圆角 | 44 / 51 | 44 / 51 |
| 内边距 | `0 22px` | `0 22px` |
| 字体 | `400 14px/1` | 14px 400 |
| 文字色 | `rgba(15,32,52,.92)` | 同值 |
| 底 | 白 10% | 同值 |
| 模糊 | `blur(14px) saturate(110%)` | 同值 |
| 阴影 | 20/20/28 + −3/12 白 .55 + 10/15 灰 .25 | 同值 |
| 描边 | **2px** 七段（L333） | 2px |
| 高光 | `btn-hl` 38×29（L335） | 同值 |
| 焦点 | `outline rgba(190,240,255,.9) 2px` offset 3（L339） | 同值 |
| 禁用 | `opacity .4` + `backdrop-filter:none`（L347） | 同值 |
| 按下 | Spring 620/30 → 0.95（L1986–1992） | 同值 |
| hover | 文字转白（L337） | **保留深色字**，底加深到 18% |
| 主按钮 | `.sel` 白 20% + 白字（L342） | moviesgo `.solid` 白 68% + 深色字 |

唯一未 1:1 的是 hover / 主按钮的文字颜色：DS 的场景是深蓝，白字成立；本项目是浅色照片底，白字对比约 1.05:1。改回严格只需把 `color` 两行换成 `#fff`。

## 8. 背景换成参考页场景

- 复制 `moviesgo-glass.html` L1286–L1299 的场景 DOM（4 团柔光 `.blob`、5 个家具剪影 `.room`、`.sheen`、`.grain`、`.veil`）与 L49–L104 的 CSS，逐值原样。
- 只在 `html[data-skin="liquid"]` 下显示；`body::before`（照片）与 `body::after`（0.58 白纱）在液态下 `content:none`，磨砂皮肤仍保留照片。
- 场景 `position:fixed; inset:0; z-index:-2`，本身不含图片，无网络请求。
- **不加白纱（用户决定）**：场景保持 moviesgo 原样。正文直接压在最暗处时对比不足：实测 3.25 / 2.84 / 2.37:1（中段/下段/右下角，`#14141c` 对背景取样）。这是已知代价；如日后要读，只能给正文区域单独加底板，不再动场景。
- 验证：`verify-workspace-ui` 已按皮肤区分背景断言（liquid 只查 `.scene` 的存在、定位与铺满，不再要求纱）；`verify-background-scrim` 固定测 sx 的照片+白纱；`verify-responsive` PASS。
- 性能提示：场景是 10 个固定模糊层（blur 38–56px），静态不重绘，但会占一层 GPU 纹理；低端机若掉帧，可把 `.blob/.room` 的 blur 换成预渲染图。

## 9. 按钮高光变"脏灰"的根因

- 现象：`刷新状态 / 同步历史` 左上角是一团灰黑污迹，而不是参考页的柔光。
- 根因：本项目全局有 `svg{fill:none;stroke:currentColor;stroke-width:1.8}`（styles.css L141），源文件没有这条全局规则。这条线把 `.btn-hl` 里 `<use>` 引用的高光路径描了一圈 1.8px 的深色边，再被 4px 模糊放大成污迹。
- 修复：`html[data-skin="liquid"] .btn-hl{fill:none;stroke:none}`，只清描边，高光仍吃 `#capHl` 的白色渐变。
- 复核：按钮 computed 与 DS 逐项一致——44 / `0 22` / 51 / 14px 400 / `rgba(15,32,52,.92)` / 白 10% / 14-110 / 三阴影 / 2px 环；`.sel` 的差异仍是文字颜色（见第 7 节）。

## 10. 区块面板：配对卡 = `.app` 玻璃窗口；返回条/预览条 = `.panel`

- **配对卡**（唯一的大容器）：按源文件 `.app`（L498–L504）+ `.glass`（L110–L117）+ `.lift`（L138）逐值实现——`linear-gradient(180deg, rgba(255,255,255,.22), rgba(255,255,255,.08) 38%, rgba(255,255,255,.14))`、圆角 44、内边距 18/20、`blur(22px) saturate(130%)`、两层玻璃环（黑膜 + 2px×`--mk` 亮边）、两条内阴影 + `0 26px 60px -34px`。
- 之前 v1 套 `.glass`（15% 平底）发灰、v2 套 `.panel`（24→12、26 圆角）又偏纸片；现在按“窗口”角色用 `.app`，与源文件的窗口同一配方。
- **返回条 / 预览条**仍是区块面板 `.panel`：24→12、26 圆角、无模糊、无描边、`.lift`；与抽屉通知卡同一配方。
- 三个选择器里只有 `.pairing-strip` 重新加入 `GLASS_HOSTS`（注入玻璃环、测 `--mk`）；另外两个不再注入，并保留隐藏兜底。
- 配对卡内容内边距改成 18/20（`.app` 的值），其余布局（flex/gap/max-width）保持应用自己的。

## 11. 面板边界多出一圈 1px 描边的根因

- 现象：配对卡、输入区、下拉、通知卡的外沿都有一条清晰的 1px 边，像描了边框。
- 根因：sx 皮肤的共享 Rim 伪元素（`.pairing-strip::before` 等，L152–L180：四条 1px inset 线 + 顶部 2px 光环）在液态皮肤下没有关掉。液态层换了材质、加了 `.gl-ring`，但旧 Rim 仍在，于是「黑膜 + 2.3px 亮边 + 1px 硬边」三层叠在一起。
- 修复：在液态作用域里把这些伪元素设为 `content:none`——`pairing-strip / return-entry / composer / glass-popover / drawer-card` 的 `::before`（Rim）与 `::after`（光环）。边缘只保留 `.gl-ring` 的黑膜与亮边。
- 影响面：这五类容器之前都多一条边；现在与参考页一致（参考页 `.glass` 明确 `::before/::after{content:none}`，只有 gl-ring）。

## 12. 透明度调整（按用户要求提高）

| 层 | 原值 | 现值 |
|---|---|---|
| 玻璃底 `--lg-glass-bg` | 白 15% | 白 10% |
| 配对卡 / 抽屉 `.app` 渐变 | 22 / 8 / 14 | 15 / 5 / 9 |
| 区块面板（通知卡 / 返回条 / 预览条） | 24 / 12 | 17 / 8 |
| 25 面板（下拉 / 底部弹层） | 白 4% | 不变（已是参考页原值） |
| 磨砂胶囊 | 白 10% | 不变 |

代价：文字直接压在更透的玻璃上，暗部对比下降。配对卡实测：顶部 11.4:1、中部 5.9:1、**底部 3.47:1**（低于 AA）。需要的话可回退到中间档：玻璃 12%、渐变 18/6/10、面板 20/10。

## 13. 滚动条统一

- 之前用的是 sx 全局样式：10px 宽、白→灰渐变滑块、`3px solid #cfcfcf` 外圈（styles.css L139–L140），在玻璃上像一根塑料条。
- 现在是磨砂玻璃滑块：8px 宽、`rgba(255,255,255,.58)→.30` 竖向渐变、1px 白边、内高光 + 极淡暗晕；hover 提亮到 .72。webkit 伪元素不能挂 `backdrop-filter`，所以用「半透明白 + 内高光 + 细分隔边」模拟磨砂，而不是真模糊。
- Firefox 用 `scrollbar-width:thin` + `scrollbar-color: rgba(255,255,255,.48) transparent`（`@supports not selector(::-webkit-scrollbar)` 隔离）。
- 注意：截图脚本原先带 `--hide-scrollbars`，所以之前一直看不到滚动条；已去掉该参数再验收。

## 14. 展开的侧边栏 = 参考页 25 面板（无深色底）

- 参考对象：moviesgo 的 `.popover`（L1063–L1071）——白 4%、`blur(18px) saturate(125%)`、两条内阴影、gl-ring 黑膜 + 亮边。
- 抽屉现在是同一组参数：`background: rgba(255,255,255,.04)`、`blur(18px) saturate(125%)`、`inset -2/10 白 .7` + `inset 8/15 灰 .2`，圆角 `0 26 26 0`。
- **去掉了所有深色层**：上一版的 74/58% 深色填充、以及 `body::before` 的深色背板都已删除。玻璃是真正 96% 透明，场景透过 `blur(18px)` 呈现磨砂效果。
- 文字回到深色（ink 系）：参考图的白色文字成立的前提是它压在深色 hero 上；没有深色背景后，4% 玻璃在浅色场景上是浅底，白字对比约 1.4:1。材质的参数没变，只有文字颜色随场景。
- 手机端的 `.drawer-mask` 保留——它是覆盖式抽屉的遮罩（避免下层正文透过玻璃叠字），不是面板填充。

## 15. 第三轮：按 layout-proposal.html 重构布局（当前实现）

前两轮只换了材质，页面骨架仍是旧的「顶栏 + 工作区 + 抽屉」。本轮以
`layout-proposal.html` 为唯一基准重做骨架：

| 设计方案 | AgentBridge 落地 |
|---|---|
| `.scene`（4 团柔光 / 5 个家具剪影 / sheen / veil / grain） | `public/index.html` 原样搬入；照片与白纱层删除 |
| `.stage > .app.glass.lift` 一张窗口 | `#app.stage > main.app.glass.lift`，桌面 `calc(100dvh - 40px)`、圆角 44 |
| `.bar`（品牌球 + 状态胶囊 + 机器名） | 同结构；`.machine-name` 点击打开「连接与设备」 |
| `.body` 240px + 1fr | `#agent-drawer` 即 `.side`，宽屏常驻、≤980 滑出 |
| `.panel`（白 24→12、r26、lift） | Agent 卡、项目卡、通知卡、对话面板、空态 |
| `.hero`（深色底、38px 标题、eyebrow、meta、acts、conic 光谱边） | `#session-hero`；会话状态、摘要、模型/控制信息、接管/停止 |
| `.session-tools` + `.tool-panel` | 模型/推理选择、自动放行；弹层 r26、blur 18/125、内阴影 |
| `.talk` + `.msg`（64px 标签列）+ `.approval` | 事件流改为「标签列 + 正文」，审批卡 26 圆角 + 代码块 + 右对齐按钮 |
| `.composer.frost` | 附件/语音/输入/发送；44px 触控 |
| `.dock`（手机滚动后吸顶） | 手机滚过 80px 出现；汉堡固定左上，抽屉打开时让位 |
| `.mdrawer` / `.mmask` | 抽屉 59 / 遮罩 58；真实指针点击已验收 |
| `.create-sheet` / `.conn-sheet` / `.toast` | 同一套材质与圆角 |

已知与设计稿的有意偏差：

1. **抽屉底不透明度**：设计稿是白 14% + blur；手机微信 webview 常没有 backdrop-filter，
   透过去会叠字。实现改成白 72% + blur（材质与圆角不变），弹层同样提高到 78%。
2. **hero 光效**：WebGL2 五阶段画布在宽屏和手机都启动；圆角读取 hero 的实际
   `border-radius`。`prefers-reduced-motion` 或没有 WebGL2 时保留 CSS 的 conic 光谱边缘。
   引擎文件在 `public/liquid-engine.js`。
3. **手机汉堡按钮**：设计稿里它在 `.bar` 内；实现改成 `position:fixed` 钉在左上角（16/16，
   44px），滚过之后仍可打开抽屉，与 `.dock` 的 46px 内边距对齐。桌面隐藏。
4. **桌面侧栏保留了会话标题与搜索**：设计稿的宽屏侧栏只有 Agent/项目两张卡；本应用要在
   任意数量会话里导航，搜索是必要功能，因此保留在同一个 240px 列里。
5. **对话里的时间戳**：设计稿的 `.msg` 没有时间；实现把时间放在正文末尾（9px mono），
   标签列仍然只放「你 / Agent / 工具完成」。
6. **quick-nav（置顶/置底）**：设计稿没有，应用原本有；保留为右侧磨砂胶囊，44px 触控。

验证：`verify-workspace-ui`、`verify-responsive`、`verify-message-blocks`、
`verify-mobile-transcript`、`verify-features`、`verify-model-control`、`verify-questions`、
`verify-attachments`、`verify-quick-nav`、`verify-background-scrim` 全部 PASS（后两个已按
新骨架改成场景断言）。

## 16. 圆球组件复核（用户反馈：球体不像设计稿）

**现象**：输入区的附件/语音圆钮是一块平的半透明白圆，看不到顶光、玻璃边缘和按压反馈。

**两个真因**：

1. `.ballbtn` 宿主上还留了一条渐变兜底（`background: linear-gradient(...)`）。设计方案
   L145–L146 明确要求宿主 `background:none; box-shadow:none; backdrop-filter:none`，
   球体只由 `.ball` 的四层子元素负责。这层兜底把球压成了一块均匀的白片。
2. `skin.js` 引入 `/liquid-engine.js`，但 `src/server.js` 的静态文件表没有登记它，
   import 404 后**整个 skin.js 不执行**：球体注入、吸顶条、按压全部静默失效。
   页面不报错，所以看起来只是“球没做好”。

**对齐后的参数（逐值来自 layout-proposal.html）**：

| 项 | 值 |
|---|---|
| 宿主 | 透明、无模糊、无描边、无投影；`border-radius:50%`，球体铺满 |
| `.gb-body` | `linear-gradient(165deg, white .09, white .016 52%, white .07)` + 4 条阴影 + `blur(10px) saturate(105%)` |
| `.gb-e8` | 35.5%×58.8% @ 17.5%/3.9%，blur 2.6，rotate 45，白 20% |
| `.gb-e10` | 17.4%×32.4% @ 20.9%/11.6%，blur 2.6，rotate 45，白 15% |
| `.gb-e9` | 9.4%×15.5% @ 21.2%/16.3%，blur 1.4，rotate 45，白 80% |
| 输入区尺寸 | 42×42（设计稿 `.composer .ballbtn`）；抽屉/图标钮 42；手机汉堡 44；快捷导航 44 |
| 悬停 | `.ball` 亮度 1.08 |
| 按压 | 共享 rAF 弹簧 620/30：球钮缩到 .94，普通按钮 .95；松手回 1 |
| reduced-motion | 直接跳到目标值，不做过程 |
| 开关球 | 34×34 也换成同一套 `.ball` 四层，行程 24 不变 |
| 其余圆形按钮 | 连接弹层关闭钮 `iconbtn ballbtn`；右侧置顶/置底改 `.quick-nav-btn.ballbtn`，宿主清空底色与投影 |

审查口径：页面里凡是用于主要操作、`border-radius:50%` 的**玻璃球按钮**都必须挂
`.ballbtn` 并用同一套 `.ball -> .gb-body/.gb-e8/.gb-e10/.gb-e9` 四层；状态点、头像、
缩略图、loader、配对页圆形 logo 和 22px 附件移除小按钮不属于球钮，保持各自形态。
当前实测：输入区 3 个、抽屉/弹层关闭 3 个、品牌 1 个、手机汉堡 1 个、快捷导航 2 个，
宿主都是 `background: rgba(0,0,0,0)`、`box-shadow: none`，每个球恰好 4 层。

**固定下来的回归测试**：

- `test/server.test.js` 新增「the shell serves the glass-ball engine and versions the module
  skin.js imports」：验证 `/liquid-engine.js` 可访问、`skin.js` 的 import 带 10 位内容哈希、
  带版本时 `immutable`、不带版本时 `no-store`。这样静态表再漏文件会直接红。
- 浏览器实测：宿主背景 `rgba(0,0,0,0)`、背景图 `none`、阴影 `none`；每个宿主恰好 4 层；
  悬停 `filter: brightness(1.08)`；按下 80ms 时 scale ≈ .945，稳定 .94，松手回到 `none`。

## 17. 背景复核（用户反馈：背景不像设计稿）

**根因**：设计稿只在 `body` 上写 `background:#cfcfcf`，`html` 没有背景。这样 `body` 的底色
会传递到画布，`z-index:-2` 的 `.scene` 才能画在它上面。实现里多写了一条
`html { background:#cfcfcf }`，`body` 的底色不再传递，于是 `body` 作为一块不透明背景
**盖住了整个场景层**；`.app` 的 `backdrop-filter` 看到的只是平面灰，背景自然不像设计稿。

**修复**：

1. 删除 `html` 背景，恢复设计稿的 `body:#cfcfcf` + `.scene{z-index:-2}` 组合；
   `verify-workspace-ui` 的根色断言改成“液态皮肤检查 `body` 底色”，磨砂皮肤才检查 `html`。
2. 窗口的 `blur(22px) saturate(130%)` 从 `.app` 移到与窗口同 inset / 同圆角的兄弟层
   `.app-blur`。原因是 `.app` 上的 `backdrop-filter` 会成为 `position:fixed` 子元素的包含块，
   抽屉、弹层、吸顶条会被锁进窗口（上一版为此在手机上去掉了窗口模糊）。现在窗口材质
   与设计稿一致，fixed 定位不受影响；手机端窗口也恢复模糊。
3. hero 的 WebGL 光效不再只限宽屏：手机也按同一套 `LIQUID_SPEC` 渲染，画布圆角取 hero
   的实际 `border-radius`；`reduced-motion` 或 WebGL2 不可用时仍有 CSS conic 光谱边。
4. 场景本身的 4 团柔光、5 个家具剪影、`sheen`、`veil`、`grain` 逐值未改。

**验证**：`verify-workspace-ui`、`verify-responsive`、`verify-background-scrim`、
`verify-quick-nav` 全 PASS；`html` computed 背景为透明、`body` 为 `rgb(207,207,207)`，
场景 fixed + 四边 0；手机 hero 画布已出现；抽屉/遮罩/快捷导航仍按视口定位。

## 18. Toast 复核（用户反馈：提示条不像设计稿）

**现象**：`状态已刷新` 是一块接近实心的白胶囊，没有磨砂玻璃的透光和内阴影。

**根因**：设计稿 `.toast` 是白 10% + `blur(14px) saturate(110%)`；实现里为了“看得清”
把底色提到白 72%。另外用 `[hidden]` 控制显隐，`display:none` 会跳过设计稿的
`.24s opacity/transform` 过渡，所以只有出现、没有入场位移。

**对齐后的参数（L358–L371 逐值）**：

| 项 | 值 |
|---|---|
| 底色 | `rgba(255,255,255,.10)` |
| 模糊 | `blur(14px) saturate(110%)` |
| 圆角 / 内边距 | 46px / 10px 16px（手机不再缩小） |
| 字号 / 颜色 | 12px / `var(--ink)` |
| 阴影 | `20/20/28 rgba(0,0,0,.06)` + 两条 `inset` 白/灰 |
| 描边 | 1px 七段渐变（`::after`） |
| 位置 | 底部 26px，水平居中，入场 `translateY(12px) → 0` |
| 动效 | `.24s var(--ease)` 的 opacity + transform |
| 显隐 | 常驻 DOM，`.show` 切换；不再用 `[hidden]` |
| 交互 | `pointer-events:none`，不挡住底下的按钮 |

唯一有意保留的差异：`z-index` 用 90 而不是设计稿的 70。本应用的「连接与设备」弹层是
z81，复制入口/安全停止等反馈都在弹层里触发；z70 会被弹层盖住，看不见反馈。

浏览器实测（桌面 1440、手机 390）两者均为：背景 `rgba(255,255,255,0.1)`、
`blur(14px) saturate(1.1)`、圆角 46、padding 10/16、字号 12、三条阴影、1px 环、
`pointer-events:none`、`.24s` 过渡、透明度 1、`translate(-50%,0)`、距底 26px。

## 19. Hero 面板复核（用户反馈：面板容器不像设计稿）

**参数偏差**（对照 layout-proposal L195–L254、L452–L475）：

| 项 | 设计稿 | 上一版 | 现在 |
|---|---|---|---|
| 圆角 | 40（所有宽度） | 40 / ≤980 28 / ≤560 24 | 40 |
| `.in` 最大宽度 | 620 | 660 | 620 |
| `.in` 内边距 | 26/32；手机 18 | 26/32；手机 18；≤560 15 | 26/32；手机 18 |
| 标题 | 38；手机 26 | `clamp(26,3.6vw,38)`；≤560 23 | 38；手机 26 |
| 摘要字号 | 11.5 | 手机 11 | 11.5 |
| 摘要两行截断 | `.hero-desc` 2 行 | 2 行 | 2 行（保留） |

**内容偏差**：摘要直接取了最后一条消息的原文，只去掉代码围栏和反引号，
所以 `**…**`、`## 结果`、`|---|` 这类 Markdown 语法会原样进入 hero。现在
`heroSummary()` 只取第一条非标题、非表格的正文行，再去掉加粗/斜体/行内代码/
链接/HTML 标记，最后压成 120 字以内的一行。超长会话名仍保留两行截断，
避免把面板撑高（设计稿没有这条，是对实际会话标题长度的兜底）。

**行数也对齐设计稿**：`#usage-line` 并进 `.session-meta` 同一行（mono 9.5，
用 `·` 分隔），不再单独占一行；`#control-status` 只有“别的设备正在控制”时显示，
自己控制或尚未取得控制权时由输入框占位说明。这样常见状态下 hero 就是
「状态 + 标题 + 摘要 + 一行 meta + 动作」，与设计稿一致。

浏览器实测：桌面圆角 40、min-height 240、`.in` 620 / 26×32、标题 38 / 行高 40.28、
摘要 11.5 / 2 行；手机圆角 40、min-height 0、`.in` 18、标题 26、摘要 11.5；
摘要在同样的消息上输出 `GitHub 已能连上，全部补推完成。`。

## 20. 自动放行面板复核（用户反馈：容器参数不严格）

对照 layout-proposal L435–L450（`.tool-panel`）与 L445–L448（`.seg`）：

| 项 | 设计稿 | 上一版 | 现在 |
|---|---|---|---|
| 底色 | 白 4% | 白 78% | **白 4%** |
| 模糊 | `blur(18px) saturate(125%)` | 同 | 同 |
| 圆角 | 26 | 26 | 26 |
| 内边距 | 6 | 10 | **6** |
| 最小宽度 | 210 | 固定 300 | 300（放行范围的开关需要，min-width 仍成立） |
| 外阴影 | `0 24 48 rgba(20,16,12,.12)` | `.22` | **`.12`** |
| 与触发器间距 | 8 | 6 | **8** |
| 分段高度 | 26 | 30 | **26** |
| 「开始放行」 | 34 高、`0 16`、12px、按内容宽 | 38 高、整行 | **34 / 0 16 / 80 宽** |
| 可见「放行时长」标签 | 无 | 有 | **隐藏**（分段自身有 aria-label） |
| 底部到期说明 | 无 | 独立一行 | 并入顶部 `.tool-note`，不再多占一行 |

保留的差异：设计稿的自动放行面板只有「说明 + 时长分段 + 开始放行」；本应用多一个
「放行范围（包含全部工具 / 只放行 shell）」开关，这是产品功能，不是材质参数，所以保留。

实测：背景 `rgba(255,255,255,0.04)`、`blur(18px) saturate(1.25)`、圆角 26、padding 6、
外阴影 `.12`、与触发器间距 8、分段 26 高、按钮 34 高 / 80 宽 / padding 0 16。

**透明效果真正生效的前提**：弹层原本在 `.app` 里面，而 `.app` 是 `isolation:isolate` 的
玻璃窗口，会切断 `backdrop-filter` 的背板——4% 白 + `blur(18px)` 只剩“透明”，没有磨砂。
现在所有 `.glass-popover` 在启动时挂到 `body` 下，定位仍由 `placePopover()` 按视口计算；
模型/推理选择器的「点外面关闭」补上了 `.picker-panel` 判断，避免点搜索框就收起；
模型不受支持时主动隐藏两个选择器面板。实测弹层父节点为 `BODY`，4% 白和 18/125 模糊都保留。

## 21. 侧边栏复核（用户反馈：抽屉面板透明效果没有实现）

设计稿 `.mdrawer`（L298–L305）：白 14% + `blur(18px) saturate(125%)`、`0 26 26 0` 圆角、
padding 14、内阴影 + `0 26 60 -34 rgba(0,0,0,.5)`；里面的 Agent/项目卡是 `.panel`
（白 24→12、26 圆角、13 内边距）。遮罩 `.mmask` 是 `rgba(8,12,20,.5)`。

上一版把抽屉底色提到白 72% 来保证可读性，结果整块接近实心；而且抽屉仍在 `.app` 里，
`backdrop-filter` 拿不到窗口内容，14% 时也只会“透明”不会“磨砂”。

现在：

- 抽屉底色回到 **白 14%**，模糊 18/125、圆角、padding、阴影与设计稿一致。
- 手机上抽屉在启动/断点切换时挂到 `body` 下（桌面回到 `.body` 第一列），
  这样 `backdrop-filter` 能真正过滤窗口和场景；Agent/项目两张 `.panel` 也就透出后面的内容。
- 遮罩仍是设计稿的 `rgba(8,12,20,.5)`；抽屉上沿 0、右下 26 的圆角不变。

实测手机抽屉：背景 `rgba(255,255,255,0.14)`、`blur(18px) saturate(1.25)`、宽 343（88vw），
Agent/项目卡仍是 `.panel` 的 24→12 渐变；桌面侧栏仍常驻在 240px 列里，不受影响。

## 22. Hero 的 WebGL 复核（用户反馈：没有实现 WebGL？）

WebGL 已经实现：`public/liquid-engine.js` 是设计稿 L944–L981 的 `createLiquidRenderer`，
`skin.js` 在启动时用设计稿的配置创建画布；成功时 hero 会写 `data-renderer="webgl2"`。

**为什么截图里是纯深色**：上一版在 `skin.js` 里写了
`if (!hero || !main || REDUCED) return`。系统一旦开启“减少动态效果”，渲染器根本
不启动；但设计稿的 reduced-motion 只停动画和涟漪，液面本身仍要画。现在：

- 始终创建渲染器；`motion` 和 `ripple` 在 reduced-motion 下归零，引擎画一帧静态液面。
- 增加 CSS 兜底：`.hero:not([data-renderer="webgl2"])` 用三团 accent 径向渐变近似
  液面的暖/冷色；WebGL 启动成功后这条规则自动失效，没有 WebGL2 或渲染器加载失败时
  hero 也不会只剩一块纯黑。
- 如果桥接进程还没有重启，`src/server.js` 的 `/liquid-engine.js` 路由不存在，
  `skin.js` 的 import 会 404；这时 CSS 兜底仍在，但真正的液面需要重启一次 bridge
  才能加载（静态文件路由属于服务端代码）。

验证：正常环境 hero 有 `canvas` 且 `data-renderer="webgl2"`；`prefers-reduced-motion`
环境下画布仍存在，只是 `motion=0/ripple=0`；无 WebGL2 时 `data-renderer="css-fallback"`，
hero 显示静态 accent 渐变。

## 23. 顶部横栏复核（用户反馈：横栏参数与交互不严格）

对照 layout-proposal L401–L428 与 L987–L1041：

| 项 | 设计稿 | 上一版 | 现在 |
|---|---|---|---|
| 横栏尺寸 | 58 高 / 26 圆角 / padding 0 10 | 同 | 同 |
| 横栏背景 | 深色渐变 + `#211d18` + 内阴影 | 同 | 同 |
| 横栏液面 | `.liquid-surface` + `createLiquidRenderer(radius 26)` | 只有深色底 | **已挂 WebGL 画布** |
| 横栏按钮 | 36 高 / `0 16` / 12.5 / 白 10% / 三阴影 / **2px 七段描边** | 少了 2px 环 | **补齐** |
| 横栏按钮按压 | 同 `.btn` 620/30 回弹 | 无 | **补上** |
| 抽屉钮 | 独立 `.dock-drawer` 38×38 @ 18/20，z61 | 复用主汉堡 44×44 @ 16/16 | **独立 38 钮** |
| 内容左缩进 | 46（给 38 钮让位） | 46 | 46 |
| 出现条件 | `scrollY < 80` 或抽屉打开时隐藏 | 同 | 同 |
| 桌面 | 隐藏 | 隐藏 | 隐藏 |

手机实测：横栏高度 58、圆角 26、按钮 36 高；滚动过 80px 后出现，`#dock-drawer` 38×38
位于 18/20，主汉堡同时在 `body.dock-open` 下让位；横栏画布 `data-renderer="webgl2"`，
截图中能看到深色底上的暖/冷色液面。

## 24. 胶囊按钮复核（用户反馈：抽屉底部按钮仍不严格）

对象是抽屉底部的 `.mfoot .btn`（`.secondary-button`），对照 layout-proposal
L316–L317 与 L220–L254：

| 项 | 设计稿 | 上一版 | 现在 |
|---|---|---|---|
| 高度 | 44 | 42 | **44** |
| 字号 | 14 | 12 | **14** |
| padding | `0 12` | `0 12` | 同 |
| footer 上边距 | 10 | 2（手机 6） | **10** |
| 2px 七段描边 | 有 | 有 | 有 |
| 角部高光 | `btn-hl` 38×29，left/top −3 | 52×39 | **38×29** |
| 按压 | 620/30 缩到 .95 | 有 | 有 |
| `.btn.solid` | 白 68% | 错写为白 20% | **白 68%**（hero 内仍按设计稿覆盖成 20%） |

实测抽屉底部两个按钮：44 高、14px、`0 12`、footer 上边距 10、2px 环、38×29 高光；
两个按钮等宽，单独一个时铺满整行。

验证：`verify-workspace-ui`、`verify-features`、`verify-quick-nav`、`npm run check` PASS。

## 25. 兼容性兜底（VM / 远程桌面 / 部分微信 webview）

这些环境常见的两个缺口：

1. **没有 WebGL2**（VM、远程桌面禁用了 GPU、Android X5/部分 WKWebView）：引擎无法创建
   `webgl2` 上下文，精确的液面着色器跑不了。现在会自动退到 CSS：
   - hero：`.hero:not([data-renderer="webgl2"])` 用三团 accent 径向渐变；
   - 横栏：`.dock:not([data-renderer="webgl2"])` 用同色系的静态渐变；
   - 引擎成功后会写 `data-renderer="webgl2"`，兜底规则自动失效；
   - 失败时写 `css-fallback`，`data-renderer` 可直接在开发者工具里查。
2. **没有 `backdrop-filter`**（旧 X5、部分内嵌浏览器）：玻璃层会退化成纯透明，文字和
   底下内容叠在一起。现在有 `@supports not (backdrop-filter/‑webkit-…)` 兜底：
   `.tool-panel` 74%、`.toast` 84%、`.conn-sheet` 72%、`.create-sheet` 94%、
   手机抽屉 68%、`.quick-nav` 60%、横栏按钮 18%；圆角、阴影、2px 环、尺寸不变。
3. **reduced-motion**：渲染器仍启动，`motion=0`、`ripple=0`，画一帧静态液面。

环境侧的完整效果：

- 远程桌面/VM：在 `chrome://gpu` 确认 WebGL2 是否被禁用；可尝试开启硬件加速、
  更新显卡驱动，或用 `--ignore-gpu-blocklist --enable-unsafe-swiftshader` 启动 Chrome
  （软件渲染能出效果，但帧率低）。
- 微信：内置 X5/WKWebView 不一定支持 WebGL2；用右上角「… → 在浏览器打开」交给
  Safari/Chrome，完整效果才有保证。
- 如果必须在只支持 WebGL1 的环境里跑液面，需要把引擎的 `#version 300 es` 着色器
  改写为 WebGL1；这是另一套实现，不能靠配置打开。

无论哪种环境，现在都不会再出现 hero/横栏纯黑或玻璃层叠字；降级是自动的，不需要用户设置。

## 26. 手机与桌面的液面颜色差异

同一个 `LIQUID_SPEC`、同一组 accent 颜色，但液面是**按 hero 实际宽高生成的空间场**：

- 桌面 hero 约 1100×240，横向能看到完整的冷暖带；手机约 390×230，只截到中间一段，
  可能整块落在高亮带（橙/青/白），看起来比桌面亮很多。
- 画布内部比例 `ratio = min(devicePixelRatio, 1.25)`，手机 DPR 更高，bloom/采样与
  桌面 1× 不同，会进一步放大明度差。
- 这不是设备配色或 CSS 变量错误，无法通过“把手机的颜色改成桌面值”解决；程序化场
  在不同宽高比下本来就会取到不同区域。

处理：移动端直接给画布加 `filter: brightness(.72) saturate(.95)`（横栏
`brightness(.82) saturate(.98)`），把明度拉回桌面同一区间，同时保证白字对比；
桌面不加，保留设计稿的原始液面。**不要用覆盖层做暗纱**——覆盖层的圆角抗锯齿会在
四边漏出约 1px 的亮缝，底下的亮液面会看起来像一圈高亮描边。色相仍在同一组 accent
里，但像素级的液面图案不会跨尺寸完全一致。如果要求完全一致，需要把引擎渲染到固定
参考尺寸再裁切/缩放（会牺牲响应式构图），目前没这么做。

## 27. 圆角处的亮边

**不是外层 hero 的边框问题**：hero 已经是 `border-radius:40px; overflow:hidden`。亮边来自
里面的矩形 `<canvas>`：它靠外层的圆角裁剪，边缘抗锯齿时会把液面的镜面高光切成约 1px
的亮缝，四角最明显。

解决：让画布**自己按同样的圆角裁，但不向内缩进**：

```css
.hero canvas {
  -webkit-clip-path: inset(0 round 40px);
  clip-path: inset(0 round 40px);
}
.dock canvas {
  -webkit-clip-path: inset(0 round 26px);
  clip-path: inset(0 round 26px);
}
```

之前试过 `inset(1px round 39px)`，会露出一圈 hero 的深色底，看起来就是一条黑边；
改成 `inset(0 round 40px)` 后画布贴边裁，不再有缝。外框仍是 40/26；`.hero::before`
的 1px conic 光谱边是设计稿自带的装饰，不在这次裁剪范围内。`clip-path` 不支持时
回退到原来的 `overflow:hidden`，不会更糟。

## 28. 通知卡的静音按钮改为开关

设计稿本身的通知开关就是 `button.switch`（L774，`role="switch"`、`aria-checked`）；
应用里之前用的是 `.secondary-button` 文本按钮「静音/开启」。现在统一成开关：

- 宿主：`button#drawer-notify-toggle.switch-button[role=switch]`，`64×40`，`aria-checked`
  表示“是否静音”；不再有可见文字。
- 视觉：复用设计稿的 `.switch-track`（64×40）和 `.switch-knob > .ball`（34px 玻璃球），
  开启态 `translateX(24px)`、青色内发光；和自动放行面板里的开关是同一套。
- 状态：`app.js` 只更新 `aria-checked` 和 `title`（静音/取消静音），点击仍走原来的
  `/api/notifications`；卡片说明继续显示“推送中/静音中”。
- 无障碍：`aria-label="静音"`，`role=switch`；键盘 Enter/Space 触发 button 原生点击。

`verify-workspace-ui` 的抽屉样式审计同步改成检查 `role=switch`、64×40 轨道、34 球、
inset 阴影和 320px 卡片不溢出；实测 320px 卡片 `toggleWidth` 为 64、卡片仍不裁切。

## 30. 「连接与设备」面板复核

对照 layout-proposal L481–L496，上一版有几处没对齐：

| 项 | 设计稿 | 上一版 | 现在 |
|---|---|---|---|
| 位置 | 居中 `top:50%` | 手机额外改成 `bottom:0` 的底部抽屉 | **居中** |
| 圆角 | 26 四角 | 手机只留上圆角 `26 26 0 0` | **四角 26** |
| 最大高度 | `min(82vh,760px)` | `min(84vh,780px)`；手机 `86dvh` | **82vh/760** |
| 底色 | 白 72% | 白 78% | **72%** |
| body 内边距 | `0 16 16` | `0 14 16` | **16** |
| URL 块 | margin 8 / padding 10 12 / 白 45% | 2 / 9 12 / 50% | **8 / 10 12 / 45%** |
| 操作行 | margin-top 10；按钮用 `.btn` 默认 44/0 22/14 | 2；按钮 0 20/13 | **10 / 默认** |

另外补了 `.conn-sheet[hidden]`、`.conn-mask[hidden]` 的显式隐藏。手机实测面板为
370×692（390 宽、82vh），四角 26、居中，带 16px 内边距；`verify-workspace-ui` PASS。

注意：不支持 `backdrop-filter` 的内核仍会走 §25 的 `.conn-sheet` 72% 兜底（和设计稿
同值）；此前是 92%，看起来接近实心，已按“高透明”要求调回。无模糊时文字主要靠深色
ink 与 `.5` 遮罩保持可读。

## 31. 手机端底部的白色分层

设计稿在手机端明确了「取消对话的外层面板」（L464–L471）：

```css
.talk { padding:4px 2px 0; background:none; box-shadow:none; border-radius:0; overflow:visible; }
```

上一版只把 `.talk` 和 `.event-log` 的 `overflow` 改成 `visible`，让整页滚动，但 `.talk`
仍带着 `.panel` 的背景、阴影和圆角。长对话的内容会从面板底部溢出到窗口的白玻璃上，
滚动到底时看起来就是一条白色分层。

现在手机端 `.talk` 按设计稿去掉背景/阴影/圆角，内边距 4px 2px 0；事件列表直接铺在
窗口玻璃上，不再有面板边界。桌面端 `.talk` 仍是原来的 `.panel`。

## 32. 连接弹窗的底层容器改为 `.panel`

之前 `.conn-sheet` 用的是弹层专用的白 72% + `blur(18px)` + 1px 内环，看起来是另一套
材质，而且在不支持模糊的内核里还会走到 92% 的实心兜底。按“底层面板容器要参照面板
容器组件”的要求，改成设计稿的 `.panel`：

- 背景白 **24→12** 渐变；
- 26 圆角、**13px** 内边距；header/body 在内部再留 3px，合计仍是 16px；
- `inset -2/-2 10` 白、`inset 8/8 15` 灰、`0 26 60 -34` 投影；
- **不再用 backdrop blur，也不画 1px 内环**；
- 遮罩从 50% 降到 **32%**，让底下的窗口和 hero 透出来，才有“高透明”的观感。

`@supports not (backdrop-filter)` 里不再单独把 `.conn-sheet` 抬到 92%，底层始终是这套
24→12 的面板材质。截图见 `.tmp-shots/conn4/agentbridge-conn-mobile.png`。

## 29. 移除无效的「外观」行

抽屉底部的「外观 · 液态玻璃」之前是一个 `button#skin-toggle`，点击只把
`aria-pressed` 设成 `true`，没有换材质；设计稿里的这个开关是在「液态玻璃 / 磨砂玻璃」
之间切换，但应用当前只实现了一套液态玻璃。

按“无法实现就去掉”的要求，已删除该行及对应的点击处理，保留下面的「连接与设备」行。
CSS 的 `.skin-row` 仍被「连接与设备」使用，未删除。以后要恢复外观切换，需要先真正
实现第二套材质（磨砂/双材质 token），再把这个开关加回来。

