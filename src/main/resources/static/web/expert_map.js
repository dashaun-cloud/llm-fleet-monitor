/* Basalt expert-map behavior (serve/web/app.js), adapted for llm-monitor.
   Original ships with Basalt serve; this is a self-contained port of mapLayout,
   buildMap, drawExpertMap, actFeed/actFrame/actLoop. Heat palette: blue → white. */
"use strict";
const ExpertMap = (() => {
  const MAP_CELLS = 576;
  const MAP_SHAPES = [72, 64, 48, 36, 32, 24, 18, 16, 12];
  const TIERS = ["t0", "t1", "t2", "t3"];
  let HEAT = [
    [0, [10, 24, 48]], [0.32, [24, 88, 168]], [0.58, [56, 150, 220]],
    [0.78, [130, 200, 255]], [1, [248, 252, 255]],
  ];

  function parseCssColor(raw) {
    if (!raw) return null;
    raw = raw.trim();
    const probe = document.createElement("span");
    probe.style.color = raw;
    document.documentElement.appendChild(probe);
    const m = getComputedStyle(probe).color.match(/[\d.]+/g);
    probe.remove();
    return m && m.length >= 3 ? [+m[0], +m[1], +m[2]] : null;
  }

  function loadHeatFromTheme() {
    const s = getComputedStyle(document.documentElement);
    const stops = [];
    for (let i = 0; i < 5; i++) {
      const rgb = parseCssColor(s.getPropertyValue("--heat-" + i));
      if (rgb) stops.push([i / 4, rgb]);
    }
    if (stops.length >= 2) HEAT = stops;
  }

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function heatAt(t) {
    t = clamp(t, 0, 1);
    const i = HEAT.findIndex(s => s[0] >= t);
    const b = HEAT[Math.max(1, i)], a = HEAT[Math.max(0, i - 1)];
    const f = b[0] === a[0] ? 0 : (t - a[0]) / (b[0] - a[0]);
    return `rgb(${a[1].map((c, k) => Math.round(c + (b[1][k] - c) * f)).join(",")})`;
  }
  const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Each dashboard card gets its own ExpertMap instance so several honeycombs
  // can animate side by side; the theme palette (HEAT) stays shared.
  function createState() {
  let mapKey = "", easeSeq = 0, mapCols = 36, mapW = 0, root = null, running = false, fixedW = null;
  const IDLE_KINDS = ["fadedrip", "raining", "flame", "matrix", "snake"];
  const IDLE_FADE_MS = 30000; // very slow fade to black before the idle drips
  const DRIP_MIN_S = 0.9; // random spawn interval between drips
  const DRIP_MAX_S = 2.6;
  const DRIP_FALL_MIN_S = 9.0; // seconds for one drip to cross the map top to bottom
  const DRIP_FALL_MAX_S = 16.0;
  const XA = {
    sweep: null, sweepLive: false, cv: null, W: 0, H: 0, xs: null, ys: null, R: 0, sx: 0,
    rate: null, base: 0, scale: 1, heat: null, spark: null, decay: null, order: null, oi: 0, rip: [],
    raf: 0, last: 0, spr: 0, idleRip: [], idleTarget: 0, idlePhase: "none", idleStart: 0,
    drips: [], dripSpawnT: 0,
    idleAnim: "fadedrip", idleRoll: null, wasIdle: false, idleWanted: false, rainDrops: [], rainT: 0, rainE: null,
    mTr: null, mE: null, snk: null, lastDraw: 0, flP: null, flS: null, flY0: null, flInv: 1, flameT: 0,
    calm: false,
  };
  const calm = () => XA.calm || still();

  function layoutForCols(c, N, W, H, g = 2, pad = 0) {
    const r = N / c;
    const wW = W / (c + 0.5 + pad) - g;
    const wH = ((H - r * g * 0.87) / (r * 0.75 + 0.25)) / 1.1547;
    const w = Math.max(3, Math.min(wW, wH));
    const sx = w + g;
    const sy = w * 1.1547 * 0.75 + g * 0.87;
    const usedW = c * sx + sx / 2 - g;
    const usedH = r * sy + w * 1.1547 * 0.25;
    const gridAspect = usedW / Math.max(1, usedH);
    return { c, r, w, h: w * 1.1547, usedW, usedH, gridAspect };
  }

  function mapLayout(N, W, H, g = 2, pad = 0) {
    if (N === MAP_CELLS) {
      const aspect = W / Math.max(1, H);
      /* Square sidebar panel: 24×24 block (Basalt uses 36×16 in a tall column). */
      if (aspect >= 0.9 && aspect <= 1.38) {
        const sq = layoutForCols(24, N, W, H, g, pad);
        if (sq.w >= 3 && sq.usedW <= W + 1 && sq.usedH <= H + 1) return sq;
      }
      let best = null;
      for (const c of MAP_SHAPES) {
        const lay = layoutForCols(c, N, W, H, g, pad);
        const score = lay.w - Math.abs(Math.log(lay.gridAspect / aspect)) * 2.5;
        if (!best || score > best.score + 0.01) {
          best = { ...lay, score };
        }
      }
      return best;
    }
    let best = null;
    for (let c = 8; c <= 90; c++) {
      const w = W / (c + 0.5) - g;
      const r = Math.ceil(N / c);
      const h = w * 1.1547;
      const need = r * (h * 0.75 + g * 0.87) + h * 0.25;
      if (w > 3 && need <= H && (!best || w > best.w)) best = { c, r, w, h };
    }
    return best || { c: 40, r: Math.ceil(N / 40), w: 8, h: 9.2 };
  }

  /* Owner spec 0.1.589: once the first build locks the hex size, sidebar width
     changes only reflow columns — hex count and hex size stay put, the grid
     grows taller when narrower. Height is grid-driven, not container-driven. */
  function fixedLayout(N, W, w0, g = 1, pad = 0) {
    const sx = w0 + g, h = w0 * 1.1547, sy = h * 0.75 + g * 0.87;
    const c = Math.max(8, Math.floor((W - sx / 2 + g) / sx - pad));
    const r = Math.max(1, Math.ceil(N / c));
    return { c, r, w: w0, h, usedW: c * sx + sx / 2 - g, usedH: r * sy + h * 0.25 };
  }

  function snapMap() {
    easeSeq++;
    if (!root) return;
    root.classList.remove("eased");
    if (typeof root.getAnimations === "function") {
      const anims = root.getAnimations({ subtree: true });
      if (Array.isArray(anims)) for (const a of anims) a.cancel();
    }
  }

  function easeMap() {
    const seq = ++easeSeq;
    if (!root) return;
    root.classList.remove("eased");
    if (document.hidden) return;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (seq === easeSeq && root && !document.hidden) root.classList.add("eased");
    }));
  }

  function actGeom(cv, W, H, xs, ys, R, sx) {
    const dpr = Math.min(2, devicePixelRatio || 1);
    cv.width = Math.round(W * dpr);
    cv.height = Math.round(H * dpr);
    cv.getContext("2d").setTransform(dpr, 0, 0, dpr, 0, 0);
    const n = xs.length;
    const keep = XA.heat && XA.heat.length === n;
    Object.assign(XA, { cv, W, H, xs, ys, R, sx, rip: [], rainDrops: [], rainT: 0, mTr: null, mE: null, snk: null, flY0: null, flameT: 0 });
    if (!keep) {
      XA.heat = new Float32Array(n);
      XA.spark = new Float32Array(n);
      XA.wt = new Float32Array(n);
      XA.decay = Float32Array.from({ length: n }, () => 0.45 + Math.random() * 1.35);
      XA.rate = null;
    }
    XA.order = null;
    actKick();
  }

  function buildMap(N, pad = 0) {
    if (!root) return false;
    const W = root.clientWidth;
    if (!W) return false;
    // The box size comes from CSS (fixed aspect ratio on narrow screens,
    // flex-filled card height on wide screens), so recompute the layout from
    // the current client height instead of locking the first build's cells.
    const H0 = root.clientHeight;
    if (!H0) return false;
    const lay = mapLayout(N, W, H0, 1, pad);
    if (!(lay.w >= 3)) return false;
    // Keep the SVG viewBox and the canvas backing store on the exact CSS box
    // dimensions. This keeps the overlays, hex rows, and the base grid aligned
    // at every card width/height instead of letterboxing the SVG differently
    // from the canvas.
    const H = H0;
    const key = `${N}|${W}x${H}|${pad}`;
    if (key === mapKey) return true;
    mapKey = key;
    const { c, r, w, h } = lay;
    const g = 1, sx = w + g, sy = h * 0.75 + g * 0.87;
    mapCols = c;
    mapW = w;
    const usedW = c * sx + sx / 2 - g;
    const usedH = r * sy + h * 0.25;
    const ox = Math.max(0, (W - usedW) / 2);
    const oy = Math.max(0, (H - usedH) / 2);
    const pts = (cx, cy) => [0, 1, 2, 3, 4, 5].map(k => {
      const a = Math.PI / 3 * k - Math.PI / 2;
      return `${(cx + Math.cos(a) * h / 2).toFixed(1)},${(cy + Math.sin(a) * h / 2).toFixed(1)}`;
    }).join(" ");
    let p = "";
    const xs = new Float32Array(N), ys = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const row = Math.floor(i / c), col = i % c;
      xs[i] = ox + w / 2 + col * sx + (row % 2 ? sx / 2 : 0);
      ys[i] = oy + h / 2 + row * sy;
      p += `<polygon points="${pts(xs[i], ys[i])}"/>`;
    }
    // mosaic clusters: side-3 groups on a 7-cell lattice, ring depth per hex
    {
      const PXc = 7 * sx, PYc = 7 * sy;
      const cl = new Int32Array(N), ring = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        const crow = Math.round((ys[i] - oy) / PYc);
        const ccol = Math.round((xs[i] - ox - (crow % 2 ? PXc / 2 : 0)) / PXc);
        const cx = ox + ccol * PXc + (crow % 2 ? PXc / 2 : 0);
        const cy = oy + crow * PYc;
        const rr = Math.round((ys[i] - cy) / sy);
        const qq = Math.round((xs[i] - cx) / sx - rr / 2);
        cl[i] = crow * 1000 + ccol;
        ring[i] = Math.min(3, Math.max(Math.abs(qq), Math.abs(rr), Math.abs(qq + rr)));
      }
      XA.cl = cl; XA.ring = ring;
    }
    snapMap();
    root.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true">${p}</svg><canvas class="act" aria-hidden="true"></canvas>`;
    actGeom(root.querySelector("canvas.act"), W, H, xs, ys, h / 2, sx);
    easeMap();
    return true;
  }

  function paintMap(cls, op, pad = 0) {
    if (document.hidden || !buildMap(cls.length, pad)) return;
    root.querySelectorAll("polygon").forEach((el, i) => {
      if (el.style.transition) el.style.transition = "";
      if (el.getAttribute("class") !== cls[i]) el.setAttribute("class", cls[i]);
      if (el.style.opacity !== "1") el.style.opacity = "1";
      if (el.style.fillOpacity !== op[i]) el.style.fillOpacity = op[i];
    });
  }

  function drawExpertMap(map) {
    const per = Math.max(1, Math.round(map.total / map.tier.length));
    const med = [...map.recent].sort((a, b) => a - b)[map.recent.length >> 1] || 1;
    // cluster grouping: per-cluster activity x ring depth modulates each hex
    const n = map.recent.length;
    let op;
    if (XA.cl && XA.cl.length === n) {
      const sum = new Map(), cnt = new Map();
      for (let i = 0; i < n; i++) {
        const k = XA.cl[i];
        sum.set(k, (sum.get(k) || 0) + (map.recent[i] || 0));
        cnt.set(k, (cnt.get(k) || 0) + 1);
      }
      op = map.recent.map((v, i) => {
        const k = XA.cl[i];
        const act = clamp((sum.get(k) / cnt.get(k)) / (med * 3), 0, 1);
        const base = 0.14 + 0.26 * (1 - Math.exp(-(v || 0) / med / 6));
        return (base * (0.6 + 0.4 * act) * (0.75 + 0.25 * (1 - XA.ring[i] / 3))).toFixed(2);
      });
    } else {
      op = map.recent.map(v => (0.14 + 0.26 * (1 - Math.exp(-(v || 0) / med / 6))).toFixed(2));
    }
    paintMap(
      map.tier.map(t => TIERS[t] || "t2"),
      op,
    );
    XA.sweep = null;
    actFeed(map.routed);
    if (root) {
      root.title = `MoE map · ${map.tier.length} cells · ${map.total} experts · ~${per} per cell`;
    }
  }

  const actTarget = i => (XA.rate ? Math.min(1, Math.max(0, (XA.rate[i] - XA.base) / XA.scale)) : 0);

  function currentIdleMode() {
    let k = XA.idleAnim;
    if (k === "random") {
      if (!XA.idleRoll) XA.idleRoll = IDLE_KINDS[(Math.random() * IDLE_KINDS.length) | 0];
      k = XA.idleRoll;
    }
    return IDLE_KINDS.includes(k) ? k : "fadedrip";
  }

  function clearActivityCanvas() {
    if (!XA.cv) return;
    const g = XA.cv.getContext("2d");
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, XA.cv.width, XA.cv.height);
    g.restore();
  }

  function leaveIdle() {
    const was = XA.idlePhase;
    XA.idlePhase = "none";
    XA.drips = [];
    XA.dripSpawnT = 0;
    XA.idleWanted = false;
    if (root) {
      root.style.opacity = "1";
      root.style.transition = "";
    }
    if (was !== "none") clearActivityCanvas();
  }

  function spawnDrip() {
    if (!XA.heat || !XA.heat.length) return;
    const margin = Math.max(XA.R * 1.5, 8);
    const x = margin + Math.random() * Math.max(1, XA.W - margin * 2);
    const fall = DRIP_FALL_MIN_S + Math.random() * (DRIP_FALL_MAX_S - DRIP_FALL_MIN_S);
    const speed = (XA.H + XA.R * 4) / fall;
    XA.drips.push({
      x: x,
      y: -XA.R * 2,
      speed: speed,
      alpha: 0.45 + Math.random() * 0.22,
    });
  }

  function drawIdleDrips(dt) {
    if (!XA.cv) return;
    const g = XA.cv.getContext("2d");
    g.clearRect(0, 0, XA.W, XA.H);
    const n = XA.heat.length;
    if (!n) return;
    if (!XA.drips) XA.drips = [];
    XA.dripSpawnT = (XA.dripSpawnT || 0) - (dt || 0);
    while (XA.dripSpawnT <= 0 && XA.drips.length < 4) {
      spawnDrip();
      XA.dripSpawnT += DRIP_MIN_S + Math.random() * (DRIP_MAX_S - DRIP_MIN_S);
    }
    const cols = Math.max(1, mapCols);
    const rows = Math.floor(n / cols);
    if (rows < 1) return;
    const rowStep = rows > 1 ? Math.max(1, XA.ys[cols] - XA.ys[0]) : XA.R * 2;
    const trail = rowStep * 2.25;
    g.globalCompositeOperation = "source-over";
    for (let di = XA.drips.length - 1; di >= 0; di--) {
      const d = XA.drips[di];
      d.y += d.speed * (dt || 0);
      if (d.y > XA.H + trail) {
        XA.drips.splice(di, 1);
        continue;
      }
      for (let r = 0; r < rows; r++) {
        const y0 = XA.ys[r * cols];
        const dy = d.y - y0; // positive means the drip head is below this row
        if (dy < -rowStep * 0.35 || dy > trail) continue;
        const rowX0 = XA.xs[r * cols];
        let col = Math.round((d.x - rowX0) / XA.sx);
        col = Math.max(0, Math.min(cols - 1, col));
        let a;
        if (dy < 0) {
          a = (1 + dy / (rowStep * 0.35)) * 0.45 * d.alpha;
        } else {
          const t = dy / trail;
          a = (1 - t) * (1 - t) * d.alpha * 1.4;
        }
        if (a < 0.03) continue;
        g.globalAlpha = Math.min(0.72, a);
        g.fillStyle = heatAt(0.4 + 0.16 * Math.max(0, Math.min(1, 1 - dy / trail)));
        const idx = r * cols + col;
        actHex(g, XA.xs[idx], XA.ys[idx], XA.R * 0.9);
        g.fill();
      }
    }
    g.globalAlpha = 1;
  }

  function actFeed(rates) {
    if (!XA.cv) return;
    if (!rates || rates.length !== XA.heat.length) {
      XA.rate = null;
      XA.rip = [];
      // keep looping while anything is still bright so the canvas fades out
      running = XA.heat.some(h => h > 0.01) || XA.spark.some(s => s > 0.01);
      if (calm()) { XA.heat.fill(0); XA.spark.fill(0); actFrame(0); return; }
      actKick();
      return;
    }
    XA.rate = Float32Array.from(rates, v => (v > 0 ? v : 0));
    const all = Array.from(XA.rate).sort((a, b) => a - b);
    const on = all.filter(v => v > 0);
    XA.base = all.length ? all[Math.floor(all.length * 0.3)] : 0;
    XA.scale = Math.max(1, (all.length ? all[Math.min(all.length - 1, Math.floor(all.length * 0.97))] : 0) - XA.base);
    XA.spr = on.reduce((a, b) => a + b, 0);
    running = XA.spr > 0;
    if (calm()) {
      for (let i = 0; i < XA.heat.length; i++) XA.heat[i] = actTarget(i);
      XA.spark.fill(0);
      actFrame(0);
      return;
    }
    actKick();
  }

  function actKick() {
    if (document.hidden) return;
    if (XA.raf || calm()) {
      if (calm() && XA.cv) actFrame(0);
      return;
    }
    XA.last = performance.now();
    XA.raf = requestAnimationFrame(actLoop);
  }

  function actLoop(now) {
    XA.raf = 0;
    if (!running || !XA.cv || !XA.cv.isConnected) return;
    const dt = Math.min(0.1, (now - XA.last) / 1000);
    if (document.hidden) {
      XA.last = now;
      XA.raf = requestAnimationFrame(actLoop);
      return;
    }
    if (dt < 0.022) {
      XA.raf = requestAnimationFrame(actLoop);
      return;
    }
    XA.last = now;
    if (actFrame(dt)) XA.raf = requestAnimationFrame(actLoop);
  }

  function actHex(g, x, y, R) {
    g.beginPath();
    for (let k = 0; k < 6; k++) {
      const a = Math.PI / 3 * k - Math.PI / 2;
      const px = x + Math.cos(a) * R, py = y + Math.sin(a) * R;
      k ? g.lineTo(px, py) : g.moveTo(px, py);
    }
    g.closePath();
  }

  // --- idle animation modes (settings: expert grid) — raindrop | raining | flame | matrix ---
  function idleRaindrop(g, dt) {
    const n = XA.heat.length;
    if (!XA.idleTarget) XA.idleTarget = 5 + ((Math.random() * 6) | 0);
    XA.idleRip = XA.idleRip.filter(r => (r.t += dt) < r.dur);
    if (!XA.idleRip.length) XA.idleTarget = 5 + ((Math.random() * 6) | 0);
    if (XA.idleRip.length < XA.idleTarget) {
      const i = (Math.random() * n) | 0;
      XA.idleRip.push({ x: XA.xs[i], y: XA.ys[i], t: 0, dur: 1 + 2 * Math.random() });
    }
    const Rr = Math.hypot(XA.W, XA.H) / 2;
    g.globalCompositeOperation = "source-over";
    g.fillStyle = heatAt(0.55);
    for (let i = 0; i < n; i++) {
      let e = 0;
      for (const r of XA.idleRip) {
        const rad = (r.t / r.dur) * Rr;
        const dx = XA.xs[i] - r.x, dy = XA.ys[i] - r.y;
        const x = 1 - Math.abs(Math.sqrt(dx * dx + dy * dy) - rad) / 16;
        if (x > 0) e = Math.max(e, x * x * (1 - 0.4 * (r.t / r.dur)));
      }
      if (e < 0.02) continue;
      g.globalAlpha = e * 0.55;
      actHex(g, XA.xs[i], XA.ys[i], XA.R * 0.96);
      g.fill();
    }
    return XA.idleRip.length > 0;
  }

  // raining and matrix share this straight-drop core; matrix = 3x the drops, much longer tail
  const RAIN_DEFAULT = { max: 6, sMin: 0.25, sVar: 0.6, trMin: 3, trVar: 3, trailPow: 2 };
  const RAIN_MATRIX = { max: 18, sMin: 0.083, sVar: 0.2, trMin: 14, trVar: 8, trailPow: 1 };
  function idleRaining(g, dt, cfg) {
    // drizzle from above: drops fall straight, head glows, fading trail above
    cfg = cfg || RAIN_DEFAULT;
    const n = XA.heat.length, R = XA.R;
    XA.rainT -= dt;
    if (XA.rainT <= 0 && XA.rainDrops.length < cfg.max) {
      XA.rainT = cfg.sMin + Math.random() * cfg.sVar;
      XA.rainDrops.push({ x: XA.W * Math.random(), y: -R * 2, sp: XA.H * (0.45 + 0.35 * Math.random()), tr: R * (cfg.trMin + cfg.trVar * Math.random()) });
    }
    XA.rainDrops = XA.rainDrops.filter(d => (d.y += d.sp * dt) < XA.H + d.tr);
    if (!XA.rainE || XA.rainE.length !== n) XA.rainE = new Float32Array(n);
    const e = XA.rainE;
    e.fill(0);
    for (const d of XA.rainDrops) {
      const hr = R * 1.4, sp = R * 1.8;
      for (let i = 0; i < n; i++) {
        const dx = Math.abs(XA.xs[i] - d.x);
        if (dx > sp) continue;
        const dy = XA.ys[i] - d.y, hx = 1 - dx / sp;
        if (dy >= 0 && dy < hr) e[i] = Math.max(e[i], (1 - dy / hr) * hx * 0.55);
        else if (dy < 0 && dy > -d.tr) { const f = 1 + dy / d.tr; e[i] = Math.max(e[i], Math.pow(f, cfg.trailPow) * hx * 0.3); }
      }
    }
    g.globalCompositeOperation = "source-over";
    for (let i = 0; i < n; i++) {
      if (e[i] < 0.02) continue;
      g.globalAlpha = Math.min(1, e[i] * 1.4);
      g.fillStyle = heatAt(0.3 + 0.5 * Math.min(1, e[i] * 1.6));
      actHex(g, XA.xs[i], XA.ys[i], R * 0.96);
      g.fill();
    }
    return true;
  }

  function idleFlame(g, dt) {
    // hexes bright at the bottom of the grid, flickering tongues fading out toward the top
    const n = XA.heat.length, R = XA.R;
    XA.flameT += dt;
    const t = XA.flameT;
    if (!XA.flP || XA.flP.length !== n) {
      XA.flP = Float32Array.from({ length: n }, () => Math.random() * 6.283);
      XA.flS = Float32Array.from({ length: n }, () => 2 + Math.random() * 5);
    }
    if (XA.flY0 == null) {
      let y0 = 1e9, y1 = -1e9;
      for (let i = 0; i < n; i++) { if (XA.ys[i] < y0) y0 = XA.ys[i]; if (XA.ys[i] > y1) y1 = XA.ys[i]; }
      XA.flY0 = y0;
      XA.flInv = 1 / Math.max(1, y1 - y0);
    }
    const gust = 0.75 + 0.25 * Math.sin(t * 0.9);
    g.globalCompositeOperation = "source-over";
    for (let i = 0; i < n; i++) {
      const r0 = (XA.ys[i] - XA.flY0) * XA.flInv;
      const f = 0.55 + 0.45 * Math.sin(t * XA.flS[i] + XA.flP[i]) * Math.sin(t * XA.flS[i] * 0.63 + XA.flP[i] * 1.7);
      let e = (0.16 + 0.84 * r0 * r0) * f * gust;
      e *= 0.7 + 0.3 * Math.sin(XA.ys[i] * 0.055 - t * 2.6 + XA.flP[i] * 2);
      if (e < 0.03) continue;
      e = Math.min(1, e);
      g.globalAlpha = Math.min(1, e * 1.25);
      g.fillStyle = heatAt(0.2 + 0.68 * e);
      actHex(g, XA.xs[i], XA.ys[i], R * 0.96);
      g.fill();
    }
    return true;
  }


  // --- snake idle mode helpers (state lives on XA.snk; survives activity
  // interruptions and mode switches — it only dies with a geometry rebuild) ---
  function snakeNeighbors(r, c, cols, rows) {
    const p = ((r % 2) + 2) % 2;
    const ds = p === 0
      ? [[0, 1], [0, -1], [-1, 0], [-1, -1], [1, 0], [1, -1]]
      : [[0, 1], [0, -1], [-1, 1], [-1, 0], [1, 1], [1, 0]];
    const out = [];
    for (const d of ds) {
      out.push({
        r: (((r + d[0]) % rows) + rows) % rows,
        c: (((c + d[1]) % cols) + cols) % cols,
      });
    }
    return out;
  }

  function snakeSpawn(S, rows, cols) {
    if (S.snakes.length >= 5) return;
    const edge = (Math.random() * 4) | 0; // 0 top, 1 bottom, 2 left, 3 right
    const len = 3 + ((Math.random() * 2) | 0);
    const cells = [];
    if (edge === 0) { const c = (Math.random() * cols) | 0, r = -len - 1; for (let i = 0; i < len; i++) cells.push({ r: r - i, c }); }
    else if (edge === 1) { const c = (Math.random() * cols) | 0, r = rows + len; for (let i = 0; i < len; i++) cells.push({ r: r + i, c }); }
    else if (edge === 2) { const r = (Math.random() * rows) | 0, c = -len - 1; for (let i = 0; i < len; i++) cells.push({ r, c: c - i }); }
    else { const r = (Math.random() * rows) | 0, c = cols + len; for (let i = 0; i < len; i++) cells.push({ r, c: c + i }); }
    const br = 0.6 + 0.4 * (S.snakes.length / 4); // distinct brightness per snake
    S.snakes.push({ cells, edge, entering: true, br, maxLen: 10 });
  }

  function snakeFood(S, rows, cols) {
    const occ = new Set();
    for (const sn of S.snakes) for (const cell of sn.cells) {
      if (cell.r >= 0 && cell.r < rows && cell.c >= 0 && cell.c < cols) occ.add(cell.r * cols + cell.c);
    }
    for (const f of S.food) occ.add(f);
    if (occ.size >= rows * cols) return false;
    let f = 0, tries = 0;
    do { f = (Math.random() * rows * cols) | 0; tries++; } while (occ.has(f) && tries < 300);
    if (occ.has(f)) return false;
    S.food.push(f);
    return true;
  }

  function snakeStep(S, rows, cols, xs, ys) {
    const occ = new Set(), booked = new Set();
    for (const sn of S.snakes) {
      for (const cell of sn.cells) {
        if (cell.r < 0 || cell.r >= rows || cell.c < 0 || cell.c >= cols) continue;
        occ.add(cell.r + "," + cell.c);
      }
    }
    const foodSet = new Set(S.food);
    // sequential resolution: each snake's move updates occupancy for the next,
    // so two snakes can never book the same cell in one tick
    for (const sn of S.snakes) {
      const head = sn.cells[0];
      let nh;
      if (sn.entering) {
        nh = sn.edge === 0 ? { r: head.r + 1, c: head.c }
          : sn.edge === 1 ? { r: head.r - 1, c: head.c }
          : sn.edge === 2 ? { r: head.r, c: head.c + 1 }
          : { r: head.r, c: head.c - 1 };
        const onG = nh.r >= 0 && nh.r < rows && nh.c >= 0 && nh.c < cols;
        if (onG && occ.has(nh.r + "," + nh.c)) continue; // wait for room to enter
        if (onG) sn.entering = false;
      } else {
        const cands = snakeNeighbors(head.r, head.c, cols, rows);
        const free = cands.filter(cc => !occ.has(cc.r + "," + cc.c));
        let pick;
        if (!free.length) {
          // boxed in: own tail only (it vacates this tick, always safe — a
          // cross-snake tail booking can strand the overlap when that snake
          // stalls or eats+grows); else stall, and after 15 stalled ticks
          // break a self-coil with a move onto own body
          const myTail = sn.cells[sn.cells.length - 1];
          const ownTail = cands.find(cc => cc.r === myTail.r && cc.c === myTail.c);
          if (ownTail) { sn.stall = 0; pick = ownTail; }
          else {
            sn.stall = (sn.stall || 0) + 1;
            if (sn.stall > 15) {
              sn.stall = 0;
              const selfSet = new Set(sn.cells.map(cc => cc.r + "," + cc.c));
              const selfCands = cands.filter(cc => selfSet.has(cc.r + "," + cc.c));
              if (selfCands.length) pick = selfCands[(Math.random() * selfCands.length) | 0];
              else continue; // walled in by other snakes: stall, don't overlap
            } else continue; // stall: no move, no tail pop
          }
        } else {
          sn.stall = 0;
        }
        if (free.length && S.food.length) {
          // attracted to the nearest food: closest free neighbour, random tie-break
          let best = [], bestD = 1e9;
          for (const cc of free) {
            const fi = cc.r * cols + cc.c;
            let fd = 1e9;
            for (const f of S.food) fd = Math.min(fd, Math.hypot(xs[fi] - xs[f], ys[fi] - ys[f]));
            if (fd < bestD - 0.5) { bestD = fd; best = [cc]; }
            else if (fd <= bestD + 0.5) best.push(cc);
          }
          pick = best[(Math.random() * best.length) | 0];
        } else if (free.length) pick = free[(Math.random() * free.length) | 0];
        if (!pick) continue; // stalled
        nh = { r: pick.r, c: pick.c };
      }
      const onGrid = nh.r >= 0 && nh.r < rows && nh.c >= 0 && nh.c < cols;
      const fIdx = onGrid ? nh.r * cols + nh.c : -1;
      const eating = onGrid && !sn.entering && foodSet.has(fIdx);
      const tailCell = sn.cells[sn.cells.length - 1];
      const tailKey = tailCell.r + "," + tailCell.c;
      // a tail an earlier mover booked stays booked; a self-coil duplicate
      // (forced escape move) keeps its cell booked until the last copy pops
      const tailUnique = sn.cells.every(c => c.r !== tailCell.r || c.c !== tailCell.c);
      if (!eating && onGrid && !booked.has(tailKey) && tailUnique) occ.delete(tailKey);
      if (onGrid) { occ.add(nh.r + "," + nh.c); booked.add(nh.r + "," + nh.c); }
      sn.cells.unshift(nh);
      if (eating) S.food = S.food.filter(f => f !== fIdx);
      if (!(eating && sn.cells.length < (sn.maxLen || 10))) sn.cells.pop();
    }
  }

  function idleSnake(g, dt) {
    // classic snake on the hex grid: snakes enter from off the border, wrap at the
    // edges, avoid each other, and eat popped hexes to grow one segment each
    const n = XA.heat.length, R = XA.R, cols = mapCols || 1;
    const rows = Math.max(1, Math.floor(n / cols));
    let S = XA.snk;
    if (!S) {
      XA.snk = S = { snakes: [], food: [], t: 0, stepT: 0, stepInt: 0.3 };
      for (let i = 0; i < 5; i++) snakeSpawn(S, rows, cols);
      snakeFood(S, rows, cols);
      snakeFood(S, rows, cols);
    }
    S.t += dt;
    S.stepT += dt;
    if (S.stepT >= S.stepInt) { S.stepT -= S.stepInt; snakeStep(S, rows, cols, XA.xs, XA.ys); }
    let guard = 0;
    while (S.food.length < 2 && guard++ < 8) { if (!snakeFood(S, rows, cols)) break; }
    g.globalCompositeOperation = "source-over";
    const pulse = 0.62 + 0.18 * Math.sin(S.t * 5);
    for (const f of S.food) {
      g.globalAlpha = 0.9;
      g.fillStyle = heatAt(pulse);
      actHex(g, XA.xs[f], XA.ys[f], R * 0.96);
      g.fill();
    }
    for (const sn of S.snakes) {
      for (let i = 0; i < sn.cells.length; i++) {
        const cell = sn.cells[i];
        if (cell.r < 0 || cell.r >= rows || cell.c < 0 || cell.c >= cols) continue; // still off the border
        const idx = cell.r * cols + cell.c;
        g.globalAlpha = i === 0 ? 0.95 : 0.72;
        g.fillStyle = heatAt((i === 0 ? 0.82 : 0.5) * sn.br);
        actHex(g, XA.xs[idx], XA.ys[idx], R * 0.96);
        g.fill();
      }
    }
    return true;
  }

  function actFrame(dt) {
    XA.lastDraw = performance.now();
    if (XA.idlePhase === "fading") {
      if (calm()) return false;
      const now = performance.now();
      const t = Math.min(1, (now - XA.idleStart) / IDLE_FADE_MS);
      const fade = Math.max(0, 1 - t);
      if (root) root.style.opacity = fade <= 0 ? "0" : fade.toFixed(3);
      if (t >= 1) {
        if (root) {
          root.style.opacity = "1";
          root.style.transition = "";
          root.querySelectorAll("polygon").forEach(function (el) {
            el.style.transition = "";
            el.style.fillOpacity = "0";
          });
        }
        XA.heat.fill(0);
        XA.spark.fill(0);
        XA.rip = [];
        if (XA.wt) XA.wt.fill(0);
        XA.sweep = null;
        XA.idlePhase = "drips";
        XA.drips = [];
        XA.dripSpawnT = 0;
        clearActivityCanvas();
      }
      return true;
    }
    if (XA.idlePhase === "drips") {
      if (calm()) return false;
      drawIdleDrips(dt);
      return true;
    }
    const g = XA.cv.getContext("2d");
    const n = XA.heat.length, R = XA.R, rate = XA.rate;
    g.clearRect(0, 0, XA.W, XA.H);
    const up = 1 - Math.exp(-dt / 0.45);
    const down = 1 - Math.exp(-dt / 1.6);
    const fade = Math.exp(-dt / 0.55);
    const k = rate && XA.spr > 0 ? Math.min(1, 18 / XA.spr) : 0;
    let busy = false;
    for (let i = 0; i < n; i++) {
      const t = actTarget(i);
      let h = XA.heat[i];
      if (dt) h += (t - h) * (t > h ? up : down * XA.decay[i]);
      XA.heat[i] = h;
      let s = XA.spark[i] * (dt ? fade : 1);
      if (dt && k && !XA.calm && rate[i] > 0 && Math.random() < rate[i] * k * dt) {
        s = 0.7;
        if (t > 0.6 && XA.rip.length < 6 && Math.random() < 0.08) XA.rip.push({ i, a: 0 });
      }
      XA.spark[i] = s;
      if (XA.wt) XA.wt[i] -= XA.wt[i] * (down * XA.decay[i]);
      const v = Math.max(h, s * 0.9);
      if (v > 0.01) busy = true;
      if (v < 0.04) continue;
      const col = heatAt(0.28 + 0.44 * Math.min(1, h * 0.85 + s * 0.3));
      g.globalCompositeOperation = "source-over";
      g.globalAlpha = Math.min(0.82, v * 0.9);
      g.fillStyle = col;
      actHex(g, XA.xs[i], XA.ys[i], R * 0.96);
      g.fill();
      if (s > 0.25) {
        g.globalAlpha = (s - 0.2) * 0.35;
        g.fillStyle = heatAt(0.66);
        actHex(g, XA.xs[i], XA.ys[i], R * 0.42);
        g.fill();
      }
      if (v > 0.55) {
        g.globalAlpha = (v - 0.55) * 0.12;
        g.fillStyle = col;
        actHex(g, XA.xs[i], XA.ys[i], R * 1.7);
        g.fill();
      }
    }
    g.globalCompositeOperation = "source-over";
    g.lineWidth = 1;
    XA.rip = XA.rip.filter(r => (r.a += dt / 0.9) < 1);
    for (const r of XA.rip) {
      g.globalAlpha = 0.16 * (1 - r.a) * (1 - r.a);
      g.strokeStyle = heatAt(0.5 + 0.12 * (1 - r.a));
      actHex(g, XA.xs[r.i], XA.ys[r.i], R * (1.1 + r.a * 2.2));
      g.stroke();
    }
    if (XA.wt) {
      g.globalCompositeOperation = "source-over";
      for (let i = 0; i < n; i++) {
        const w = XA.wt[i];
        if (w < 0.04) continue;
        g.globalAlpha = Math.min(0.75, w * 0.95);
        g.fillStyle = heatAt(0.15 + 0.35 * Math.min(1, w));
        actHex(g, XA.xs[i], XA.ys[i], R * 0.96);
        g.fill();
      }
    }
    if (XA.sweep) {
      const s = XA.sweep;
      if (!XA.sweepLive && dt) s.inten *= Math.exp(-dt / 0.45);
      if (s.inten < 0.01) XA.sweep = null;
      else {
        const rowSy = mapCols < n ? XA.ys[mapCols] - XA.ys[0] : 8;
        // dispatch one band every 0.7s while prefill is live; each climbs at its own random speed
        if (XA.sweepLive && dt) {
          s.next = (s.next || 0) - dt;
          if (s.next <= 0) {
            s.next = 0.75 + Math.random() * 0.75;
            const bh = 0.75 + 0.5 * Math.random();
            const bandH = 5 * rowSy * bh;
            const wobAmp = 0.2 + 0.25 * Math.random(); // coherent enough that crossings truly overlap
            const wob = new Float32Array(mapCols);
            for (let c2 = 0; c2 < mapCols; c2++) wob[c2] = (Math.random() - 0.5) * bandH * wobAmp;
            const dir = Math.random() < 0.5 ? 1 : -1;
            s.bands.push({ y: dir > 0 ? XA.H + bandH / 2 : -bandH / 2, dir, speed: (XA.H / 2.2) * [0.6, 0.9, 1.2, 1.6][(Math.random() * 4) | 0], bh, wob });
          }
        }
        if (!s.bands) s.bands = [];
        s.bands = s.bands.filter(band => band.dir > 0 ? band.y > -(5 * rowSy * band.bh) / 2 : band.y < XA.H + (5 * rowSy * band.bh) / 2);
        if (s.inten < 0.01 && !s.bands.length) XA.sweep = null;
        else if (s.bands.length) {
          if (!XA.wv || XA.wv.length !== n) XA.wv = new Float32Array(n);
          XA.wv.fill(0);
          g.globalCompositeOperation = "source-over";
          for (const band of s.bands) {
            const bandH = 5 * rowSy * band.bh;
            if (dt) band.y -= dt * band.speed * band.dir;
            for (let i = 0; i < n; i++) {
              const dd = XA.ys[i] - (band.y + band.wob[i % mapCols]);
              const ad = Math.abs(dd);
              if (ad > bandH / 2) continue;
              if (Math.random() > 0.55) continue; // sparse scatter: ~45% of in-band hexes stay dark
              const fall = 1 - ad / (bandH / 2);
              XA.wv[i] += fall * s.inten; // overlap of bands adds intensity
              if (XA.wt) { const tgt = fall * s.inten; if (XA.wt[i] < tgt) XA.wt[i] += (tgt - XA.wt[i]) * 0.4; }
            }
          }
          for (let i = 0; i < n; i++) {
            const v = XA.wv[i] * (0.65 + 0.35 * Math.random());
            if (v < 0.03) continue;
            g.globalAlpha = Math.min(0.8, v * 1.2);
            // softens prefill bands so continuous prefill stays readable instead of flashing
            g.fillStyle = heatAt(Math.min(0.68, 0.25 + 0.38 * Math.min(1, v) + Math.max(0, v - 1) * 0.35));
            actHex(g, XA.xs[i], XA.ys[i], R * 0.96);
            g.fill();
          }
        }
      }
    }
    // idle animations — mode from settings (expert/prefill grid)
    const idleNow = XA.idleWanted || (!busy && !(rate && XA.spr > 0) && !(XA.sweep && (XA.sweepLive || (XA.sweep.bands && XA.sweep.bands.length))) && !(XA.wt && XA.wt.some(v => v > 0.02)));
    let ripBusy = false;
    if (idleNow) {
      if (!XA.wasIdle) {
        XA.wasIdle = true;
        if (XA.idleAnim === "random") XA.idleRoll = IDLE_KINDS[(Math.random() * IDLE_KINDS.length) | 0];
      }
    } else {
      XA.wasIdle = false;
    }
    if (idleNow && dt) {
      const mode = currentIdleMode();
      if (mode === "snake") ripBusy = idleSnake(g, dt);
      else if (mode === "raining") ripBusy = idleRaining(g, dt);
      else if (mode === "flame") ripBusy = idleFlame(g, dt);
      else if (mode === "matrix") ripBusy = idleRaining(g, dt, RAIN_MATRIX);
      else ripBusy = false;
    } else if (!idleNow) {
      XA.idleRip = [];
      XA.idleTarget = 0;
      XA.rainDrops = [];
      XA.rainT = 0;
      XA.mTr = null;
      XA.mE = null;
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-over";
    return busy || ripBusy || XA.rip.length > 0 || (rate != null && XA.spr > 0) || (XA.sweep && (XA.sweepLive || (XA.sweep.bands && XA.sweep.bands.length))) || (XA.wt && XA.wt.some(v => v > 0.02));
  }

  function attach(el) {
    loadHeatFromTheme();
    root = el;
    root.classList.add("map", "eased");
    mapKey = "";
    fixedW = null;
    buildMap(MAP_CELLS);
    const ro = new ResizeObserver(() => {
      mapKey = "";
      buildMap(MAP_CELLS);
    });
    ro.observe(el);
    return {
      feed(map, generating, pre) {
        XA.sweepLive = !!(pre && pre.live) && !generating;
        XA.idleWanted = false;
        if (generating && !map) {
          leaveIdle();
          // no per-expert telemetry (llama.cpp, vLLM, Tensorfold, ...): synthesize
          // decode activity so a busy model still shows movement on the map
          const n = XA.heat.length;
          const rates = new Array(n);
          const active = Math.max(4, Math.round(n * (0.08 + Math.random() * 0.10)));
          const idx = new Set();
          while (idx.size < active) idx.add((Math.random() * n) | 0);
          for (let i = 0; i < n; i++) rates[i] = idx.has(i) ? (0.8 + Math.random() * 3.0) : 0;
          actFeed(rates);
          if (document.hidden || performance.now() - XA.lastDraw > 120) actFrame(0.25);
          return;
        }
        if (!generating || !map) {
          if (XA.sweepLive) {
            leaveIdle();
            // prefill: no expert lookups yet; keep the base map visible and sweep a soft band
            XA.rate = null; XA.rip = []; // stale decode rates must not fire sparks during prefill
            if (!XA.sweep) XA.sweep = { inten: 0, bands: [] };
            XA.sweep.inten = Math.max(0.15, Math.min(0.75, (Number(pre.tok_s) || 0) / (pre.ref || 6000)));
            running = true;
            if (calm()) { actFrame(0); return; }
            actKick();
            if (document.hidden || performance.now() - XA.lastDraw > 120) actFrame(0.25);
          } else {
            const mode = currentIdleMode();
            if (mode === "fadedrip") {
              actFeed(null);
              XA.idleWanted = true;
              if (calm()) {
                if (root) {
                  root.style.opacity = "1";
                  root.querySelectorAll("polygon").forEach(function (el) {
                    el.style.transition = "";
                    el.style.fillOpacity = "0";
                  });
                }
                clearActivityCanvas();
                running = false;
                return;
              }
              running = true;
              if (XA.idlePhase === "none") {
                XA.idlePhase = "fading";
                XA.idleStart = performance.now();
                if (root) {
                  root.style.transition = "";
                  root.style.opacity = "1";
                }
              }
              actKick();
              return;
            }
            actFeed(null);
            XA.idleWanted = true;
            // keep the rAF loop alive so idle animation runs at display rate,
            // not at poll rate; the gated sync step is the throttled-tab fallback
            running = true;
            if (document.hidden || performance.now() - XA.lastDraw > 120) actFrame(0.25);
            // legacy idle modes: every hex fades on its own random clock
            if (root) root.querySelectorAll("polygon").forEach(function (el) {
              if (el.style.fillOpacity !== "0") {
                var dl = (Math.random() * 0.7).toFixed(2);
                var du = (0.5 + Math.random() * 0.9).toFixed(2);
                el.style.transition = "fill-opacity " + du + "s ease " + dl + "s, opacity .8s ease, stroke .4s ease";
                el.style.fillOpacity = "0";
              }
            });
          }
          return;
        }
        leaveIdle();
        if (map.kind === "experts" && map.tier && map.recent && map.routed) {
          drawExpertMap(map);
        } else if (map.routed) {
          buildMap(map.routed.length);
          actFeed(map.routed);
        }
      },
      destroy() {
        running = false;
        if (XA.raf) cancelAnimationFrame(XA.raf);
        ro.disconnect();
        root = null;
      },
    };
  }

  return {
    attach, MAP_CELLS, cols: () => mapCols, cellW: () => mapW,
    // Forced rebuild for width changes (sidebar steppers). buildMap's key check
    // dedupes; reading clientWidth inside forces layout so the new width is seen.
    reflow() { if (root) buildMap(MAP_CELLS); },
    refreshTheme() { loadHeatFromTheme(); if (XA.cv) actFrame(0); },
    setCalm(on) {
      XA.calm = !!on;
      if (XA.calm) {
        XA.spark.fill(0);
        XA.rip = [];
        if (XA.idlePhase !== "none") {
          leaveIdle();
          if (root) root.style.opacity = "1";
        }
        if (XA.cv) actFrame(0);
      } else if (XA.cv && !document.hidden) {
        running = true;
        actKick();
      }
    },
    setIdleAnim(kind) {
      if (!kind || kind === "raindrop" || kind === "fadescan") kind = "fadedrip";
      XA.idleAnim = kind === "random" || IDLE_KINDS.includes(kind) ? kind : "fadedrip";
      XA.idleRoll = XA.idleAnim === "random"
        ? IDLE_KINDS[(Math.random() * IDLE_KINDS.length) | 0] : null;
      leaveIdle();
      if (root) root.style.opacity = "1";
      XA.idleRip = []; XA.idleTarget = 0; XA.rainDrops = []; XA.rainT = 0; XA.mTr = null; XA.mE = null;
      if (XA.cv && !document.hidden && !calm()) { running = true; actKick(); }
    },
  };
  }
  return { create: createState };
})();
/* ---- shared: falling hexes (owner spec 0.1.644, grid-locked rework 0.1.645) ----
   Random hexes travel along the grid's rows right-to-left at cell size and merge
   into the lit bar's leading edge: a faller is removed when it reaches the
   frontier cell's center and a same-size hex flashes there and fades out - the
   faller became part of the bar and disappeared into it. Each faller drags a
   slight fading ghost tail (6 ghosts) and each one flicker/breathe on its own
   clock as it falls. Unit-agnostic: caller passes the band rect, cell
   radius, speed, rows + rowY(k), frontX(row) (frontier cell-center x for that
   row) and color. Pure math + canvas paths: no DOM, no globals. */
const HexFall = (() => {
  function hexAt(g, x, y, R, rgb, a) {
    if (a < 0.015 || R <= 0.4) return;
    g.globalAlpha = Math.min(1, a);
    g.fillStyle = "rgb(" + (rgb[0] | 0) + "," + (rgb[1] | 0) + "," + (rgb[2] | 0) + ")";
    g.beginPath();
    for (let k = 0; k < 6; k++) {
      const ang = Math.PI / 3 * k - Math.PI / 2;
      const px = x + Math.cos(ang) * R, py = y + Math.sin(ang) * R;
      k ? g.lineTo(px, py) : g.moveTo(px, py);
    }
    g.closePath();
    g.fill();
  }
  const MERGE_DUR = 0.3;
  function create() {
    let list = [], merges = [], next = 0.4;
    return {
      reset() { list = []; merges = []; next = 0.25 + Math.random() * 0.8; },
      step(dt, o) {
        const maxN = Math.max(5, Math.min(16, Math.round(o.w / 80)));
        next -= dt;
        if (next <= 0 && list.length < maxN) {
          const k = Math.max(0, Math.min(o.rows - 1, (Math.random() * o.rows) | 0));
          list.push({
            x: o.x + o.w + o.r + Math.random() * o.w * 0.05,
            y: o.rowY(k), row: k,
            sp: o.speed * (0.8 + Math.random() * 0.4),
            age: 0,
            flF: 1.6 + Math.random() * 2.6, flPh: Math.random() * 6.283,
            flAmp: 0.09 + Math.random() * 0.07,
          });
          next = 0.35 + Math.random() * 1.25;
          if (Math.random() < 0.14) next *= 0.22;
        }
        for (let i = list.length - 1; i >= 0; i--) {
          const f = list[i];
          f.age += dt;
          f.x -= f.sp * dt;
          if (f.x <= o.frontX(f.row)) {
            merges.push({ x: o.frontX(f.row), y: f.y, t: 0 });
            list.splice(i, 1);
          }
        }
        for (let i = merges.length - 1; i >= 0; i--) {
          merges[i].t += dt;
          if (merges[i].t >= MERGE_DUR) merges.splice(i, 1);
        }
      },
      draw(g, o) {
        for (const f of list) {
          const a = Math.min(1, f.age * 3.4) * 0.62 *
            (1 + f.flAmp * Math.sin(f.age * f.flF * 6.283 + f.flPh));
          const gap = Math.max(o.r * 0.95, f.sp * 0.05);
          for (let k = 6; k >= 1; k--) {
            hexAt(g, f.x + k * gap, f.y, o.r * (1 - k * 0.07), o.color, a * 0.45 * Math.pow(1 - k / 7, 1.2));
          }
          hexAt(g, f.x, f.y, o.r, o.color, a);
        }
        for (const m of merges) {
          const u = m.t / MERGE_DUR;
          hexAt(g, m.x, m.y, o.r, o.color, 0.85 * (1 - u) * (1 - u));
        }
      },
      count() { return list.length; },
      busy() { return list.length > 0 || merges.length > 0; },
    };
  }
  return { create };
})();
if (typeof window !== "undefined") window.HexFall = HexFall;
