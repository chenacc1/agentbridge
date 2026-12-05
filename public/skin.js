// 设计方案的装饰层：CSS 给不出的三件事——
//   1. 玻璃球按钮：给 .ballbtn 注入 4 层球体（设计方案 L144–L164）；
//   2. 按钮左上角高光：给按钮注入 #capHl 的 52×39 SVG（设计方案 L238–L239）；
//   3. 手机端吸顶工具条（dock）的显隐与标签同步。
// 全部幂等：异步渲染出来的按钮也会在 MutationObserver 里补上。
import { createLiquidRenderer } from "/liquid-engine.js";

const REDUCED = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;

const BALL_HOSTS = ".ballbtn";
const BALL_INNER = '<span class="ball" aria-hidden="true"><span class="gb-body"></span>'
  + '<span class="gb-e8"></span><span class="gb-e10"></span><span class="gb-e9"></span></span>';

const HIGHLIGHT_BUTTONS = ".btn, .primary-button, .secondary-button, .danger-button";
const HIGHLIGHT_SVG = '<svg class="btn-hl" viewBox="0 0 52 39" aria-hidden="true"><use href="#capHl"/></svg>';

function decorateBalls() {
  for (const host of document.querySelectorAll(BALL_HOSTS)) {
    if (host.querySelector(":scope > .ball")) continue;
    host.insertAdjacentHTML("afterbegin", BALL_INNER);
  }
}

function decorateHighlights() {
  for (const button of document.querySelectorAll(HIGHLIGHT_BUTTONS)) {
    // 弹层里的选项是整行按钮，加角部高光反而脏；抽屉行也保持干净。
    if (button.closest(".picker-options, .segmented, .drawer-tree, .device-list")) continue;
    if (button.querySelector(":scope > .btn-hl")) continue;
    button.insertAdjacentHTML("afterbegin", HIGHLIGHT_SVG);
  }
}

function decorate() {
  decorateBalls();
  decorateHighlights();
}

decorate();
if (document.fonts?.ready) document.fonts.ready.then(decorate);

let scheduled = false;
new MutationObserver(() => {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    decorate();
  });
}).observe(document.body, { childList: true, subtree: true });

/* ---------- 按压回弹：设计系统 L2075–L2083 / L1889–L1927 ----------
   `.btn` 620/30 缩到 .95；玻璃球按钮按图标钮的参数缩到 .94。
   所有按钮共用一个 rAF，松手后回弹到 1；reduced-motion 直接跳终点。 */
const PRESSABLE = ".ballbtn, .btn, .primary-button, .secondary-button, .danger-button, .d-btn";
const springs = new Map();
let springFrame = 0;
let springClock = 0;

function applyScale(element, value) {
  if (Math.abs(value - 1) < 0.0005) element.style.removeProperty("transform");
  else element.style.transform = `scale(${value.toFixed(4)})`;
}

function springTick(now) {
  const dt = Math.min(0.032, Math.max(0.008, (now - springClock) / 1000));
  springClock = now;
  for (const [element, spring] of springs) {
    const acceleration = -spring.k * (spring.value - spring.target) - spring.d * spring.velocity;
    spring.velocity += acceleration * dt;
    spring.value += spring.velocity * dt;
    applyScale(element, spring.value);
    if (Math.abs(spring.value - spring.target) < 0.0015 && Math.abs(spring.velocity) < 0.02) {
      spring.value = spring.target;
      applyScale(element, spring.value);
      springs.delete(element);
    }
  }
  springFrame = springs.size ? requestAnimationFrame(springTick) : 0;
}

function springTo(element, target) {
  const spring = springs.get(element) ?? { value: 1, velocity: 0, target: 1, k: 620, d: 30 };
  spring.target = target;
  springs.set(element, spring);
  if (REDUCED) {
    spring.value = target;
    spring.velocity = 0;
    applyScale(element, target);
    if (target === 1) springs.delete(element);
    return;
  }
  if (!springFrame) {
    springClock = performance.now();
    springFrame = requestAnimationFrame(springTick);
  }
}

let pressedButton = null;
document.addEventListener("pointerdown", (event) => {
  if (event.button !== 0) return;
  const element = event.target.closest?.(PRESSABLE);
  if (!element || element.disabled || element.getAttribute("aria-disabled") === "true") return;
  pressedButton = element;
  springTo(element, element.classList.contains("ballbtn") ? 0.94 : 0.95);
}, { passive: true });

const releasePress = () => {
  if (!pressedButton) return;
  springTo(pressedButton, 1);
  pressedButton = null;
};
document.addEventListener("pointerup", releasePress, { passive: true });
document.addEventListener("pointercancel", releasePress, { passive: true });
window.addEventListener("blur", releasePress);

/* ---------- 侧边栏：手机上也是 fixed 覆盖层 ----------
   挂到 body 下，脱离 .app 的 isolation；否则 14% 白 + blur 18 只剩透明，
   看不到磨砂，Agent/项目两张面板也会显得是不透明的实心卡。 */
(() => {
  const drawer = document.getElementById("agent-drawer");
  if (!drawer) return;
  const home = drawer.parentElement;
  const place = () => {
    const phone = window.matchMedia("(max-width: 980px)").matches;
    if (phone) {
      if (drawer.parentElement !== document.body) document.body.append(drawer);
    } else if (drawer.parentElement !== home) {
      home.prepend(drawer);
    }
  };
  place();
  window.addEventListener("resize", place);
})();

/* ---------- 手机端吸顶工具条：滚动过 hero 才出现 ---------- */
(() => {
  const dock = document.getElementById("dock");
  const drawer = document.getElementById("agent-drawer");
  const view = document.getElementById("session-view");
  if (!dock) return;

  const dockModel = document.getElementById("dock-model");
  const dockAutoLabel = document.getElementById("dock-auto-label");
  const dockStatus = document.getElementById("dock-status");
  const dockStop = document.getElementById("dock-stop");
  const dockDrawer = document.getElementById("dock-drawer");

  const phone = () => window.matchMedia("(max-width: 980px)").matches;
  const text = (selector, fallback = "") => document.querySelector(selector)?.textContent?.trim() || fallback;

  const sync = () => {
    const open = drawer?.classList.contains("open") ?? false;
    document.body.classList.toggle("drawer-open", open);
    if (!phone() || view?.hidden || open || window.scrollY < 80) {
      dock.hidden = true;
      document.body.classList.remove("dock-open");
      if (dockDrawer) dockDrawer.hidden = true;
      return;
    }
    dock.hidden = false;
    document.body.classList.add("dock-open");
    const modelControl = document.getElementById("model-control");
    const autoToggle = document.getElementById("auto-approve-toggle");
    if (dockModel) dockModel.hidden = modelControl?.hidden !== false;
    document.getElementById("dock-apply")?.toggleAttribute("hidden", modelControl?.hidden !== false);
    document.getElementById("dock-auto")?.toggleAttribute("hidden", autoToggle?.hidden !== false);
    if (dockModel) dockModel.textContent = text("#model-trigger-value", "模型");
    if (dockStatus) dockStatus.textContent = text("#session-pill-text", "空闲");
    const policy = document.getElementById("auto-approve-off");
    if (dockAutoLabel) {
      dockAutoLabel.textContent = policy && !policy.hidden ? policy.textContent.trim() : "自动放行";
    }
    if (dockStop) dockStop.hidden = document.getElementById("stop-session")?.hidden !== false;
    if (dockDrawer) dockDrawer.hidden = false;
  };

  window.addEventListener("scroll", sync, { passive: true });
  window.addEventListener("resize", sync);
  if (drawer) new MutationObserver(sync).observe(drawer, { attributes: true, attributeFilter: ["class"] });
  // 状态、模型名、待批准数都由 app.js 改写文本。
  for (const selector of ["#session-pill-text", "#model-trigger-value", "#auto-approve-off", "#stop-session"]) {
    const node = document.querySelector(selector);
    if (node) new MutationObserver(sync).observe(node, { childList: true, characterData: true, subtree: true, attributes: true });
  }
  if (view) new MutationObserver(sync).observe(view, { attributes: true, attributeFilter: ["hidden"] });
  sync();

  const proxy = (selector) => () => {
    const target = document.querySelector(selector);
    if (!target || target.hidden || target.disabled) return;
    target.scrollIntoView({ block: "center", behavior: REDUCED ? "auto" : "smooth" });
    target.click();
  };
  document.getElementById("dock-model")?.addEventListener("click", proxy("#model-trigger"));
  document.getElementById("dock-apply")?.addEventListener("click", proxy("#apply-model"));
  document.getElementById("dock-auto")?.addEventListener("click", proxy("#auto-approve-toggle"));
  dockStop?.addEventListener("click", proxy("#stop-session"));
  dockDrawer?.addEventListener("click", () => document.getElementById("drawer-toggle")?.click());
})();

/* ---------- hero 光谱边缘跟随指针（设计方案 L969–L975） ---------- */
(() => {
  const hero = document.getElementById("session-hero");
  if (!hero) return;
  hero.addEventListener("pointermove", (event) => {
    const rect = hero.getBoundingClientRect();
    hero.style.setProperty("--mx", `${(((event.clientX - rect.left) / rect.width) * 100).toFixed(1)}%`);
    hero.style.setProperty("--my", `${(((event.clientY - rect.top) / rect.height) * 100).toFixed(1)}%`);
  });
})();

/* ---------- 玻璃 hero 的 WebGL 光效（设计方案 L944–L981） ----------
   参数逐值来自 layout-proposal.html。宽屏和手机都启动；reduced-motion 时引擎内部
   仍会画一帧静态液面，只是把 motion/ripple 归零。没有 WebGL2 时由 CSS 兜底。 */
(() => {
  const hero = document.getElementById("session-hero");
  const main = document.querySelector(".main");
  if (!hero || !main) return;
  const config = {
    state: "default", motion: REDUCED ? 0 : 200,
    accentA: "#d19366", accentB: "#f3d286", accentC: "#259eb6",
    surface: "#211d18", text: "#f7f9f4",
    radius: 40, border: 0, surfaceAlpha: 100,
    glow: 0, blur: 40, shadow: 100, angle: 217,
    punch: 250, glowIn: 72, occlusion: 100,
    pointerStrength: 32, ripple: REDUCED ? 0 : 135, coverage: 100,
    fieldStrength: 100, flowScale: 59, saturation: 100,
    soften: 0, material: "veil",
    pondDrift: 65, pondDuration: 4800, pondSpeed: 85,
    pondWidth: 52, pondSwirl: 65, pondDamping: 200,
    pointerRadius: 77, rimStrength: 0, bloomThreshold: 20,
    ribbonWidth: 28, ribbonBend: 55, ribbonSpecular: 22,
  };
  // 手机上的 hero 圆角更小；画布形状跟随实际圆角，避免光谱边露到卡片外。
  const cssRadius = Number.parseFloat(getComputedStyle(hero).borderTopLeftRadius);
  if (Number.isFinite(cssRadius) && cssRadius > 0) config.radius = cssRadius;
  let renderer = null;
  try {
    renderer = createLiquidRenderer(hero, main, () => config);
  } catch (error) {
    console.error("liquid renderer", error);
    return;
  }
  const setState = (state) => { config.state = state; renderer?.invalidate(); };
  hero.addEventListener("pointerenter", () => setState("hover"));
  hero.addEventListener("pointerleave", () => setState("default"));
  hero.addEventListener("pointerdown", () => setState("active"));
  hero.addEventListener("pointerup", () => setState("hover"));
  hero.addEventListener("focusin", () => setState("focus"));
  hero.addEventListener("focusout", () => setState("default"));
})();

/* ---------- 顶部横栏的 liquid 画布（设计方案 L987–L1005） ----------
   横栏本身也是 .liquid-surface，用同一套材质，只是 radius 26。 */
(() => {
  const dock = document.getElementById("dock");
  if (!dock) return;
  const config = {
    state: "default", motion: REDUCED ? 0 : 200,
    accentA: "#d19366", accentB: "#f3d286", accentC: "#259eb6",
    surface: "#211d18", text: "#f7f9f4",
    radius: 26, border: 0, surfaceAlpha: 100,
    glow: 0, blur: 40, shadow: 100, angle: 217,
    punch: 250, glowIn: 72, occlusion: 100,
    pointerStrength: 32, ripple: REDUCED ? 0 : 135, coverage: 100,
    fieldStrength: 100, flowScale: 59, saturation: 100,
    soften: 0, material: "veil",
    pondDrift: 65, pondDuration: 4800, pondSpeed: 85,
    pondWidth: 52, pondSwirl: 65, pondDamping: 200,
    pointerRadius: 77, rimStrength: 0, bloomThreshold: 20,
    ribbonWidth: 28, ribbonBend: 55, ribbonSpecular: 22,
  };
  try {
    createLiquidRenderer(dock, dock.parentElement, () => config);
  } catch (error) {
    console.error("dock liquid renderer", error);
  }
})();

/* 外观行已移除：当前只有液态玻璃一种材质，不放没有实际作用的切换按钮。 */
