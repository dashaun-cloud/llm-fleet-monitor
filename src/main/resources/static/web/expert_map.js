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

  let mapKey = "", easeSeq = 0, mapCols = 36, mapW = 0, root = null, running = false, fixedW = null;
  const IDLE_KINDS = ["raindrop", "raining", "flame", "matrix", "snake"];
  const XA = {
    sweep: null, sweepLive: false, cv: null, W: 0, H: 0, xs: null, ys: null, R: 0, sx: 0,
    rate: null, base: 0, scale: 1, heat: null, spark: null, decay: null, order: null, oi: 0, rip: [],
    raf: 0, last: 0, spr: 0, idleRip: [], idleTarget: 0,
    idleAnim: "raindrop", idleRoll: null, wasIdle: false, idleWanted: false, rainDrops: [], rainT: 0, rainE: null,
    mTr: null, mE: null, snk: null, lastDraw: 0, flP: null, flS: null, flY0: null, flInv: 1, flameT: 0,
  };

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
      if (aspect >= 0.72 && aspect <= 1.38) {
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
    let lay;
    if (fixedW == null) {
      const H0 = root.clientHeight;
      if (!H0) return false;
      lay = mapLayout(N, W, H0, 1, pad);
      if (!(lay.w >= 3)) return false;
      fixedW = lay.w;
    } else {
      lay = fixedLayout(N, W, fixedW, 1, pad);
    }
    const H = Math.ceil(lay.usedH);
    const key = `${N}|${W}x${H}|${pad}`;
    if (key === mapKey) return true;
    mapKey = key;
    const { c, r, w, h } = lay;
    const g = 1, sx = w + g, sy = h * 0.75 + g * 0.87;
    mapCols = c;
    mapW = w;
    const usedW = c * sx + sx / 2 - g;
    const usedH = r * sy + h * 0.25;
    const ox = Math.max(1, (W - usedW) / 2);
    const oy = (H - usedH) / 2;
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
    root.style.height = H + "px";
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

  function actFeed(rates) {
    if (!XA.cv) return;
    if (!rates || rates.length !== XA.heat.length) {
      XA.rate = null;
      XA.rip = [];
      // keep looping while anything is still bright so the canvas fades out
      running = XA.heat.some(h => h > 0.01) || XA.spark.some(s => s > 0.01);
      if (still()) { XA.heat.fill(0); XA.spark.fill(0); actFrame(0); return; }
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
    if (still()) {
      for (let i = 0; i < XA.heat.length; i++) XA.heat[i] = actTarget(i);
      XA.spark.fill(0);
      actFrame(0);
      return;
    }
    actKick();
  }

  function actKick() {
    if (document.hidden) return;
    if (XA.raf || still()) {
      if (still() && XA.cv) actFrame(0);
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
    const g = XA.cv.getContext("2d");
    const n = XA.heat.length, R = XA.R, rate = XA.rate;
    g.clearRect(0, 0, XA.W, XA.H);
    const up = 1 - Math.exp(-dt / 0.25);
    const down = 1 - Math.exp(-dt / 1.4);
    const fade = Math.exp(-dt / 0.28);
    const k = rate && XA.spr > 0 ? Math.min(1, 70 / XA.spr) : 0;
    let busy = false;
    for (let i = 0; i < n; i++) {
      const t = actTarget(i);
      let h = XA.heat[i];
      if (dt) h += (t - h) * (t > h ? up : down * XA.decay[i]);
      XA.heat[i] = h;
      let s = XA.spark[i] * (dt ? fade : 1);
      if (dt && k && rate[i] > 0 && Math.random() < rate[i] * k * dt) {
        s = 1;
        if (t > 0.6 && XA.rip.length < 10 && Math.random() < 0.12) XA.rip.push({ i, a: 0 });
      }
      XA.spark[i] = s;
      if (XA.wt) XA.wt[i] -= XA.wt[i] * (down * XA.decay[i]);
      const v = Math.max(h, s * 0.9);
      if (v > 0.01) busy = true;
      if (v < 0.04) continue;
      const col = heatAt(0.3 + 0.56 * Math.min(1, h + s * 0.45));
      g.globalCompositeOperation = "source-over";
      g.globalAlpha = Math.min(1, v * 1.15);
      g.fillStyle = col;
      actHex(g, XA.xs[i], XA.ys[i], R * 0.96);
      g.fill();
      g.globalCompositeOperation = "lighter";
      if (s > 0.3) {
        g.globalAlpha = (s - 0.3) * 0.8;
        g.fillStyle = heatAt(0.92);
        actHex(g, XA.xs[i], XA.ys[i], R * 0.5);
        g.fill();
      }
      if (v > 0.5) {
        g.globalAlpha = (v - 0.5) * 0.3;
        g.fillStyle = col;
        actHex(g, XA.xs[i], XA.ys[i], R * 2);
        g.fill();
      }
    }
    g.globalCompositeOperation = "lighter";
    g.lineWidth = 1;
    XA.rip = XA.rip.filter(r => (r.a += dt / 0.9) < 1);
    for (const r of XA.rip) {
      g.globalAlpha = 0.28 * (1 - r.a) * (1 - r.a);
      g.strokeStyle = heatAt(0.7 + 0.16 * (1 - r.a));
      actHex(g, XA.xs[r.i], XA.ys[r.i], R * (1.1 + r.a * 2.4));
      g.stroke();
    }
    if (XA.wt) {
      g.globalCompositeOperation = "source-over";
      for (let i = 0; i < n; i++) {
        const w = XA.wt[i];
        if (w < 0.04) continue;
        g.globalAlpha = Math.min(1, w * 1.25);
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
            s.next = 0.5 + Math.random() * 0.5;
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
            const v = XA.wv[i] * (0.6 + 0.4 * Math.random());
            if (v < 0.03) continue;
            g.globalAlpha = Math.min(1, v * 1.6);
            // single bands peak mid-blue; overlapping bands jump to bright blue (cap 0.9, never white)
            g.fillStyle = heatAt(Math.min(0.9, 0.28 + 0.5 * Math.min(1, v) + Math.max(0, v - 1) * 0.6));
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
      const mode = (XA.idleAnim === "random" ? (XA.idleRoll || IDLE_KINDS[0]) : XA.idleAnim) || "raindrop";
      if (mode === "snake") ripBusy = idleSnake(g, dt);
      else if (mode === "raining") ripBusy = idleRaining(g, dt);
      else if (mode === "flame") ripBusy = idleFlame(g, dt);
      else if (mode === "matrix") ripBusy = idleRaining(g, dt, RAIN_MATRIX);
      else ripBusy = idleRaindrop(g, dt);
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
          // no per-expert telemetry (llama.cpp): synthesize decode activity —
          // random hexes fire at decode-like rates so the grid sparkles
          const n = XA.heat.length;
          const rates = new Array(n);
          const active = Math.max(4, Math.round(n * (0.12 + Math.random() * 0.16)));
          const idx = new Set();
          while (idx.size < active) idx.add((Math.random() * n) | 0);
          for (let i = 0; i < n; i++) rates[i] = idx.has(i) ? (1.0 + Math.random() * 4.0) : 0;
          actFeed(rates);
          if (document.hidden || performance.now() - XA.lastDraw > 120) actFrame(0.25);
          return;
        }
        if (!generating || !map) {
          if (XA.sweepLive) {
            // prefill: no expert lookups yet — sweep a reading band across the dark grid
            XA.rate = null; XA.rip = []; // stale decode rates must not fire white sparks during prefill
            if (root) root.querySelectorAll("polygon").forEach(function (el) {
              if (el.style.opacity !== "0") { el.style.transition = ""; el.style.opacity = "0"; }
            });
            if (!XA.sweep) XA.sweep = { inten: 0, bands: [] };
            XA.sweep.inten = Math.max(0.3, Math.min(1, (Number(pre.tok_s) || 0) / (pre.ref || 6000)));
            running = true;
            if (still()) { actFrame(0); return; }
            actKick();
            if (document.hidden || performance.now() - XA.lastDraw > 120) actFrame(0.25);
          } else {
            actFeed(null);
            XA.idleWanted = true;
            // keep the rAF loop alive so idle animation runs at display rate,
            // not at poll rate; the gated sync step is the throttled-tab fallback
            running = true;
            if (document.hidden || performance.now() - XA.lastDraw > 120) actFrame(0.25);
            // idle: every hex fades on its own random clock — some faster than others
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
    setIdleAnim(kind) {
      XA.idleAnim = kind === "random" || IDLE_KINDS.includes(kind) ? kind : "raindrop";
      if (kind === "random") XA.idleRoll = IDLE_KINDS[(Math.random() * IDLE_KINDS.length) | 0];
      XA.idleRip = []; XA.idleTarget = 0; XA.rainDrops = []; XA.rainT = 0; XA.mTr = null; XA.mE = null;
      if (XA.cv && !document.hidden) { running = true; actKick(); }
    },
  };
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

/* Hex dashboard (stage 2): big 576-expert hexagon, scaled-up context bar,
   mixed avionics gauges — canvas-driven. rAF loop is the driver; the gated
   sync fallback matches the sidebar grids. Never touches ExpertMap state. */
const HexDash = (() => {
  const TAU = Math.PI * 2;
  let entered = false, raf = 0, last = 0, lastDraw = 0;
  let box = null, cvHex = null, cvG = null, cvCtx = null, badge = null;

  /* ---- theme ---- */
  let HEAT = [[0, [10, 24, 48]], [0.32, [24, 88, 168]], [0.58, [56, 150, 220]], [0.78, [130, 200, 255]], [1, [248, 252, 255]]];
  let TIERS = [[30, 64, 175], [37, 99, 235], [30, 58, 95], [71, 85, 105]];
  let CTXC = [56, 189, 248], TXT = [230, 237, 243], MUT = [139, 148, 158], BRD = [48, 54, 61], SKYC = [88, 166, 255];
  function parseColor(raw) {
    if (!raw) return null;
    const probe = document.createElement('span');
    probe.style.color = raw.trim();
    document.documentElement.appendChild(probe);
    const m = getComputedStyle(probe).color.match(/[\d.]+/g);
    probe.remove();
    return m && m.length >= 3 ? [+m[0], +m[1], +m[2]] : null;
  }
  function loadTheme() {
    const s = getComputedStyle(document.documentElement);
    const stops = [];
    for (let i = 0; i < 5; i++) { const rgb = parseColor(s.getPropertyValue('--heat-' + i)); if (rgb) stops.push([i / 4, rgb]); }
    if (stops.length >= 2) HEAT = stops;
    const t = [0, 1, 2, 3].map(i => parseColor(s.getPropertyValue('--hex-t' + i)));
    if (t.every(Boolean)) TIERS = t;
    const pick = (name, dst) => { const c = parseColor(s.getPropertyValue(name)); if (c) { dst[0] = c[0]; dst[1] = c[1]; dst[2] = c[2]; } };
    pick('--ctx-hex', CTXC); pick('--text', TXT); pick('--muted', MUT); pick('--border', BRD); pick('--sky', SKYC);
  }
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  function heatAt(t) {
    t = clamp(t, 0, 1);
    const i = HEAT.findIndex(s => s[0] >= t);
    const b = HEAT[Math.max(1, i)], a = HEAT[Math.max(0, i - 1)];
    const f = b[0] === a[0] ? 0 : (t - a[0]) / (b[0] - a[0]);
    return 'rgb(' + a[1].map((c, k) => Math.round(c + (b[1][k] - c) * f)).join(',') + ')';
  }
  const rgba = (c, a) => 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')';

  /* ---- big hexagon lattice: side-15 hexagon (631 cells), 576 lit ---- */
  const SIDE = 15, LIT = 576;
  let lat = null; // {x,y,exp:Int32Array, n, maxR}
  function buildLattice() {
    const cells = [];
    for (let q = -SIDE + 1; q <= SIDE - 1; q++) for (let r = -SIDE + 1; r <= SIDE - 1; r++) {
      const s = -q - r;
      if (Math.abs(s) > SIDE - 1) continue;
      const ring = Math.max(Math.abs(q), Math.abs(r), Math.abs(s));
      const ang = Math.atan2(1.5 * r, Math.sqrt(3) * (q + r / 2));
      cells.push({ q, r, ring, ang });
    }
    cells.sort((a, b) => a.ring - b.ring || a.ang - b.ang);
    const n = cells.length;
    const exp = new Int32Array(n).fill(-1);
    let ei = 0;
    for (let i = 0; i < n; i++) if (cells[i].ring < SIDE - 1) exp[i] = ei++;
    const ringIdx = [];
    for (let i = 0; i < n; i++) if (cells[i].ring === SIDE - 1) ringIdx.push(i);
    const need = LIT - ei; // 29 of 84, evenly spaced
    for (let j = 0; j < ringIdx.length; j++) {
      if (Math.floor(j * need / ringIdx.length) !== Math.floor((j - 1) * need / ringIdx.length)) exp[ringIdx[j]] = ei++;
    }
    const xs = new Float32Array(n), ys = new Float32Array(n);
    let maxR = 0;
    for (let i = 0; i < n; i++) {
      xs[i] = Math.sqrt(3) * (cells[i].q + cells[i].r / 2);
      ys[i] = 1.5 * cells[i].r;
      const d = Math.hypot(xs[i], ys[i]) + 1.05;
      if (d > maxR) maxR = d;
    }
    lat = { x: xs, y: ys, exp, n, maxR };
  }

  /* ---- state ---- */
  const st = {
    online: false, model: '', decode_live: false, prefill_live: false,
    decode_tok_s: 0, prefill_tok_s: 0, queue: 0, hit_rate: null,
    cpu_pct: null, cores: null, threads: null, ram_gib: null, ram_total_gib: null,
    pcie_mb_s: null, gpu: [], experts_map: null, ctx_pct: 0,
    reduce: false, temp_unit: 'celsius', preRef: 6000,
  };
  let rot = 0, rotSpd = 0;
  let heat = null, spark = null, decay = null, wt = null, wv = null, bloom = null;
  let rate = null, base = 0, scale = 1, spr = 0;
  let bands = [], bandNext = 0;
  let rips = [], ripTarget = 0;

  function syncActivity() {
    const n = LIT;
    if (!heat || heat.length !== n) {
      heat = new Float32Array(n); spark = new Float32Array(n); wt = new Float32Array(n); wv = new Float32Array(n); bloom = new Float32Array(n);
      decay = Float32Array.from({ length: n }, () => 0.45 + Math.random() * 1.35);
    }
    const m = st.experts_map;
    if (m && m.tier && m.routed && m.recent && m.routed.length === n) {
      rate = Float32Array.from(m.routed, v => (v > 0 ? v : 0));
      const all = Array.from(rate).sort((a, b) => a - b);
      const on = all.filter(v => v > 0);
      base = all.length ? all[Math.floor(all.length * 0.3)] : 0;
      scale = Math.max(1, (all.length ? all[Math.min(all.length - 1, Math.floor(all.length * 0.97))] : 0) - base);
      spr = on.reduce((a, b) => a + b, 0);
      st._med = [...m.recent].sort((a, b) => a - b)[n >> 1] || 1;
      st._tier = m.tier; st._recent = m.recent;
    } else {
      // no expert telemetry (llama.cpp): synthesize decode sparkle like ExpertMap does
      rate = null; spr = 0;
      if (st.decode_live) {
        rate = new Float32Array(n);
        const active = Math.max(4, Math.round(n * (0.12 + Math.random() * 0.16)));
        const idx = new Set();
        while (idx.size < active) idx.add((Math.random() * n) | 0);
        for (let i = 0; i < n; i++) rate[i] = idx.has(i) ? (1.0 + Math.random() * 4.0) : 0;
        const all = Array.from(rate).sort((a, b) => a - b);
        base = all[Math.floor(all.length * 0.3)];
        scale = Math.max(1, all[Math.floor(all.length * 0.97)] - base);
        spr = Array.from(rate).reduce((a, b) => a + b, 0);
      }
      st._med = 1; st._tier = null; st._recent = null;
    }
  }

  /* ---- state machine: idle / thinking / generating ---- */
  function stateName() {
    if (!st.online || !st.model) return 'offline';
    if (st.decode_live) return 'generating';
    if (st.prefill_live) return 'thinking';
    return 'idle';
  }

  /* ---- context bar ---- */
  let ctxG = null; // {w,h,cols,rows,N,xs,ys,R,pitch}
  let ctxLast = null, ctxSweep = null, ctxPairs = [], ctxFlash = null, ctxRip = null;
  let ctxFall = HexFall.create();
  function buildCtx(W, H) {
    const w = 9, gap = 1.6;
    const sx = w + gap, h = w * 1.1547, sy = h * 0.75 + gap * 0.87;
    const cols = Math.max(20, Math.floor((W - gap) / sx));
    const rows = Math.max(3, Math.floor((H - h * 0.25) / sy));
    const xs = new Float32Array(cols * rows), ys = new Float32Array(cols * rows);
    for (let i = 0; i < cols * rows; i++) {
      const row = Math.floor(i / cols), col = i % cols;
      xs[i] = w / 2 + col * sx + (row % 2 ? sx / 2 : 0);
      ys[i] = h / 2 + row * sy;
    }
    ctxG = { w, h, cols, rows, N: cols * rows, xs, ys, R: w / 2 };
    ctxLast = null; ctxSweep = null; ctxPairs = []; ctxFlash = null; ctxRip = null;
    ctxFall.reset();
  }
  const ctxBase = (col, target) => 0.18 + 0.72 * (target > 1 ? col / (target - 1) : 0);
  function ctxFront(ts) {
    const S = ctxSweep, d = Math.abs(S.target - S.prev);
    return S.prev + (S.target - S.prev) * (d ? Math.min(1, (ts - S.start) / 1000 * ctxG.cols / d) : 1);
  }
  function ctxSetPct(pct) {
    if (!ctxG) return;
    st.ctx_pct = pct;
    const act = Math.round(clamp(pct, 0, 100) / 100 * ctxG.N);
    const cols = Math.ceil(act / ctxG.rows);
    if (ctxLast && ctxLast.act === act && ctxLast.cols === cols) return;
    ctxPairs = []; ctxFlash = null;
    if (ctxLast && ctxLast.act > 0 && act === 0) ctxRip = null;
    if (st.reduce) {
      ctxSweep = null; ctxLast = { act, cols };
      ctxRip = act === 0 ? { list: [], target: 0 } : null;
      return;
    }
    const from = ctxSweep ? ctxFront(performance.now()) : (ctxLast ? ctxLast.cols : 0);
    ctxSweep = { start: performance.now(), act, prev: from, target: cols, wob: Array.from({ length: ctxG.cols }, () => (Math.random() - 0.5) * 1.4) };
    ctxLast = { act, cols };
  }
  function ctxMakeBreathe(act) {
    ctxPairs = [];
    if (st.reduce || act <= 0 || !ctxG || !ctxLast) return;
    const { cols, rows, N } = ctxG;
    const lc = Math.max(1, Math.ceil(act / rows));
    if (lc < 1 || lc + 1 > cols) return;
    for (let k = 0; k < rows; k++) {
      const f = k * cols + (lc - 1), d = k * cols + lc;
      if ((lc - 1) * rows + k >= act) continue;
      if (f < 0 || f >= N || d < 0 || d >= N) continue;
      ctxPairs.push({ f, d, first: true, ph: 'rest', t: Math.random() * 1.2, p: 0 });
    }
  }
  function ctxStepPairs(dt) {
    const { cols } = ctxG;
    const lc = Math.max(1, Math.ceil(ctxLast.act / ctxG.rows));
    for (const p of ctxPairs) {
      p.t -= dt;
      if (p.ph === 'rest') { if (p.t <= 0) { p.ph = 'on'; p.t = 0.12; } }
      else if (p.ph === 'on') { p.p = Math.min(1, p.p + dt / 0.12); if (p.t <= 0) { p.ph = 'hold'; p.t = 0.35 + Math.random() * 0.45; } }
      else if (p.ph === 'hold') { if (p.t <= 0) { p.ph = 'off'; p.t = 0.12; } }
      else { p.p = Math.max(0, p.p - dt / 0.12); if (p.t <= 0) { p.first = false; p.ph = 'rest'; p.t = 0.35 + Math.random() * 0.75; } }
    }
  }
  let lc0 = 1;

  /* ---- gauges ---- */
  const GA = [
    { k: 'decode', label: 'DECODE', style: 'dial', unit: 'tok/s', floor: 50 },
    { k: 'prefill', label: 'PREFILL', style: 'dial', unit: 'tok/s', floor: 500 },
    { k: 'cpu', label: 'CPU', style: 'dial', unit: '%', floor: 100 },
    { k: 'gpu0u', label: 'GPU 0 LOAD', style: 'arc', unit: '%', floor: 100 },
    { k: 'gpu1u', label: 'GPU 1 LOAD', style: 'arc', unit: '%', floor: 100 },
    { k: 'hit', label: 'VRAM HIT', style: 'arc', unit: '%', floor: 100 },
    { k: 'gpu0t', label: 'GPU 0 TEMP', style: 'bar', unit: '', floor: 100 },
    { k: 'gpu1t', label: 'GPU 1 TEMP', style: 'bar', unit: '', floor: 100 },
    { k: 'gpu0m', label: 'GPU 0 MEM', style: 'bar', unit: 'GiB', floor: 8 },
    { k: 'gpu1m', label: 'GPU 1 MEM', style: 'bar', unit: 'GiB', floor: 8 },
    { k: 'ram', label: 'RAM', style: 'bar', unit: 'GiB', floor: 8 },
    { k: 'pcie', label: 'PCIe', style: 'bar', unit: 'MB/s', floor: 200 },
    { k: 'gpu0p', label: 'GPU 0 PWR', style: 'seg', unit: 'W', floor: 100 },
    { k: 'gpu1p', label: 'GPU 1 PWR', style: 'seg', unit: 'W', floor: 100 },
    { k: 'queue', label: 'QUEUE', style: 'seg', unit: '', floor: 8 },
  ];
  const gv = {}; // k -> {cur, pk, max}
  for (const g of GA) gv[g.k] = { cur: 0, pk: 0, max: g.floor };
  function niceCeil(v) {
    if (v <= 0) return 1;
    const e = Math.pow(10, Math.floor(Math.log10(v)));
    const m = v / e;
    return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * e;
  }
  function gaugeTarget(k) {
    const g0 = st.gpu[0] || null, g1 = st.gpu[1] || null;
    const temp = c => (c == null ? null : st.temp_unit === 'fahrenheit' ? c * 9 / 5 + 32 : c);
    switch (k) {
      case 'decode': return st.online && st.model ? (st.decode_tok_s || 0) : 0;
      case 'prefill': return st.online && st.model ? (st.prefill_tok_s || 0) : 0;
      case 'cpu': return st.cpu_pct != null ? st.cpu_pct : 0;
      case 'gpu0u': return g0 && g0.util != null ? g0.util : 0;
      case 'gpu1u': return g1 && g1.util != null ? g1.util : 0;
      case 'hit': return st.hit_rate != null ? st.hit_rate * 100 : 0;
      case 'gpu0t': { const t = g0 ? temp(g0.temp) : null; return t != null ? t : 0; }
      case 'gpu1t': { const t = g1 ? temp(g1.temp) : null; return t != null ? t : 0; }
      case 'gpu0m': return g0 && g0.mem_gib != null ? g0.mem_gib : 0;
      case 'gpu1m': return g1 && g1.mem_gib != null ? g1.mem_gib : 0;
      case 'ram': return st.ram_gib != null ? st.ram_gib : 0;
      case 'pcie': return st.pcie_mb_s != null ? st.pcie_mb_s : 0;
      case 'gpu0p': return g0 && g0.power != null ? g0.power : 0;
      case 'gpu1p': return g1 && g1.power != null ? g1.power : 0;
      case 'queue': return st.queue || 0;
    }
    return 0;
  }
  function gaugeMax(k, dt) {
    const g = GA.find(x => x.k === k), v = gv[k];
    const tgt = gaugeTarget(k);
    v.pk = Math.max(tgt, v.pk * Math.exp(-dt / 20));
    if (k === 'gpu0m' || k === 'gpu1m' || k === 'ram') {
      const tot = k === 'ram' ? st.ram_total_gib : (k === 'gpu0m' ? (st.gpu[0] || {}).mem_total_gib : (st.gpu[1] || {}).mem_total_gib);
      return tot != null ? tot : g.floor;
    }
    return niceCeil(Math.max(v.pk * 1.15, g.floor));
  }
  function gaugeText(k) {
    const v = gv[k], g = GA.find(x => x.k === k);
    const tgt = gaugeTarget(k);
    if (!st.online || !st.model) return '—';
    if (k === 'gpu0m' || k === 'gpu1m') {
      const row = k === 'gpu0m' ? st.gpu[0] : st.gpu[1];
      if (!row || row.mem_gib == null) return '—';
      return row.mem_gib.toFixed(1) + '/' + (row.mem_total_gib != null ? row.mem_total_gib.toFixed(0) : '?');
    }
    if (k === 'ram') return st.ram_gib != null ? st.ram_gib.toFixed(1) : '—';
    if (k === 'queue') return String(Math.round(tgt));
    if (k === 'decode' || k === 'prefill') return String(Math.round(tgt));
    if (k === 'pcie') return String(Math.round(tgt));
    if (k === 'gpu0t' || k === 'gpu1t') return String(Math.round(tgt)) + (st.temp_unit === 'fahrenheit' ? '°F' : '°C');
    if (k === 'gpu0p' || k === 'gpu1p') return String(Math.round(tgt)) + 'W';
    return String(Math.round(tgt)) + '%';
  }

  /* ---- canvas helpers ---- */
  function sizeCanvas(cv) {
    const dpr = Math.min(2, devicePixelRatio || 1);
    const w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h) return null;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    }
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { g, w, h };
  }
  function hexPath(g, x, y, R) {
    g.beginPath();
    for (let k = 0; k < 6; k++) {
      const a = Math.PI / 3 * k - Math.PI / 2;
      const px = x + Math.cos(a) * R, py = y + Math.sin(a) * R;
      k ? g.lineTo(px, py) : g.moveTo(px, py);
    }
    g.closePath();
  }

  /* ---- big hexagon frame ---- */
  function drawHex(g, W, H, dt) {
    g.clearRect(0, 0, W, H);
    const sn = stateName();
    const targetSpd = st.reduce ? 0 : sn === 'generating' ? 0.12 : sn === 'thinking' ? 0.05 : sn === 'idle' ? 0.015 : 0;
    rotSpd += (targetSpd - rotSpd) * Math.min(1, dt / 1.0);
    rot += rotSpd * dt;
    if (!lat) return;
    const gs = Math.min(W, H) / 2 * 0.92 / lat.maxR;
    const cx = W / 2, cy = H / 2;
    const R = gs; // cell radius in px (lattice unit 1)
    g.save();
    g.translate(cx, cy);
    g.rotate(rot);
    const offline = sn === 'offline';
    // activity easing (generating heat, thinking bands, idle ripples)
    const up = 1 - Math.exp(-dt / 0.25), down = 1 - Math.exp(-dt / 1.4);
    const fade = Math.exp(-dt / 0.28);
    const kSpark = rate && spr > 0 ? Math.min(1, 70 / spr) : 0;
    if (sn === 'thinking' && dt && !st.reduce) {
      bandNext -= dt;
      if (bandNext <= 0) {
        bandNext = 0.5 + Math.random() * 0.5;
        const dir = Math.random() < 0.5 ? 1 : -1;
        const bh = 0.75 + 0.5 * Math.random();
        const wob = new Float32Array(LIT);
        for (let i = 0; i < LIT; i++) wob[i] = (Math.random() - 0.5) * 7.5 * bh * 0.45;
        bands.push({ y: dir > 0 ? 24 : -24, dir, speed: (48 / 2.2) * [0.6, 0.9, 1.2, 1.6][(Math.random() * 4) | 0], bh, wob });
      }
    } else if (sn !== 'thinking') bands = [];
    const inten = clamp((st.prefill_tok_s || 0) / (st.preRef || 6000), 0.3, 1);
    wv.fill(0);
    if (st.reduce && sn === 'thinking') wv.fill(inten); // static tint, no motion
    for (const band of bands) {
      if (dt) band.y -= dt * band.speed * band.dir;
      const bandH = 7.5 * band.bh;
      for (let i = 0; i < LIT; i++) {
        const dd = lat.y[i] - (band.y + band.wob[i]);
        const ad = Math.abs(dd);
        if (ad > bandH / 2) continue;
        if (Math.random() > 0.55) continue; // ~45% of in-band cells stay dark
        wv[i] += (1 - ad / (bandH / 2)) * inten;
      }
    }
    bands = bands.filter(b => b.dir > 0 ? b.y > -28 : b.y < 28);
    // idle ripples
    if (sn === 'idle' && !st.reduce && dt) {
      if (!ripTarget) ripTarget = 5 + ((Math.random() * 6) | 0);
      rips = rips.filter(r => (r.t += dt) < r.dur);
      if (!rips.length) ripTarget = 5 + ((Math.random() * 6) | 0);
      if (rips.length < ripTarget) {
        const i = (Math.random() * lat.n) | 0;
        rips.push({ x: lat.x[i], y: lat.y[i], t: 0, dur: 1 + 2 * Math.random() });
      }
    } else if (sn !== 'idle') { rips = []; ripTarget = 0; }
    const Rr = 30;
    // cells
    let microBudget = 220;
    for (let i = 0; i < lat.n; i++) {
      const e = lat.exp[i];
      const x = lat.x[i] * gs, y = lat.y[i] * gs;
      if (e < 0) { // dark border cell: faint outline only
        if (dt >= 0) {
          g.globalAlpha = offline ? 0.05 : 0.09;
          g.strokeStyle = rgba(BRD, 1);
          g.lineWidth = 1;
          hexPath(g, x, y, R * 0.92);
          g.stroke();
        }
        continue;
      }
      // base tier fill, recent-driven
      let a = 0.10;
      if (!offline && st._tier) {
        const rec = st._recent[e] || 0;
        a = 0.10 + 0.30 * (1 - Math.exp(-rec / (st._med || 1) / 6));
      }
      const tier = st._tier ? (st._tier[e] || 0) : 2;
      g.globalAlpha = offline ? 0.05 : a;
      g.fillStyle = rgba(TIERS[tier] || TIERS[2], 1);
      hexPath(g, x, y, R * 0.92);
      g.fill();
      if (offline) continue;
      // generating: heat + white sparks (decode-only white)
      let h = heat[e], s = spark[e] * (dt ? fade : 1);
      if (dt && sn === 'generating' && rate) {
        const t = Math.min(1, Math.max(0, (rate[e] - base) / scale));
        h += (t - h) * (t > h ? up : down * decay[e]);
        if (kSpark && !st.reduce && rate[e] > 0 && Math.random() < rate[e] * kSpark * dt) s = 1;
      } else h += (0 - h) * (dt ? 1 - Math.exp(-dt / 0.6) : 0);
      heat[e] = h; spark[e] = s;
      const v = Math.max(h, s * 0.9);
      if (v > 0.03) {
        g.globalAlpha = Math.min(1, v * 1.15);
        g.fillStyle = heatAt(0.3 + 0.56 * Math.min(1, h + s * 0.45));
        hexPath(g, x, y, R * 0.92);
        g.fill();
        if (s > 0.3) {
          g.globalAlpha = (s - 0.3) * 0.8;
          g.fillStyle = heatAt(0.92);
          hexPath(g, x, y, R * 0.5);
          g.fill();
        }
      }
      // thinking: prefill bands (mid-blue, cap 0.9, never white)
      let w = wt[e];
      if (dt && sn === 'thinking') {
        const tgt = wv[e];
        w += (tgt - w) * Math.min(1, dt * 12);
      } else w -= w * (dt ? 1 - Math.exp(-dt / 0.5) : 0);
      wt[e] = w;
      if (w > 0.03) {
        const vv = w * (0.6 + 0.4 * Math.random());
        g.globalAlpha = Math.min(1, vv * 1.6);
        g.fillStyle = heatAt(Math.min(0.9, 0.28 + 0.5 * Math.min(1, vv) + Math.max(0, vv - 1) * 0.6));
        hexPath(g, x, y, R * 0.92);
        g.fill();
      }
      // idle ripple overlay
      if (sn === 'idle' && rips.length) {
        let eR = 0;
        for (const r of rips) {
          const rad = (r.t / r.dur) * Rr;
          const dx = lat.x[i] - r.x, dy = lat.y[i] - r.y;
          const xx = 1 - Math.abs(Math.hypot(dx, dy) - rad) / 4;
          if (xx > 0) eR = Math.max(eR, xx * xx * (1 - 0.4 * (r.t / r.dur)));
        }
        if (eR > 0.02) {
          g.globalAlpha = eR * 0.5;
          g.fillStyle = heatAt(0.55);
          hexPath(g, x, y, R * 0.92);
          g.fill();
        }
      }
      // micro hexagons bloom on recently-routed cells
      const rec = st._recent ? (st._recent[e] || 0) : 0;
      const actN = clamp(rec / (st._med || 1), 0, 1);
      const kTarget = rec > 0 ? 1 + Math.min(5, Math.floor(actN * 4 + Math.max(h, wv[e]) * 2)) : 0;
      bloom[e] += (kTarget - bloom[e]) * (st.reduce ? 1 : Math.min(1, dt / 0.18 || 0));
      const kk = Math.round(bloom[e]);
      if (kk > 0 && microBudget > 0) {
        microBudget -= kk;
        const mR = R * 0.26 * Math.min(1, bloom[e]);
        g.globalAlpha = 0.85;
        g.fillStyle = heatAt(Math.min(0.9, 0.45 + 0.4 * Math.max(actN, h)));
        hexPath(g, x, y, mR);
        g.fill();
        for (let j = 1; j < kk; j++) {
          const ang = TAU * (j - 1) / Math.max(1, kk - 1) + e * 0.7;
          hexPath(g, x + Math.cos(ang) * R * 0.45, y + Math.sin(ang) * R * 0.45, mR * 0.8);
          g.fill();
        }
      }
    }
    g.restore();
    g.globalAlpha = 1;
  }

  /* ---- context bar frame ---- */
  function drawCtx(g, W, H, dt, ts) {
    g.clearRect(0, 0, W, H);
    if (!ctxG) return;
    const { cols, rows, N, xs, ys, R } = ctxG;
    lc0 = ctxLast ? Math.max(1, Math.ceil(ctxLast.act / rows)) : 1;
    const off = !st.online || !st.model;
    // sweep advance
    let sweepDone = false;
    if (ctxSweep) {
      const S = ctxSweep;
      const dCols = S.target - S.prev;
      const frac = dCols === 0 ? 1 : Math.min(1, (ts - S.start) / 1000 * cols / Math.abs(dCols));
      const f = S.prev + dCols * frac;
      const done = frac >= 1;
      const grow = dCols > 0;
      const target = Math.max(1, S.target);
      for (let i = 0; i < N; i++) {
        const col = i % cols, row = Math.floor(i / cols), rank = col * rows + row;
        const onTarget = rank < S.act;
        const edge = f + S.wob[col] * (grow ? 1 : -1);
        let vis = done ? onTarget : (grow ? (onTarget && col <= edge) : col < edge);
        if (!done && Math.abs(col - edge) < 0.9) vis = Math.random() < 0.5 ? !vis : vis;
        if (!vis) continue;
        g.globalAlpha = ctxBase(col, target);
        g.fillStyle = rgba(CTXC, 1);
        hexPath(g, xs[i], ys[i], R * 0.92);
        g.fill();
      }
      if (done) {
        ctxSweep = null;
        sweepDone = true;
        if (S.act === 0) ctxRip = { list: [], target: 0 };
        else {
          const rank = S.act - 1, col = Math.floor(rank / rows), row = rank % rows;
          if (!st.reduce) ctxFlash = { i: row * cols + col, until: ts + 350 };
          ctxMakeBreathe(S.act);
        }
      }
    } else if (ctxLast && ctxLast.act > 0) {
      ctxStepPairs(dt);
      const target = lc0;
      for (let i = 0; i < N; i++) {
        const col = i % cols, rank = col * rows + Math.floor(i / cols);
        if (rank >= ctxLast.act) continue;
        let a = ctxBase(col, target);
        for (const p of ctxPairs) {
          if (i === p.f) a *= (1 - p.p);
          else if (i === p.d) a = ctxBase(p.d % cols, target) * p.p;
        }
        if (a <= 0.004) continue;
        g.globalAlpha = a;
        g.fillStyle = rgba(CTXC, 1);
        hexPath(g, xs[i], ys[i], R * 0.92);
        g.fill();
      }
      if (ctxFlash && ts < ctxFlash.until) {
        g.globalAlpha = 1;
        g.fillStyle = rgba(CTXC, 1);
        hexPath(g, xs[ctxFlash.i], ys[ctxFlash.i], R * 0.92);
        g.fill();
      } else ctxFlash = null;
    } else if (!off) {
      // idle ripple at 0%
      if (!st.reduce) {
        if (!ctxRip) ctxRip = { list: [], target: 0 };
        if (!ctxRip.target) ctxRip.target = 5 + ((Math.random() * 6) | 0);
        ctxRip.list = ctxRip.list.filter(r => (r.t += dt) < r.dur);
        if (!ctxRip.list.length) ctxRip.target = 5 + ((Math.random() * 6) | 0);
        if (ctxRip.list.length < ctxRip.target) {
          const i = (Math.random() * N) | 0;
          ctxRip.list.push({ x: xs[i], y: ys[i], t: 0, dur: 1 + 2 * Math.random() });
        }
        const Rr2 = Math.hypot(W, H) / 2;
        for (let i = 0; i < N; i++) {
          let e = 0;
          for (const r of ctxRip.list) {
            const rad = (r.t / r.dur) * Rr2;
            const dx = xs[i] - r.x, dy = ys[i] - r.y;
            const xx = 1 - Math.abs(Math.hypot(dx, dy) - rad) / 16;
            if (xx > 0) e = Math.max(e, xx * xx * (1 - 0.4 * (r.t / r.dur)));
          }
          g.globalAlpha = 0.05 + (e > 0.02 ? e * 0.5 : 0);
          g.fillStyle = rgba(CTXC, 1);
          hexPath(g, xs[i], ys[i], R * 0.92);
          g.fill();
        }
      } else {
        for (let i = 0; i < N; i++) {
          g.globalAlpha = 0.05;
          g.fillStyle = rgba(CTXC, 1);
          hexPath(g, xs[i], ys[i], R * 0.92);
          g.fill();
        }
      }
    }
    // falling hexes ride the grid rows right-to-left and merge into the leading edge
    if (!st.reduce && !off && ctxLast && ctxLast.act > 0) {
      const frontCol = ctxSweep ? ctxFront(ts) : lc0;
      const lastLit = Math.max(0, Math.min(cols - 1, Math.floor(frontCol) - 1));
      const rowYs = [];
      for (let k = 0; k < rows; k++) rowYs.push(ys[k * cols]);
      const fallOpts = {
        x: 0, y: 0, w: W, h: H, r: R * 0.9,
        speed: W * 0.14, color: CTXC,
        rows: rows, rowY: function (k) { return rowYs[k]; },
        frontX: function (row) {
          return xs[Math.max(0, Math.min(rows - 1, row)) * cols + lastLit];
        },
      };
      ctxFall.step(dt, fallOpts);
      ctxFall.draw(g, fallOpts);
    }
    // faint unlit field under everything already drawn? (sidebar keeps unlit hexes unlit)
    g.globalAlpha = 1;
  }

  /* ---- gauges frame ---- */
  function drawGauges(g, W, H, dt) {
    g.clearRect(0, 0, W, H);
    const cols = 2, rows = Math.ceil(GA.length / cols);
    const cw = W / cols, ch = H / rows;
    for (let i = 0; i < GA.length; i++) {
      const def = GA[i], v = gv[def.k];
      const cx = (i % cols) * cw + cw / 2, cy = Math.floor(i / cols) * ch + ch / 2;
      const tgt = gaugeTarget(def.k);
      v.cur += (tgt - v.cur) * (st.reduce ? 1 : Math.min(1, dt / 0.25));
      v.max = gaugeMax(def.k, dt);
      const frac = clamp(v.cur / v.max, 0, 1);
      const live = (def.k === 'decode' && st.decode_live) || (def.k === 'prefill' && st.prefill_live);
      // label
      g.globalAlpha = 1;
      g.fillStyle = rgba(MUT, 1);
      g.font = '9px "Chakra Petch", sans-serif';
      g.textAlign = 'center';
      g.fillText(def.label, cx, cy - ch / 2 + 12);
      const col = live ? rgba(SKYC, 1) : rgba(TXT, 1);
      g.fillStyle = col;
      if (live) { g.shadowColor = rgba(SKYC, 0.8); g.shadowBlur = 8; }
      if (def.style === 'dial') {
        const R = Math.min(cw, ch) * 0.30;
        const a0 = Math.PI * 0.75, a1 = Math.PI * 2.25;
        g.strokeStyle = rgba(BRD, 1);
        g.lineWidth = 1;
        g.beginPath(); g.arc(cx, cy + 4, R, a0, a1); g.stroke();
        for (let t = 0; t <= 10; t++) {
          const a = a0 + (a1 - a0) * t / 10;
          g.beginPath();
          g.moveTo(cx + Math.cos(a) * (R - 3), cy + 4 + Math.sin(a) * (R - 3));
          g.lineTo(cx + Math.cos(a) * R, cy + 4 + Math.sin(a) * R);
          g.stroke();
        }
        const na = a0 + (a1 - a0) * frac;
        g.strokeStyle = col;
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(cx, cy + 4);
        g.lineTo(cx + Math.cos(na) * (R - 5), cy + 4 + Math.sin(na) * (R - 5));
        g.stroke();
        g.beginPath(); g.arc(cx, cy + 4, 2.5, 0, TAU); g.fillStyle = col; g.fill();
      } else if (def.style === 'arc') {
        const R = Math.min(cw, ch) * 0.30;
        const a0 = Math.PI * 0.75, a1 = Math.PI * 2.25;
        g.strokeStyle = rgba(BRD, 1);
        g.lineWidth = 4;
        g.beginPath(); g.arc(cx, cy + 4, R, a0, a1); g.stroke();
        if (frac > 0.005) {
          g.strokeStyle = live ? rgba(SKYC, 1) : rgba(CTXC, 1);
          g.beginPath(); g.arc(cx, cy + 4, R, a0, a0 + (a1 - a0) * frac); g.stroke();
        }
      } else if (def.style === 'bar') {
        const bw = cw * 0.72, bh = 7;
        const bx = cx - bw / 2, by = cy + 2;
        g.fillStyle = rgba(BRD, 1);
        g.fillRect(bx, by, bw, bh);
        g.fillStyle = live ? rgba(SKYC, 1) : rgba(CTXC, 1);
        g.fillRect(bx, by, bw * frac, bh);
      } else { // seg
        const segs = 10, sw = cw * 0.72 / segs, sh = 8;
        const bx = cx - (sw * segs) / 2, by = cy;
        const lit = Math.round(frac * segs);
        for (let s2 = 0; s2 < segs; s2++) {
          g.fillStyle = s2 < lit ? (live ? rgba(SKYC, 1) : rgba(CTXC, 1)) : rgba(BRD, 1);
          g.fillRect(bx + s2 * sw + 1, by, sw - 2, sh);
        }
      }
      g.shadowBlur = 0;
      // value + sub
      g.fillStyle = col;
      g.font = '12px "JetBrains Mono", monospace';
      g.fillText(gaugeText(def.k), cx, cy + ch / 2 - 16);
      if (def.k === 'cpu' && st.cores && st.threads) {
        g.fillStyle = rgba(MUT, 1);
        g.font = '8px "JetBrains Mono", monospace';
        g.fillText(st.cores + 'c · ' + st.threads + 't', cx, cy + ch / 2 - 6);
      }
    }
    g.globalAlpha = 1;
  }

  /* ---- loop ---- */
  function frame(dt) {
    lastDraw = performance.now();
    const a = sizeCanvas(cvHex);
    if (a) drawHex(a.g, a.w, a.h, dt);
    const b = sizeCanvas(cvCtx);
    if (b) drawCtx(b.g, b.w, b.h, dt, performance.now());
    const c = sizeCanvas(cvG);
    if (c) drawGauges(c.g, c.w, c.h, dt);
  }
  function loop(now) {
    raf = 0;
    if (!entered) return;
    if (document.hidden) { last = now; raf = requestAnimationFrame(loop); return; }
    if (now - last < 22) { raf = requestAnimationFrame(loop); return; }
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    try { frame(dt); } catch (e) { /* a bad frame must not kill the loop */ }
    raf = requestAnimationFrame(loop);
  }
  function kick() {
    if (document.hidden || raf) return;
    last = performance.now();
    raf = requestAnimationFrame(loop);
  }

  /* ---- public ---- */
  function enter() {
    if (entered) return;
    box = document.getElementById('hex-mode-field');
    if (!box) return;
    box.innerHTML = '<div class="hd-wrap"><div class="hd-main">'
      + '<div class="hd-hexbox"><canvas id="hd-hex" aria-hidden="true"></canvas><div class="hd-badge" id="hd-badge">OFFLINE</div></div>'
      + '<div class="hd-gauges"><canvas id="hd-gauges" aria-hidden="true"></canvas></div>'
      + '</div><div class="hd-ctxbox"><canvas id="hd-ctx" aria-hidden="true"></canvas></div></div>';
    cvHex = document.getElementById('hd-hex');
    cvG = document.getElementById('hd-gauges');
    cvCtx = document.getElementById('hd-ctx');
    badge = document.getElementById('hd-badge');
    loadTheme();
    buildLattice();
    const c = sizeCanvas(cvCtx);
    if (c) buildCtx(c.w, c.h);
    entered = true;
    kick();
  }
  function exit() {
    entered = false;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    if (box) box.innerHTML = '';
    box = null; cvHex = cvG = cvCtx = badge = null;
  }
  function reflow() {
    if (!entered) return;
    const c = sizeCanvas(cvCtx);
    if (c) buildCtx(c.w, c.h);
    if (st.ctx_pct != null) ctxSetPct(st.ctx_pct);
    kick();
  }
  function refreshTheme() {
    loadTheme();
    if (entered) kick();
  }
  function feed(disp, gpuRows, online, reduce, tempUnit) {
    try {
      st.online = !!online;
      st.model = disp.model || '';
      st.decode_live = !!disp.decode_live;
      st.prefill_live = !!disp.prefill_live;
      st.decode_tok_s = disp.decode_tok_s || 0;
      st.prefill_tok_s = disp.prefill_tok_s || 0;
      st.queue = disp.queue || 0;
      st.hit_rate = disp.hit_rate != null ? disp.hit_rate : null;
      st.cpu_pct = disp.cpu_pct != null ? disp.cpu_pct : null;
      st.cores = disp.cores || null;
      st.threads = disp.threads || null;
      st.ram_gib = disp.ram_gib != null ? disp.ram_gib : null;
      st.ram_total_gib = disp.ram_total_gib != null ? disp.ram_total_gib : null;
      st.pcie_mb_s = disp.pcie_mb_s != null ? disp.pcie_mb_s : null;
      st.experts_map = disp.experts_map || null;
      st.reduce = !!reduce;
      st.temp_unit = tempUnit || 'celsius';
      st.preRef = (disp.engine_type === 'llamacpp') ? 1000 : 6000;
      const rows = (gpuRows || []).filter(r => r && !r.error);
      st.gpu = rows.slice(0, 2).map(r => ({
        util: r.util_pct != null ? r.util_pct : null,
        temp: r.temp_c != null ? r.temp_c : null,
        power: r.power_w != null ? r.power_w : null,
        mem_gib: r.mem_used_mib != null ? r.mem_used_mib / 1024 : null,
        mem_total_gib: r.mem_total_mib != null ? r.mem_total_mib / 1024 : null,
      }));
      if (!st.gpu.length && disp.gpu && disp.gpu.util != null) {
        st.gpu = [{ util: disp.gpu.util, temp: disp.gpu.temp, power: disp.gpu.power, mem_gib: disp.gpu.mem_gib, mem_total_gib: disp.gpu.mem_total_gib }];
      }
      const cu = disp.context_used, cc = disp.context_cap;
      const pct = (cu != null && cc) ? Math.min(100, cu / cc * 100) : 0;
      syncActivity();
      if (entered) {
        ctxSetPct(pct);
        if (badge) badge.classList.toggle('show', !st.online || !st.model);
        if (document.hidden || performance.now() - lastDraw > 120) frame(0.25);
        kick();
      } else {
        st.ctx_pct = pct;
      }
    } catch (e) { /* feed must never throw into pollLoop */ }
  }

  return { enter, exit, reflow, refreshTheme, feed };
})();
/* ---- fullscreen screensaver: hex field, bars, and satellite grids, no text ---- */
const HexSaver = (() => {
  const TAU = Math.PI * 2;
  const IDLE_KINDS = ["raindrop", "raining", "flame", "matrix", "snake"];
  const RAIN_DEFAULT = { max: 16, sMin: 0.16, sVar: 0.4, trMin: 4, trVar: 4, trailPow: 2 };
  const RAIN_MATRIX = { max: 36, sMin: 0.05, sVar: 0.12, trMin: 14, trVar: 8, trailPow: 1 };
  let on = false, raf = 0, last = 0, t = 0, guard = 0;
  let host = null, cv = null;
  let geomKey = "";
  let live = emptyLive();
  let ease = emptyEase();
  let peaks = { pcie: 200, power: 80, decode: 50, prefill: 500, disk: 80 };
  let mainL = null, ctxL = null, gpuLs = [], sat = {};
  let mainHeat = null, mainSpark = null, mainDecay = null, mainRate = null;
  let mainBase = 0, mainScale = 1, mainSpr = 0;
  let bands = [], bandNext = 0;
  let idleMain = freshIdle(), idleCtx = freshIdle();
  let wasIdle = true, idleRollMain = null, idleRollCtx = null;
  let ctxSweep = null, ctxShown = 0, ctxTarget = 0, ctxEdge = [];
  let ctxFall = HexFall.create();
  let decodeSynthAt = 0;

  let HEAT = [
    [0, [10, 24, 48]], [0.32, [24, 88, 168]], [0.58, [56, 150, 220]],
    [0.78, [130, 200, 255]], [1, [248, 252, 255]],
  ];
  let BG = [5, 8, 14];
  let vigA = 0.28;

  function emptyLive() {
    return {
      online: false, reduce: false, decodeLive: false, prefillLive: false,
      decodeTok: 0, prefillTok: 0, ctxPct: 0, queue: 0, hit: 0,
      pcie: 0, cpu: 0, ram: 0, experts: null, gpus: [], drives: [],
      idleMain: "raindrop", idleCtx: "raindrop",
    };
  }
  function emptyEase() {
    return {
      decode: 0, prefill: 0, ctx: 0, queue: 0, hit: 0, pcie: 0, cpu: 0, ram: 0,
      temp: 40, gpus: [], drives: [],
    };
  }
  function freshIdle() {
    return {
      rips: [], ripTarget: 0, drops: [], rainT: 0, rainE: null,
      flP: null, flS: null, flY0: null, flInv: 1, flameT: 0,
      snk: null,
    };
  }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function lerp(a, b, k) { return a + (b - a) * k; }
  function easeK(dt, tau) { return 1 - Math.exp(-dt / Math.max(0.04, tau)); }
  function hash01(n) { const s = Math.sin(n) * 43758.5453; return s - Math.floor(s); }
  function mixc(c1, c2, f) { return c1.map((c, k) => c + (c2[k] - c) * f); }
  function heatArr(tt) {
    tt = clamp(tt, 0, 1);
    const i = HEAT.findIndex(s => s[0] >= tt);
    const b = HEAT[Math.max(1, i)], a = HEAT[Math.max(0, i - 1)];
    const f = b[0] === a[0] ? 0 : (tt - a[0]) / (b[0] - a[0]);
    return a[1].map((c, k) => Math.round(c + (b[1][k] - c) * f));
  }
  const rgba = (c, a) => "rgba(" + (c[0] | 0) + "," + (c[1] | 0) + "," + (c[2] | 0) + "," + a + ")";
  function parseColor(raw) {
    if (!raw) return null;
    const probe = document.createElement("span");
    probe.style.color = raw.trim();
    document.documentElement.appendChild(probe);
    const m = getComputedStyle(probe).color.match(/[\d.]+/g);
    probe.remove();
    return m && m.length >= 3 ? [+m[0], +m[1], +m[2]] : null;
  }
  function loadTheme() {
    const s = getComputedStyle(document.documentElement);
    const bg = parseColor(s.getPropertyValue("--bg-deep"));
    if (bg) BG = bg;
    // the glow ramp follows the theme's --heat-0..4 stops; themes without them
    // keep the built-in blue ramp (same rule as HexDash)
    const stops = [];
    for (let i = 0; i < 5; i++) { const rgb = parseColor(s.getPropertyValue("--heat-" + i)); if (rgb) stops.push([i / 4, rgb]); }
    if (stops.length >= 2) HEAT = stops;
    // light themes get a gentler vignette so the dark edge doesn't muddy the field
    vigA = (BG[0] + BG[1] + BG[2]) > 380 ? 0.1 : 0.28;
  }
  function uiIdle(key, fallback) {
    const v = (typeof serverUi !== "undefined" && serverUi[key]) || fallback;
    return v === "random" || IDLE_KINDS.includes(v) ? v : fallback;
  }
  function warmTint(rgb, tempC) {
    const u = clamp(((tempC || 40) - 42) / 40, 0, 1) * 0.38;
    return mixc(rgb, [255, 148, 64], u);
  }

  function hexPath(g, x, y, R) {
    g.beginPath();
    for (let k = 0; k < 6; k++) {
      const a = Math.PI / 3 * k - Math.PI / 2;
      const px = x + Math.cos(a) * R, py = y + Math.sin(a) * R;
      k ? g.lineTo(px, py) : g.moveTo(px, py);
    }
    g.closePath();
  }
  function fillHex(g, x, y, R, rgb, a) {
    if (a < 0.015) return;
    g.globalAlpha = clamp(a, 0, 1);
    g.fillStyle = rgba(rgb, 1);
    hexPath(g, x, y, R);
    g.fill();
  }

  function buildLattice(rect, R) {
    const sx = Math.sqrt(3) * R;
    const sy = 1.5 * R;
    const cols = Math.max(3, Math.floor((rect.w - sx * 0.5) / sx));
    const rows = Math.max(1, Math.floor((rect.h - R * 0.4) / sy));
    const cells = [];
    const ox = rect.x + (rect.w - (cols * sx + sx * 0.5)) / 2 + sx / 2;
    const oy = rect.y + (rect.h - ((rows - 1) * sy + 2 * R)) / 2 + R;
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        cells.push({
          x: ox + col * sx + (row % 2 ? sx / 2 : 0),
          y: oy + row * sy,
          col, row, i: cells.length,
        });
      }
    }
    return { R, sx, sy, cols, rows, cells, n: cells.length, rect, W: rect.w, H: rect.h };
  }

  function attachShimmer(lat) {
    lat.ph = Float32Array.from({ length: lat.n }, (_, i) => hash01(i * 12.9898 + lat.cells[i].x * 0.013) * TAU);
    lat.spd = Float32Array.from({ length: lat.n }, (_, i) => 0.65 + hash01(i * 78.233 + lat.cells[i].y * 0.01) * 2.6);
    lat.tw = Float32Array.from({ length: lat.n }, (_, i) => hash01(i * 43.758 + i * 0.17));
  }
  /* per-cell breath and twinkle so quiet bars still feel alive */
  function shimmerAmp(cell, lat, RF, base, gain) {
    const i = cell.i;
    const breath = 0.5 + 0.5 * Math.sin(t * lat.spd[i] * RF + lat.ph[i]);
    const drift = 0.5 + 0.5 * Math.sin(t * 0.38 * RF + cell.col * 0.51 + cell.row * 0.73);
    const tw = Math.pow(Math.max(0, Math.sin(t * (1.6 + lat.tw[i] * 4.2) * RF + lat.ph[i] * 1.9)), 5);
    const pop = Math.pow(Math.max(0, Math.sin(t * (0.55 + lat.tw[i] * 1.3) * RF + lat.ph[i] * 0.6 + cell.row * 0.9)), 10);
    return base + gain * (0.34 * breath + 0.22 * drift + 0.28 * tw + 0.16 * pop);
  }

  function sizeCanvas() {
    const dpr = Math.min(2, devicePixelRatio || 1);
    const w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h) return null;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
    }
    const g = cv.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { g, w, h };
  }

  function layout(w, h) {
    const pad = Math.max(14, Math.min(w, h) * 0.018);
    const gpuN = Math.max(1, live.gpus.length || 1);
    const diskN = live.drives.length;
    const gpuH = clamp(h * 0.09, 52, 92);
    const ctxH = clamp(h * 0.13, 70, 128);
    const satH = clamp(h * 0.12, 64, 118);
    const diskH = diskN ? clamp(h * 0.055, 28, 48) : 0;
    const gap = Math.max(8, pad * 0.55);
    const top = pad;
    const gpuRect = { x: pad, y: top, w: w - pad * 2, h: gpuH };
    const ctxY = h - pad - ctxH;
    const diskY = ctxY - (diskN ? gap + diskH : 0);
    const satY = diskY - gap - satH;
    const mainY = top + gpuH + gap;
    const mainH = Math.max(80, satY - gap - mainY);
    const gpuW = (gpuRect.w - gap * (gpuN - 1)) / gpuN;
    const gpuRects = [];
    for (let i = 0; i < gpuN; i++) {
      gpuRects.push({ x: gpuRect.x + i * (gpuW + gap), y: gpuRect.y, w: gpuW, h: gpuH });
    }
    const satW = w - pad * 2;
    const hitW = satW * 0.22;
    const cpuW = satW * 0.16;
    const ramW = satW * 0.16;
    const pcieW = satW - hitW - cpuW - ramW - gap * 3;
    const satRects = {
      hit: { x: pad, y: satY, w: hitW, h: satH },
      cpu: { x: pad + hitW + gap, y: satY, w: cpuW, h: satH },
      ram: { x: pad + hitW + cpuW + gap * 2, y: satY, w: ramW, h: satH },
      pcie: { x: pad + hitW + cpuW + ramW + gap * 3, y: satY, w: pcieW, h: satH },
    };
    const diskRects = [];
    if (diskN) {
      const dw = (w - pad * 2 - gap * (diskN - 1)) / diskN;
      for (let i = 0; i < diskN; i++) {
        diskRects.push({ x: pad + i * (dw + gap), y: diskY, w: dw, h: diskH });
      }
    }
    return {
      gpuRects, satRects, diskRects,
      main: { x: pad, y: mainY, w: w - pad * 2, h: mainH },
      ctx: { x: pad, y: ctxY, w: w - pad * 2, h: ctxH },
    };
  }

  function rebuild(w, h) {
    if (layoutMode === "cloud") { buildCloud(w, h); return; }
    const L = layout(w, h);
    const mainR = clamp(Math.min(L.main.w, L.main.h) / 28, 9, 18);
    mainL = buildLattice(L.main, mainR);
    ctxL = buildLattice(L.ctx, clamp(L.ctx.h / 7.2, 6, 11));
    gpuLs = L.gpuRects.map(r => buildLattice(r, clamp(r.h / 4.4, 6, 11)));
    sat = {
      hit: buildLattice(L.satRects.hit, clamp(L.satRects.hit.h / 6.5, 6, 11)),
      cpu: buildLattice(L.satRects.cpu, clamp(L.satRects.cpu.h / 6.2, 6, 11)),
      ram: buildLattice(L.satRects.ram, clamp(L.satRects.ram.h / 6.2, 6, 11)),
      pcie: buildLattice(L.satRects.pcie, clamp(L.satRects.pcie.h / 5.4, 6, 11)),
      disks: L.diskRects.map(r => buildLattice(r, clamp(r.h / 2.6, 5, 9))),
    };
    const n = mainL.n;
    mainHeat = new Float32Array(n);
    mainSpark = new Float32Array(n);
    mainDecay = Float32Array.from({ length: n }, () => 0.45 + Math.random() * 1.35);
    mainRate = null;
    bands = [];
    idleMain = freshIdle();
    idleCtx = freshIdle();
    ctxEdge = [];
    ctxFall.reset();
    attachShimmer(mainL);
    attachShimmer(ctxL);
    gpuLs.forEach(attachShimmer);
    attachShimmer(sat.hit);
    attachShimmer(sat.cpu);
    attachShimmer(sat.ram);
    attachShimmer(sat.pcie);
    sat.disks.forEach(attachShimmer);
  }

  function snakeNeighbors(r, c, cols, rows) {
    const p = ((r % 2) + 2) % 2;
    const ds = p === 0
      ? [[0, 1], [0, -1], [-1, 0], [-1, -1], [1, 0], [1, -1]]
      : [[0, 1], [0, -1], [-1, 1], [-1, 0], [1, 1], [1, 0]];
    return ds.map(d => ({
      r: (((r + d[0]) % rows) + rows) % rows,
      c: (((c + d[1]) % cols) + cols) % cols,
    }));
  }
  function snakeSpawn(S, rows, cols) {
    if (S.snakes.length >= 5) return;
    const edge = (Math.random() * 4) | 0;
    const len = 3 + ((Math.random() * 2) | 0);
    const cells = [];
    if (edge === 0) { const c = (Math.random() * cols) | 0, r = -len - 1; for (let i = 0; i < len; i++) cells.push({ r: r - i, c }); }
    else if (edge === 1) { const c = (Math.random() * cols) | 0, r = rows + len; for (let i = 0; i < len; i++) cells.push({ r: r + i, c }); }
    else if (edge === 2) { const r = (Math.random() * rows) | 0, c = -len - 1; for (let i = 0; i < len; i++) cells.push({ r, c: c - i }); }
    else { const r = (Math.random() * rows) | 0, c = cols + len; for (let i = 0; i < len; i++) cells.push({ r, c: c + i }); }
    S.snakes.push({ cells, edge, entering: true, br: 0.6 + 0.4 * (S.snakes.length / 4), maxLen: Math.min(26, 8 + ((rows * cols) / 80) | 0) });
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
  function snakeStep(S, lat) {
    const rows = lat.rows, cols = lat.cols;
    const occ = new Set(), booked = new Set();
    for (const sn of S.snakes) {
      for (const cell of sn.cells) {
        if (cell.r < 0 || cell.r >= rows || cell.c < 0 || cell.c >= cols) continue;
        occ.add(cell.r + "," + cell.c);
      }
    }
    const foodSet = new Set(S.food);
    for (const sn of S.snakes) {
      const head = sn.cells[0];
      let nh;
      if (sn.entering) {
        nh = sn.edge === 0 ? { r: head.r + 1, c: head.c }
          : sn.edge === 1 ? { r: head.r - 1, c: head.c }
          : sn.edge === 2 ? { r: head.r, c: head.c + 1 }
          : { r: head.r, c: head.c - 1 };
        const onG = nh.r >= 0 && nh.r < rows && nh.c >= 0 && nh.c < cols;
        if (onG && occ.has(nh.r + "," + nh.c)) continue;
        if (onG) sn.entering = false;
      } else {
        const cands = snakeNeighbors(head.r, head.c, cols, rows);
        const free = cands.filter(cc => !occ.has(cc.r + "," + cc.c));
        let pick;
        if (!free.length) {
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
              else continue;
            } else continue;
          }
        } else sn.stall = 0;
        if (free.length && S.food.length) {
          let best = [], bestD = 1e9;
          for (const cc of free) {
            const fi = cc.r * cols + cc.c;
            const cell = lat.cells[fi];
            let fd = 1e9;
            for (const f of S.food) {
              const fc = lat.cells[f];
              if (fc && cell) fd = Math.min(fd, Math.hypot(cell.x - fc.x, cell.y - fc.y));
            }
            if (fd < bestD - 0.5) { bestD = fd; best = [cc]; }
            else if (fd <= bestD + 0.5) best.push(cc);
          }
          pick = best[(Math.random() * best.length) | 0];
        } else if (free.length) pick = free[(Math.random() * free.length) | 0];
        if (!pick) continue;
        nh = { r: pick.r, c: pick.c };
      }
      const onGrid = nh.r >= 0 && nh.r < rows && nh.c >= 0 && nh.c < cols;
      const fIdx = onGrid ? nh.r * cols + nh.c : -1;
      const eating = onGrid && !sn.entering && foodSet.has(fIdx);
      const tailCell = sn.cells[sn.cells.length - 1];
      const tailKey = tailCell.r + "," + tailCell.c;
      const tailUnique = sn.cells.every(c => c.r !== tailCell.r || c.c !== tailCell.c);
      if (!eating && onGrid && !booked.has(tailKey) && tailUnique) occ.delete(tailKey);
      if (onGrid) { occ.add(nh.r + "," + nh.c); booked.add(nh.r + "," + nh.c); }
      sn.cells.unshift(nh);
      if (eating) S.food = S.food.filter(f => f !== fIdx);
      if (!(eating && sn.cells.length < (sn.maxLen || 10))) sn.cells.pop();
    }
  }

  function idleMode(which) {
    const key = which === "ctx" ? live.idleCtx : live.idleMain;
    const roll = which === "ctx" ? idleRollCtx : idleRollMain;
    if (key === "random") return roll || IDLE_KINDS[0];
    return key || "raindrop";
  }
  function rollIdle() {
    if (live.idleMain === "random") idleRollMain = IDLE_KINDS[(Math.random() * IDLE_KINDS.length) | 0];
    if (live.idleCtx === "random") idleRollCtx = IDLE_KINDS[(Math.random() * IDLE_KINDS.length) | 0];
  }

  function drawBed(g, lat, tempC, RF) {
    const rgb = warmTint(heatArr(0.22), tempC);
    RF = RF || 1;
    for (const c of lat.cells) {
      const a = shimmerAmp(c, lat, RF * 0.85, 0.34, 0.14);
      fillHex(g, c.x, c.y, lat.R * 0.92, rgb, a);
    }
  }

  function idleRaindrop(g, lat, idle, dt, tempC) {
    const n = lat.n;
    const want = Math.max(6, Math.round(lat.n / 90));
    if (!idle.ripTarget) idle.ripTarget = want + ((Math.random() * 4) | 0);
    idle.rips = idle.rips.filter(r => (r.t += dt) < r.dur);
    if (!idle.rips.length) idle.ripTarget = want + ((Math.random() * 4) | 0);
    if (idle.rips.length < idle.ripTarget) {
      const cell = lat.cells[(Math.random() * n) | 0];
      idle.rips.push({ x: cell.x, y: cell.y, t: 0, dur: 1.2 + 2.2 * Math.random() });
    }
    const Rr = Math.hypot(lat.W, lat.H) / 2.4;
    const rgb = warmTint(heatArr(0.55), tempC);
    for (const cell of lat.cells) {
      let e = 0;
      for (const r of idle.rips) {
        const rad = (r.t / r.dur) * Rr;
        const d = Math.hypot(cell.x - r.x, cell.y - r.y);
        const x = 1 - Math.abs(d - rad) / (lat.R * 3.2);
        if (x > 0) e = Math.max(e, x * x * (1 - 0.4 * (r.t / r.dur)));
      }
      if (e > 0.02) fillHex(g, cell.x, cell.y, lat.R * 0.92, rgb, Math.min(0.95, e * 0.9));
    }
  }
  function idleRaining(g, lat, idle, dt, cfg, tempC) {
    cfg = cfg || RAIN_DEFAULT;
    idle.rainT -= dt;
    if (idle.rainT <= 0 && idle.drops.length < cfg.max) {
      idle.rainT = cfg.sMin + Math.random() * cfg.sVar;
      idle.drops.push({
        x: lat.rect.x + lat.W * Math.random(),
        y: lat.rect.y - lat.R * 2,
        sp: lat.H * (0.45 + 0.35 * Math.random()),
        tr: lat.R * (cfg.trMin + cfg.trVar * Math.random()),
      });
    }
    idle.drops = idle.drops.filter(d => (d.y += d.sp * dt) < lat.rect.y + lat.H + d.tr);
    if (!idle.rainE || idle.rainE.length !== lat.n) idle.rainE = new Float32Array(lat.n);
    const e = idle.rainE;
    e.fill(0);
    for (const d of idle.drops) {
      const hr = lat.R * 1.4, sp = lat.R * 1.8;
      for (let i = 0; i < lat.n; i++) {
        const cell = lat.cells[i];
        const dx = Math.abs(cell.x - d.x);
        if (dx > sp) continue;
        const dy = cell.y - d.y, hx = 1 - dx / sp;
        if (dy >= 0 && dy < hr) e[i] = Math.max(e[i], (1 - dy / hr) * hx * 0.55);
        else if (dy < 0 && dy > -d.tr) {
          const f = 1 + dy / d.tr;
          e[i] = Math.max(e[i], Math.pow(f, cfg.trailPow) * hx * 0.3);
        }
      }
    }
    for (let i = 0; i < lat.n; i++) {
      if (e[i] < 0.02) continue;
      const cell = lat.cells[i];
      fillHex(g, cell.x, cell.y, lat.R * 0.92, warmTint(heatArr(0.3 + 0.5 * Math.min(1, e[i] * 1.6)), tempC), Math.min(1, e[i] * 1.7));
    }
  }
  function idleFlame(g, lat, idle, dt, tempC) {
    idle.flameT += dt;
    const n = lat.n, tt = idle.flameT;
    if (!idle.flP || idle.flP.length !== n) {
      idle.flP = Float32Array.from({ length: n }, () => Math.random() * TAU);
      idle.flS = Float32Array.from({ length: n }, () => 2 + Math.random() * 5);
    }
    if (idle.flY0 == null) {
      let y0 = 1e9, y1 = -1e9;
      for (const c of lat.cells) { if (c.y < y0) y0 = c.y; if (c.y > y1) y1 = c.y; }
      idle.flY0 = y0;
      idle.flInv = 1 / Math.max(1, y1 - y0);
    }
    const gust = 0.75 + 0.25 * Math.sin(tt * 0.9);
    for (let i = 0; i < n; i++) {
      const cell = lat.cells[i];
      const r0 = (cell.y - idle.flY0) * idle.flInv;
      const f = 0.55 + 0.45 * Math.sin(tt * idle.flS[i] + idle.flP[i]) * Math.sin(tt * idle.flS[i] * 0.63 + idle.flP[i] * 1.7);
      let e = (0.16 + 0.84 * r0 * r0) * f * gust;
      e *= 0.7 + 0.3 * Math.sin(cell.y * 0.055 - tt * 2.6 + idle.flP[i] * 2);
      if (e < 0.03) continue;
      e = Math.min(1, e);
      fillHex(g, cell.x, cell.y, lat.R * 0.92, warmTint(heatArr(0.2 + 0.68 * e), tempC), Math.min(1, e * 1.35));
    }
  }
  function idleSnake(g, lat, idle, dt, tempC) {
    let S = idle.snk;
    if (!S || S.cols !== lat.cols || S.rows !== lat.rows) {
      idle.snk = S = { snakes: [], food: [], t: 0, stepT: 0, stepInt: 0.22, cols: lat.cols, rows: lat.rows };
      const nSnakes = Math.max(5, Math.min(12, Math.round(lat.n / 180)));
      for (let i = 0; i < nSnakes; i++) {
        const len = 4 + ((Math.random() * 4) | 0);
        const r = (Math.random() * lat.rows) | 0;
        const c = (Math.random() * lat.cols) | 0;
        const cells = [];
        for (let k = 0; k < len; k++) cells.push({ r, c: (c - k + lat.cols) % lat.cols });
        S.snakes.push({ cells, edge: 0, entering: false, br: 0.6 + 0.4 * (i / Math.max(1, nSnakes - 1)), maxLen: Math.min(26, 8 + ((lat.n) / 80) | 0) });
      }
      snakeFood(S, lat.rows, lat.cols);
      snakeFood(S, lat.rows, lat.cols);
    }
    S.t += dt;
    S.stepT += dt;
    if (S.stepT >= S.stepInt) { S.stepT -= S.stepInt; snakeStep(S, lat); }
    let guardN = 0;
    while (S.food.length < 2 && guardN++ < 8) { if (!snakeFood(S, lat.rows, lat.cols)) break; }
    const pulse = 0.62 + 0.18 * Math.sin(S.t * 5);
    for (const f of S.food) {
      const cell = lat.cells[f];
      if (cell) fillHex(g, cell.x, cell.y, lat.R * 0.92, warmTint(heatArr(pulse), tempC), 0.9);
    }
    for (const sn of S.snakes) {
      for (let i = 0; i < sn.cells.length; i++) {
        const sc = sn.cells[i];
        if (sc.r < 0 || sc.r >= lat.rows || sc.c < 0 || sc.c >= lat.cols) continue;
        const cell = lat.cells[sc.r * lat.cols + sc.c];
        if (!cell) continue;
        fillHex(g, cell.x, cell.y, lat.R * 0.92, warmTint(heatArr((i === 0 ? 0.82 : 0.5) * sn.br), tempC), i === 0 ? 0.95 : 0.72);
      }
    }
  }
  function idleTwinkle(g, lat, RF, tempC, gain) {
    if (!lat || !lat.ph) return;
    gain = gain || 1;
    for (const cell of lat.cells) {
      const tw = Math.pow(Math.max(0, Math.sin(t * (2.4 + lat.tw[cell.i] * 5) * RF + lat.ph[cell.i] * 2.3)), 7);
      const a = shimmerAmp(cell, lat, RF, 0.04, 0.14 * gain) + tw * 0.22 * gain;
      if (a > 0.09) fillHex(g, cell.x, cell.y, lat.R * 0.88, warmTint(heatArr(0.42 + tw * 0.35), tempC), Math.min(0.55, a));
    }
  }
  function drawIdle(g, lat, idle, dt, which, tempC, RF) {
    const mode = idleMode(which);
    if (mode === "snake") idleSnake(g, lat, idle, dt, tempC);
    else if (mode === "raining") idleRaining(g, lat, idle, dt, RAIN_DEFAULT, tempC);
    else if (mode === "flame") idleFlame(g, lat, idle, dt, tempC);
    else if (mode === "matrix") idleRaining(g, lat, idle, dt, RAIN_MATRIX, tempC);
    else idleRaindrop(g, lat, idle, dt, tempC);
    idleTwinkle(g, lat, RF || 1, tempC, which === "main" ? 1.1 : 0.95);
  }

  function setDecodeRates() {
    if (!mainL) return;
    const n = mainL.n;
    const map = live.experts;
    const rates = new Float32Array(n);
    if (map && map.routed && map.routed.length) {
      const src = map.routed;
      for (let i = 0; i < n; i++) rates[i] = Math.max(0, Number(src[i % src.length]) || 0);
    } else {
      const active = Math.max(4, Math.round(n * (0.12 + Math.random() * 0.16)));
      const idx = new Set();
      while (idx.size < active) idx.add((Math.random() * n) | 0);
      for (let i = 0; i < n; i++) rates[i] = idx.has(i) ? (1 + Math.random() * 4) : 0;
    }
    mainRate = rates;
    const all = Array.from(rates).sort((a, b) => a - b);
    const onv = all.filter(v => v > 0);
    mainBase = all.length ? all[(all.length * 0.3) | 0] : 0;
    mainScale = Math.max(1, (all.length ? all[Math.min(all.length - 1, (all.length * 0.97) | 0)] : 0) - mainBase);
    mainSpr = onv.reduce((a, b) => a + b, 0);
  }

  function drawMain(g, dt, RF, tempC) {
    const lat = mainL;
    if (!lat) return;
    drawBed(g, lat, tempC, RF);
    const idleNow = !live.decodeLive && !live.prefillLive;
    if (idleNow && !wasIdle) { wasIdle = true; rollIdle(); idleMain = freshIdle(); }
    if (!idleNow) wasIdle = false;

    const up = 1 - Math.exp(-dt / 0.25);
    const down = 1 - Math.exp(-dt / 1.4);
    const fade = Math.exp(-dt / 0.28);
    const sparkK = mainRate && mainSpr > 0 ? Math.min(1, 70 / mainSpr) : 0;
    const preInten = clamp((live.prefillTok || 0) / 6000, 0.3, 1);

    if (live.prefillLive && !live.decodeLive && dt && !live.reduce) {
      bandNext -= dt;
      if (bandNext <= 0) {
        bandNext = 0.5 + Math.random() * 0.5;
        const dir = Math.random() < 0.5 ? 1 : -1;
        const bh = 0.75 + 0.5 * Math.random();
        const wob = new Float32Array(lat.cols);
        for (let c = 0; c < lat.cols; c++) wob[c] = (Math.random() - 0.5) * lat.R * 3.2 * bh;
        bands.push({
          y: dir > 0 ? lat.rect.y + lat.H * (bands.length ? 1.05 : 0.82) : lat.rect.y + lat.H * (bands.length ? -0.05 : 0.18),
          dir, speed: (lat.H / 2.2) * [0.6, 0.9, 1.2, 1.6][(Math.random() * 4) | 0],
          bh, wob,
        });
      }
    } else if (!live.prefillLive) bands = [];

    const bandH0 = lat.sy * 5;
    for (const band of bands) {
      if (dt) band.y -= dt * band.speed * band.dir * RF;
    }
    bands = bands.filter(b => b.dir > 0 ? b.y > lat.rect.y - bandH0 : b.y < lat.rect.y + lat.H + bandH0);

    for (let i = 0; i < lat.n; i++) {
      const cell = lat.cells[i];
      let h = mainHeat[i];
      let s = mainSpark[i] * (dt ? fade : 1);
      let target = 0;
      if (live.decodeLive && mainRate) {
        const r = mainRate[i] || 0;
        if (r > 0) target = clamp((r - mainBase) / mainScale, 0, 1);
        if (dt && sparkK && r > 0 && Math.random() < r * sparkK * dt * RF && !live.reduce) s = 1;
      }
      if (live.prefillLive && !live.decodeLive) {
        let wv = 0;
        for (const band of bands) {
          const bandH = bandH0 * band.bh;
          const dd = cell.y - (band.y + band.wob[cell.col] );
          const ad = Math.abs(dd);
          if (ad > bandH / 2) continue;
          if (hash01(i * 19.1) > 0.55) continue;
          wv += (1 - ad / (bandH / 2)) * preInten;
        }
        target = Math.max(target, clamp(wv, 0, 1.2));
      }
      if (dt) h += (target - h) * (target > h ? up : down * mainDecay[i]);
      else h = target;
      mainHeat[i] = h;
      mainSpark[i] = s;
      let wvNow = 0;
      if (live.prefillLive && !live.decodeLive) {
        for (const band of bands) {
          const bandH = bandH0 * band.bh;
          const dd = cell.y - (band.y + band.wob[cell.col]);
          const ad = Math.abs(dd);
          if (ad > bandH / 2) continue;
          if (hash01(i * 19.1) > 0.62) continue;
          wvNow += (1 - ad / (bandH / 2)) * preInten;
        }
      }
      let v = Math.max(h, s * 0.9, wvNow);
      if (!idleNow && v < 0.2) v = Math.max(v, shimmerAmp(cell, lat, RF, 0.06, 0.14));
      if (v < 0.04) continue;
      const col = warmTint(heatArr(0.3 + 0.56 * Math.min(1, h + s * 0.45 + wvNow * 0.5)), tempC);
      const life = shimmerAmp(cell, lat, RF, 0.08, 0.12 + 0.18 * Math.min(1, v));
      fillHex(g, cell.x, cell.y, lat.R * 0.94, col, Math.min(1, 0.22 + v * 1.02 + life * 0.35));
      if (s > 0.3 && !live.reduce) fillHex(g, cell.x, cell.y, lat.R * 0.48, warmTint(heatArr(0.92), tempC), (s - 0.3) * 0.9);
    }

    if (idleNow && dt) drawIdle(g, lat, idleMain, dt * RF, "main", tempC, RF);
  }

  function ctxActCount(pct, lat) {
    return Math.round(clamp(pct, 0, 100) / 100 * lat.n);
  }
  function ctxRank(cell, lat) { return cell.col * lat.rows + cell.row; }

  function drawContext(g, dt, RF, tempC) {
    const lat = ctxL;
    if (!lat) return;
    drawBed(g, lat, tempC, RF);
    const targetPct = live.online ? live.ctxPct : 0;
    if (Math.abs(targetPct - ctxTarget) > 0.15) {
      ctxSweep = { from: ctxShown, to: targetPct, t: 0, dur: 0.35 + Math.abs(targetPct - ctxShown) / 100 * 0.9 };
      ctxTarget = targetPct;
    }
    if (ctxSweep) {
      ctxSweep.t += dt * RF;
      const u = clamp(ctxSweep.t / ctxSweep.dur, 0, 1);
      const e = u * u * (3 - 2 * u);
      ctxShown = lerp(ctxSweep.from, ctxSweep.to, e);
      if (u >= 1) { ctxShown = ctxSweep.to; ctxSweep = null; }
    } else {
      ctxShown += (ctxTarget - ctxShown) * easeK(dt, 0.25);
    }
    ease.ctx = ctxShown;
    const act = ctxActCount(ctxShown, lat);
    const colsLit = Math.max(1, Math.ceil(act / lat.rows));

    if (act <= 0) {
      if (dt) drawIdle(g, lat, idleCtx, dt * RF, "ctx", tempC, RF);
      return;
    }

    const q = ease.queue;
    for (const cell of lat.cells) {
      const rank = ctxRank(cell, lat);
      const lit = rank < act;
      if (lit) {
        const base = 0.22 + 0.62 * (colsLit > 1 ? cell.col / (colsLit - 1) : 0);
        const breath = 0.82 + 0.18 * Math.sin(t * (1.4 + lat.spd[cell.i] * 0.35) * RF + lat.ph[cell.i]);
        const sh = shimmerAmp(cell, lat, RF, 0.1, 0.22);
        fillHex(g, cell.x, cell.y, lat.R * 0.92, warmTint(heatArr(0.28 + 0.5 * base), tempC), clamp(0.26 + (base + sh) * breath, 0.26, 0.96));
      } else if (q > 0.15) {
        const sh = 0.1 + 0.14 * q * (0.5 + 0.5 * Math.sin(t * 2.2 * RF + cell.i * 0.37));
        fillHex(g, cell.x, cell.y, lat.R * 0.92, warmTint(heatArr(0.35), tempC), sh + shimmerAmp(cell, lat, RF, 0, 0.12 * q));
      } else {
        fillHex(g, cell.x, cell.y, lat.R * 0.92, warmTint(heatArr(0.3), tempC), shimmerAmp(cell, lat, RF, 0.05, 0.1));
      }
    }

    if (!live.reduce && colsLit >= 1 && colsLit < lat.cols) {
      if (ctxEdge.length !== lat.rows) {
        ctxEdge = Array.from({ length: lat.rows }, () => ({
          wait: Math.random() * 1.2, hold: 0, on: false,
        }));
      }
      for (let row = 0; row < lat.rows; row++) {
        const f = row * lat.cols + (colsLit - 1);
        const d = row * lat.cols + colsLit;
        if (f >= act) continue;
        const e = ctxEdge[row];
        e.wait -= dt;
        if (e.on) {
          e.hold -= dt;
          const a = lat.cells[f], b = lat.cells[d];
          if (a) fillHex(g, a.x, a.y, lat.R * 0.92, warmTint(heatArr(0.2), tempC), 0.12);
          if (b) fillHex(g, b.x, b.y, lat.R * 0.92, warmTint(heatArr(0.7), tempC), 0.7);
          if (e.hold <= 0) { e.on = false; e.wait = 0.35 + Math.random() * 0.75; }
        } else if (e.wait <= 0) {
          e.on = true;
          e.hold = 0.35 + Math.random() * 0.45;
        }
      }
    }

    // falling hexes ride the grid rows right-to-left and merge into the leading edge
    if (act > 0) {
      const edgeCells = [];
      for (const cell of lat.cells) if (cell.col === colsLit - 1) edgeCells.push(cell);
      const rowYs = [];
      for (const cell of lat.cells) if (cell.col === 0) rowYs.push(cell.y);
      const fallOpts = {
        x: lat.rect.x, y: lat.rect.y, w: lat.rect.w, h: lat.rect.h,
        r: lat.R * 0.85, speed: lat.rect.w * 0.15,
        color: warmTint(heatArr(0.8), tempC),
        rows: lat.rows,
        rowY: function (k) { return rowYs[k] != null ? rowYs[k] : lat.rect.y + lat.rect.h / 2; },
        frontX: function (row) {
          const c = edgeCells[Math.max(0, Math.min(edgeCells.length - 1, row))];
          return c ? c.x : lat.rect.x + lat.rect.w;
        },
      };
      ctxFall.step(dt * RF, fallOpts);
      ctxFall.draw(g, fallOpts);
      g.globalAlpha = 1;
    }
  }

  /* ---- cloud layout (owner mockup, 0.1.647) ----
     Full-screen honeycomb with nine glowing section clouds in a 3x3 rhythm:
     center = model state, top band = PCIe, bottom band = context (HexFall
     fallers merge at the leading edge), corners = GPU0/GPU1 power + VRAM hit
     + CPU, sides = GPU0/GPU1 temp. Switch in-saver with Tab or L; the choice
     persists in localStorage. Cells outside every cloud keep the ambient
     field so the honeycomb texture runs edge-to-edge like the mockup. */
  let layoutMode = "bands";
  let cloudL = null, cloudAnchors = [], cloudOf = null, cloudD = null;
  let cloudHeat = null, cloudDecay = null;
  let cloudRips = [], cloudRipNext = 0, cloudBandNext = 0, cloudBands = [];
  let cloudMain = [], cloudInjectAcc = 0, cloudCtxShown = 0;
  let frameCount = 0, sizeNulls = 0, drawCloudCalls = 0, lastErr = "";
  let rebuilds = 0, lastKey = "", prevKey = "";
  function cloudAnchorSet(w, h) {
    const M = Math.min(w, h);
    return [
      { key: "main",  x: w * 0.5,   y: h * 0.5,   rx: M * 0.30,  ry: M * 0.30 },
      { key: "pcie",  x: w * 0.5,   y: h * 0.12,  rx: w * 0.23,  ry: M * 0.075 },
      { key: "ctx",   x: w * 0.5,   y: h * 0.88,  rx: w * 0.23,  ry: M * 0.075 },
      { key: "gpu0p", x: w * 0.14,  y: h * 0.18,  rx: M * 0.18,  ry: M * 0.18 },
      { key: "gpu1p", x: w * 0.86,  y: h * 0.18,  rx: M * 0.18,  ry: M * 0.18 },
      { key: "gpu0t", x: w * 0.115, y: h * 0.5,   rx: M * 0.13,  ry: M * 0.13 },
      { key: "gpu1t", x: w * 0.885, y: h * 0.5,   rx: M * 0.13,  ry: M * 0.13 },
      { key: "hit",   x: w * 0.14,  y: h * 0.82,  rx: M * 0.18,  ry: M * 0.18 },
      { key: "cpu",   x: w * 0.86,  y: h * 0.82,  rx: M * 0.18,  ry: M * 0.18 },
    ];
  }
  function buildCloud(w, h) {
    const cs = clamp(h / 76, 10, 16);
    cloudL = buildLattice({ x: 0, y: 0, w, h }, cs);
    cloudAnchors = cloudAnchorSet(w, h);
    const n = cloudL.n;
    cloudOf = new Int32Array(n);
    cloudD = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const c = cloudL.cells[i];
      let best = 1e9, bi = 0;
      for (let k = 0; k < cloudAnchors.length; k++) {
        const a = cloudAnchors[k];
        const dx = (c.x - a.x) / a.rx, dy = (c.y - a.y) / a.ry;
        const d2 = dx * dx + dy * dy;
        if (d2 < best) { best = d2; bi = k; }
      }
      cloudOf[i] = bi;
      cloudD[i] = Math.sqrt(best);
    }
    cloudHeat = new Float32Array(n);
    cloudDecay = Float32Array.from({ length: n }, () => 0.45 + Math.random() * 1.35);
    cloudMain = [];
    for (let i = 0; i < n; i++) if (cloudOf[i] === 0 && cloudD[i] < 0.95) cloudMain.push(i);
    cloudInjectAcc = 0; cloudCtxShown = 0;
    cloudRips = []; cloudBands = [];
    cloudRipNext = 0.3; cloudBandNext = 0;
    attachShimmer(cloudL);
    ctxFall.reset();
  }
  function drawCloud(g, dt, RF, tempC) {
    const lat = cloudL;
    if (!lat) return;
    const A = cloudAnchors;
    const C = A[0];
    const gpu0 = ease.gpus[0] || { power: 0, temp: 40 };
    const gpu1 = ease.gpus[1] || gpu0;
    const pcieN = clamp(ease.pcie / peaks.pcie, 0, 1);
    const decodeN = clamp(ease.decode / peaks.decode, 0, 1);
    const preN = clamp(ease.prefill / peaks.prefill, 0, 1);
    const cpuN = clamp(ease.cpu / 100, 0, 1);
    const hitN = clamp(ease.hit, 0, 1);
    const pow0 = clamp(gpu0.power / Math.max(peaks.power, 40), 0, 1);
    const pow1 = clamp(gpu1.power / Math.max(peaks.power, 40), 0, 1);
    const warm0 = clamp(((gpu0.temp || 40) - 42) / 40, 0, 1);
    const warm1 = clamp(((gpu1.temp || 40) - 42) / 40, 0, 1);
    const busy = live.decodeLive || live.prefillLive;
    // ease.ctx is owned by the bands drawContext - cloud eases its own copy
    cloudCtxShown = lerp(cloudCtxShown, live.online ? live.ctxPct : 0, clamp(dt * RF * 3, 0, 1));

    if (live.decodeLive && cloudHeat && cloudMain.length) {
      cloudInjectAcc += dt * RF * (8 + decodeN * 60);
      const picks = Math.floor(cloudInjectAcc);
      cloudInjectAcc -= picks;
      for (let k = 0; k < picks; k++) {
        const i = cloudMain[(Math.random() * cloudMain.length) | 0];
        cloudHeat[i] = Math.min(1.6, cloudHeat[i] + 0.55 + Math.random() * 0.7);
      }
    }
    if (!busy) {
      cloudRipNext -= dt * RF;
      if (cloudRipNext <= 0 && cloudRips.length < 8) {
        const ang = Math.random() * 6.283, rr = Math.sqrt(Math.random()) * C.rx * 0.8;
        cloudRips.push({ x: C.x + Math.cos(ang) * rr, y: C.y + Math.sin(ang) * rr, t: 0, dur: 1 + Math.random() * 2 });
        cloudRipNext = 0.35 + Math.random() * 0.8;
      }
    }
    cloudRips = cloudRips.filter(r => (r.t += dt * RF) < r.dur);
    if (live.prefillLive) {
      cloudBandNext -= dt * RF;
      if (cloudBandNext <= 0 && cloudBands.length < 3) {
        cloudBands.push({ front: C.y + C.ry * 1.05, vy: -(C.ry * 2.1) / (0.55 + Math.random() * 0.5), bh: lat.R * (5 + Math.random() * 3) });
        cloudBandNext = 0.5 + Math.random() * 0.5;
      }
    }
    cloudBands = cloudBands.filter(b => { b.front += b.vy * dt * RF; return b.front > C.y - C.ry * 1.3; });

    for (let i = 0; i < lat.n; i++) {
      const cell = lat.cells[i];
      const d = cloudD[i];
      const amb = shimmerAmp(cell, lat, RF, 0.035, 0.055);
      if (d >= 1) { fillHex(g, cell.x, cell.y, lat.R * 0.86, warmTint(heatArr(0.3), tempC), amb); continue; }
      const f = 1 - d * d;
      const a = A[cloudOf[i]];
      const key = a.key;
      if (key === "main") {
        cloudHeat[i] *= Math.exp(-dt * cloudDecay[i]);
        const s = cloudHeat[i];
        let rip = 0;
        for (const r of cloudRips) {
          const rad = (r.t / r.dur) * C.rx * 1.15;
          const xx = 1 - Math.abs(Math.hypot(cell.x - r.x, cell.y - r.y) - rad) / (lat.R * 3);
          if (xx > 0) rip = Math.max(rip, xx * xx * (1 - 0.4 * r.t / r.dur));
        }
        let band = 0;
        if (live.prefillLive) {
          for (const b of cloudBands) {
            if (Math.random() > 0.55) continue;
            const dy = Math.abs(cell.y - b.front);
            if (dy < b.bh) band = Math.max(band, (1 - dy / b.bh) * 0.85 * (0.4 + preN));
          }
        }
        const v = Math.min(1, s * 1.05 + rip * 0.6 + band);
        const colT = 0.3 + 0.56 * Math.min(1, s + rip * 0.5 + band * 0.9);
        const life = shimmerAmp(cell, lat, RF, 0.06, 0.12);
        fillHex(g, cell.x, cell.y, lat.R * 0.88, warmTint(heatArr(Math.min(colT, 0.9)), tempC), Math.min(1, 0.08 + f * (v + life * 0.5)));
        if (s > 0.55 && !live.reduce) fillHex(g, cell.x, cell.y, lat.R * 0.42, warmTint(heatArr(0.95), tempC), (s - 0.55) * 1.6);
        continue;
      }
      let v = 0, colT = 0.3, warmT = tempC;
      if (key === "pcie") {
        const u = (cell.x - (a.x - a.rx)) / (2 * a.rx);
        const pos = ((t * (0.3 + 0.9 * pcieN) * RF) % 1.4) - 0.2;
        const pos2 = ((t * (0.17 + 0.5 * pcieN) * RF + 0.47) % 1.4) - 0.2;
        let sweep = Math.exp(-(u - pos) * (u - pos) / 0.022) * (0.2 + 0.7 * pcieN);
        sweep += Math.exp(-(u - pos2) * (u - pos2) / 0.03) * (0.12 + 0.4 * pcieN);
        const life = shimmerAmp(cell, lat, RF, 0.08, 0.16 + 0.2 * pcieN);
        v = clamp(sweep + life, 0, 1); colT = 0.32 + 0.45 * v;
      } else if (key === "ctx") {
        const u = (cell.x - (a.x - a.rx)) / (2 * a.rx);
        const frac = clamp(cloudCtxShown / 100, 0, 1);
        const lit = u <= frac;
        const base = lit ? 0.3 + 0.5 * (u / Math.max(frac, 0.01)) : 0;
        const breath = 0.84 + 0.16 * Math.sin(t * (1.3 + lat.spd[i] * 0.3) * RF + lat.ph[i]);
        const life = shimmerAmp(cell, lat, RF, lit ? 0.1 : 0.05, lit ? 0.22 : 0.1);
        v = lit ? clamp((base + life) * breath, 0, 1) : life * 0.8;
        colT = 0.3 + 0.42 * (lit ? base : 0);
      } else if (key === "gpu0p" || key === "gpu1p") {
        const pw = key === "gpu0p" ? pow0 : pow1;
        const life = shimmerAmp(cell, lat, RF, 0.1, 0.18 + 0.3 * pw);
        const breath = 0.7 + 0.3 * Math.sin(t * (0.9 + pw * 1.6) * RF + lat.ph[i]);
        v = clamp(life * (0.5 + 0.5 * breath) * (0.35 + 0.75 * pw), 0, 1);
        colT = 0.28 + 0.45 * v;
        warmT = key === "gpu0p" ? (gpu0.temp || 40) : (gpu1.temp || 40);
      } else if (key === "gpu0t" || key === "gpu1t") {
        const wm = key === "gpu0t" ? warm0 : warm1;
        const breath = 0.5 + 0.5 * Math.sin(t * 0.8 * RF + lat.ph[i] + (key === "gpu1t" ? 2.1 : 0));
        v = clamp(0.18 + 0.5 * wm + 0.22 * wm * breath, 0, 1);
        colT = 0.3 + 0.3 * wm;
        warmT = key === "gpu0t" ? (gpu0.temp || 40) : (gpu1.temp || 40);
      } else if (key === "hit") {
        const tw = Math.pow(Math.max(0, Math.sin(t * (1.8 + hitN * 4) * RF + lat.ph[i] * 1.7)), 4);
        v = clamp(hitN * (0.3 + shimmerAmp(cell, lat, RF, 0, 1)) + tw * hitN * 0.3, 0, 1);
        colT = 0.32 + 0.4 * v;
      } else if (key === "cpu") {
        const u = ((cell.x - a.x) / a.rx + (cell.y - a.y) / a.ry) / 2;
        const posA = ((t * (0.14 + 0.55 * cpuN) * RF) % 1.35) - 0.1;
        const posB = ((t * (0.09 + 0.25 * cpuN) * RF + 0.52) % 1.35) - 0.1;
        let sweep = Math.exp(-(u - posA) * (u - posA) / 0.028) * (0.2 + 0.72 * cpuN);
        sweep += Math.exp(-(u - posB) * (u - posB) / 0.04) * (0.12 + 0.35 * cpuN);
        const life = shimmerAmp(cell, lat, RF, 0.08, 0.16 + 0.24 * cpuN);
        v = clamp(sweep + life, 0, 1); colT = 0.3 + 0.45 * v;
      }
      fillHex(g, cell.x, cell.y, lat.R * 0.88, warmTint(heatArr(colT), warmT), Math.min(1, 0.06 + f * 0.1 + v * f * 0.95));
    }

    // context band: falling hexes merge at the leading edge
    const cb = A[2];
    if (cloudCtxShown > 0.5 && !live.reduce) {
      const ysSet = new Set();
      for (const cell of lat.cells) {
        if (Math.abs(cell.y - cb.y) <= cb.ry * 0.8) ysSet.add(cell.y);
      }
      const rowYs = Array.from(ysSet).sort((p, q) => p - q);
      if (rowYs.length) {
        const frac = clamp(cloudCtxShown / 100, 0, 1);
        const fx = cb.x - cb.rx + frac * 2 * cb.rx;
        const opts = {
          x: cb.x - cb.rx, y: cb.y - cb.ry, w: 2 * cb.rx, h: 2 * cb.ry,
          r: lat.R * 0.8, speed: (2 * cb.rx) * 0.15,
          color: warmTint(heatArr(0.8), tempC),
          rows: rowYs.length,
          rowY: k => rowYs[Math.min(k, rowYs.length - 1)],
          frontX: () => fx,
        };
        ctxFall.step(dt * RF, opts);
        ctxFall.draw(g, opts);
        g.globalAlpha = 1;
      }
    }
  }

  function drawGpu(g, lat, gpu, dt, RF) {
    if (!lat) return;
    const tempC = gpu.temp;
    drawBed(g, lat, tempC, RF);
    const util = clamp(gpu.util / 100, 0, 1);
    const power = clamp(gpu.power / Math.max(peaks.power, 40), 0, 1);
    const vram = clamp(gpu.vram, 0, 1);
    const warm = clamp((tempC - 38) / 42, 0, 1);
    const sweepA = ((t * (0.11 + 0.55 * util + 0.08) * RF) % 1.45) - 0.2;
    const sweepB = ((t * (0.17 + 0.4 * power) * RF + 0.47) % 1.45) - 0.2;
    for (const cell of lat.cells) {
      const u = lat.cols > 1 ? cell.col / (lat.cols - 1) : 0;
      const filled = u <= vram + 0.02;
      const fadeFill = filled ? clamp((vram - u) / 0.08 + 1, 0, 1) : clamp(1 - (u - vram) / 0.08, 0, 1) * 0.15;
      let sweep = 0;
      for (const pos of [sweepA, sweepB]) {
        const dist = Math.abs(u - pos);
        sweep += Math.exp(-(dist * dist) / (0.016 + 0.028 * power)) * (0.18 + 0.65 * util + 0.12) * (0.4 + 0.6 * power);
      }
      sweep += Math.exp(-Math.pow(u - (((t * 0.06 * RF) % 1.2)), 2) / 0.04) * (0.08 + 0.22 * warm);
      const life = shimmerAmp(cell, lat, RF, 0.12, 0.2 + 0.35 * (util + power * 0.4 + warm * 0.25));
      const v = clamp(life + 0.36 * fadeFill * (0.3 + 0.7 * vram) + sweep * 0.55, 0, 1);
      const heat = 0.18 + 0.55 * v + 0.18 * util + 0.08 * warm;
      fillHex(g, cell.x, cell.y, lat.R * 0.92, warmTint(heatArr(heat), tempC), 0.22 + 0.72 * v);
    }
  }

  function drawSweepBar(g, lat, amount, speed, tempC, RF, tintHeat, phase) {
    if (!lat) return;
    drawBed(g, lat, tempC, RF);
    const a = clamp(amount, 0, 1);
    const drive = 0.14 + 0.86 * a;
    phase = phase || 0;
    const poses = [
      ((t * (0.1 + speed * 0.55) * RF + phase) % 1.45) - 0.2,
      ((t * (0.16 + speed * 0.85) * RF + phase + 0.37) % 1.45) - 0.2,
      ((t * (0.07 + speed * 0.35) * RF + phase + 0.71) % 1.45) - 0.2,
    ];
    for (const cell of lat.cells) {
      const u = lat.cols > 1 ? cell.col / (lat.cols - 1) : 0;
      let sweep = 0;
      for (const pos of poses) {
        const dist = Math.abs(u - pos);
        sweep += Math.exp(-(dist * dist) / 0.022) * (0.14 + 0.72 * drive);
      }
      const life = shimmerAmp(cell, lat, RF, 0.1, 0.22 + 0.28 * drive);
      const v = clamp(life + sweep * 0.42, 0, 1);
      fillHex(g, cell.x, cell.y, lat.R * 0.92, warmTint(heatArr(tintHeat + 0.48 * v), tempC), 0.2 + 0.74 * v);
    }
  }

  function drawFillGrid(g, lat, fill, spark, tempC, RF) {
    if (!lat) return;
    drawBed(g, lat, tempC, RF);
    const f = clamp(fill, 0, 1);
    const act = Math.round(f * lat.n);
    const sparkN = clamp(spark, 0, 1);
    for (const cell of lat.cells) {
      const rank = cell.col * lat.rows + cell.row;
      const lit = rank < act;
      const edge = Math.abs(rank - act) < lat.rows ? 0.62 : 1;
      const life = shimmerAmp(cell, lat, RF, lit ? 0.14 : 0.09, lit ? 0.3 + 0.4 * f : 0.22 + 0.2 * sparkN);
      if (lit) {
        const breath = 0.84 + 0.16 * Math.sin(t * (1.2 + lat.spd[cell.i] * 0.4) * RF + lat.ph[cell.i]);
        fillHex(g, cell.x, cell.y, lat.R * 0.92, warmTint(heatArr(0.3 + 0.42 * f), tempC), clamp((0.26 + 0.5 * f + life) * breath * edge, 0.22, 0.96));
      } else {
        const tw = Math.pow(Math.max(0, Math.sin(t * (2 + sparkN * 5) * RF + cell.i * 0.61)), 4);
        fillHex(g, cell.x, cell.y, lat.R * 0.92, warmTint(heatArr(0.38 + 0.35 * sparkN + tw * 0.2), tempC), clamp(life + tw * (0.1 + 0.35 * sparkN), 0.12, 0.72));
      }
    }
  }

  function drawCpu(g, lat, load, tempC, RF) {
    if (!lat) return;
    drawBed(g, lat, tempC, RF);
    const a = clamp(load / 100, 0, 1);
    const posA = ((t * (0.14 + 0.55 * a) * RF) % 1.35) - 0.15;
    const posB = ((t * (0.09 + 0.25) * RF + 0.52) % 1.35) - 0.15;
    for (const cell of lat.cells) {
      const u = (cell.col / Math.max(1, lat.cols - 1) + cell.row / Math.max(1, lat.rows - 1)) / 2;
      let sweep = Math.exp(-Math.pow(u - posA, 2) / 0.028) * (0.2 + 0.72 * a);
      sweep += Math.exp(-Math.pow(u - posB, 2) / 0.04) * (0.12 + 0.35 * (0.25 + a * 0.75));
      const life = shimmerAmp(cell, lat, RF, 0.11, 0.24 + 0.32 * a);
      const v = clamp(life + sweep, 0, 1);
      fillHex(g, cell.x, cell.y, lat.R * 0.92, warmTint(heatArr(0.22 + 0.5 * v), tempC), 0.2 + 0.74 * v);
    }
  }

  function stepEase(dt) {
    const k = easeK(dt, live.reduce ? 0.7 : 0.35);
    const kp = easeK(dt, 0.55);
    ease.decode = lerp(ease.decode, live.decodeLive ? live.decodeTok : 0, k);
    ease.prefill = lerp(ease.prefill, live.prefillLive ? live.prefillTok : 0, k);
    ease.queue = lerp(ease.queue, clamp((live.queue || 0) / 8, 0, 1), k);
    ease.hit = lerp(ease.hit, live.hit, k);
    ease.pcie = lerp(ease.pcie, live.pcie, k);
    ease.cpu = lerp(ease.cpu, live.cpu, k);
    ease.ram = lerp(ease.ram, live.ram, k);
    const gpus = live.gpus.length ? live.gpus : [{ util: 0, temp: 40, power: 0, vram: 0 }];
    while (ease.gpus.length < gpus.length) ease.gpus.push({ util: 0, temp: 40, power: 0, vram: 0 });
    ease.gpus.length = gpus.length;
    let hottest = 40;
    for (let i = 0; i < gpus.length; i++) {
      const src = gpus[i], dst = ease.gpus[i];
      dst.util = lerp(dst.util, src.util, k);
      dst.temp = lerp(dst.temp, src.temp, kp);
      dst.power = lerp(dst.power, src.power, k);
      dst.vram = lerp(dst.vram, src.vram, k);
      if (dst.temp > hottest) hottest = dst.temp;
      peaks.power = Math.max(src.power, peaks.power * Math.exp(-dt / 20), 40);
    }
    ease.temp = lerp(ease.temp, hottest, kp);
    peaks.pcie = Math.max(live.pcie, peaks.pcie * Math.exp(-dt / 20), 80);
    peaks.decode = Math.max(live.decodeTok, peaks.decode * Math.exp(-dt / 20), 40);
    peaks.prefill = Math.max(live.prefillTok, peaks.prefill * Math.exp(-dt / 20), 400);
    const drives = live.drives;
    while (ease.drives.length < drives.length) ease.drives.push({ r: 0, w: 0 });
    ease.drives.length = drives.length;
    for (let i = 0; i < drives.length; i++) {
      ease.drives[i].r = lerp(ease.drives[i].r, drives[i].r, k);
      ease.drives[i].w = lerp(ease.drives[i].w, drives[i].w, k);
      peaks.disk = Math.max(drives[i].r, drives[i].w, peaks.disk * Math.exp(-dt / 20), 20);
    }
  }

  function frame(dt) {
    frameCount++;
    const s = sizeCanvas();
    if (!s) { sizeNulls++; return; }
    const { g, w, h } = s;
    const RF = live.reduce ? 0.32 : 1;
    t += dt;
    const key = layoutMode === "cloud"
      ? w + "x" + h + "m" + layoutMode
      : w + "x" + h + "g" + Math.max(1, live.gpus.length || 1) + "d" + live.drives.length + "m" + layoutMode;
    if (key !== geomKey) { prevKey = lastKey; lastKey = key; rebuilds++; geomKey = key; rebuild(w, h); }
    stepEase(dt);

    g.globalCompositeOperation = "source-over";
    g.globalAlpha = 1;
    g.fillStyle = rgba(BG, 1);
    g.fillRect(0, 0, w, h);

    const tempC = ease.temp;
    if (layoutMode === "cloud") {
      drawCloudCalls++;
      drawCloud(g, dt, RF, tempC);
    } else {
      for (let i = 0; i < gpuLs.length; i++) {
        drawGpu(g, gpuLs[i], ease.gpus[i] || { util: 0, temp: 40, power: 0, vram: 0 }, dt, RF);
      }
      drawMain(g, dt, RF, tempC);
      drawFillGrid(g, sat.hit, ease.hit, ease.hit, tempC, RF);
      drawCpu(g, sat.cpu, ease.cpu, tempC, RF);
      drawFillGrid(g, sat.ram, ease.ram, Math.max(0.18, ease.ram), tempC, RF);
      const pcieN = clamp(ease.pcie / peaks.pcie, 0, 1);
      drawSweepBar(g, sat.pcie, pcieN, 0.18 + 1.0 * pcieN, tempC, RF, 0.22, 0.12);
      for (let i = 0; i < sat.disks.length; i++) {
        const d = ease.drives[i] || { r: 0, w: 0 };
        const amt = clamp((d.r + d.w) / (peaks.disk * 1.4), 0, 1);
        drawSweepBar(g, sat.disks[i], amt, 0.16 + 1.0 * amt, tempC, RF, 0.18, i * 0.27);
      }
      drawContext(g, dt, RF, tempC);
    }

    const vg = g.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.22, w / 2, h / 2, Math.max(w, h) * 0.78);
    vg.addColorStop(0, "rgba(0,0,0,0)");
    vg.addColorStop(1, "rgba(0,0,0," + vigA + ")");
    g.fillStyle = vg;
    g.globalAlpha = 1;
    g.fillRect(0, 0, w, h);
    g.globalAlpha = 1;
  }

  function loop(now) {
    raf = 0;
    if (!on) return;
    if (document.hidden) { last = now; raf = requestAnimationFrame(loop); return; }
    if (now - last < 22) { raf = requestAnimationFrame(loop); return; }
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    try { frame(dt); } catch (e) { lastErr = String(e && e.message || e); }
    raf = requestAnimationFrame(loop);
  }
  function kick() {
    if (document.hidden || raf) return;
    last = performance.now();
    raf = requestAnimationFrame(loop);
  }

  function readGpus(disp, gpuRows) {
    const rows = (gpuRows || []).filter(r => r && !r.error);
    if (rows.length) {
      return rows.map(r => ({
        util: Number(r.util_pct) || 0,
        temp: r.temp_c != null ? Number(r.temp_c) : 40,
        power: Number(r.power_w) || 0,
        vram: (r.mem_used_mib != null && r.mem_total_mib) ? r.mem_used_mib / r.mem_total_mib : 0,
      }));
    }
    const g = (disp && disp.gpu) || {};
    if (g.util != null || g.temp != null || g.power != null) {
      return [{
        util: Number(g.util) || 0,
        temp: g.temp != null ? Number(g.temp) : 40,
        power: Number(g.power) || 0,
        vram: (g.mem_gib != null && g.mem_total_gib) ? g.mem_gib / g.mem_total_gib : 0,
      }];
    }
    return [];
  }

  function enter() {
    if (on) return;
    host = document.createElement("div");
    host.id = "hex-saver";
    cv = document.createElement("canvas");
    cv.setAttribute("aria-hidden", "true");
    host.appendChild(cv);
    document.body.appendChild(host);
    // lock page scroll: a toggling scrollbar resizes the fixed canvas, which
    // flips geomKey and rebuilds mid-animation (wipes heat/fallers)
    document.body.style.overflow = "hidden";
    loadTheme();
    on = true;
    t = 0;
    geomKey = "";
    try { layoutMode = localStorage.getItem("llmmon_saver_layout") === "cloud" ? "cloud" : "bands"; } catch (e) { layoutMode = "bands"; }
    live.idleMain = uiIdle("hex_idle_prefill", "raindrop");
    live.idleCtx = uiIdle("hex_idle_ctx", "raindrop");
    wasIdle = true;
    rollIdle();
    guard = performance.now() + 300;
    try { if (host.requestFullscreen) host.requestFullscreen().catch(function () {}); } catch (e) {}
    host.addEventListener("pointerdown", exitSoon);
    document.addEventListener("keydown", onKey);
    document.addEventListener("fullscreenchange", onFs);
    kick();
  }
  function exitSoon() { if (performance.now() < guard) return; exit(); }
  function onKey(e) {
    if (e.key === "Escape") { exit(); return; }
    if (e.key === "Tab" || e.key === "l" || e.key === "L") {
      e.preventDefault();
      layoutMode = layoutMode === "cloud" ? "bands" : "cloud";
      try { localStorage.setItem("llmmon_saver_layout", layoutMode); } catch (e2) {}
      geomKey = "";
    }
  }
  function onFs() { if (on && !document.fullscreenElement) exit(); }
  function exit() {
    if (!on) return;
    on = false;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    document.removeEventListener("keydown", onKey);
    document.removeEventListener("fullscreenchange", onFs);
    if (host) { host.removeEventListener("pointerdown", exitSoon); host.remove(); }
    document.body.style.overflow = "";
    host = null; cv = null;
    try { if (document.fullscreenElement) document.exitFullscreen().catch(function () {}); } catch (e) {}
  }
  function feed(disp, gpuRows, online, reduce) {
    try {
      disp = disp || {};
      live.online = !!online;
      live.reduce = !!reduce;
      live.decodeLive = !!disp.decode_live;
      live.prefillLive = !!disp.prefill_live;
      live.decodeTok = Number(disp.decode_tok_s) || 0;
      live.prefillTok = Number(disp.prefill_tok_s) || 0;
      const cu = disp.context_used, cc = disp.context_cap;
      live.ctxPct = (cu != null && cc) ? Math.min(100, cu / cc * 100) : 0;
      live.queue = Number(disp.queue) || 0;
      live.hit = disp.hit_rate != null ? clamp(Number(disp.hit_rate), 0, 1) : 0;
      live.pcie = Number(disp.pcie_mb_s) || 0;
      live.cpu = Number(disp.cpu_pct) || 0;
      live.ram = (disp.ram_gib != null && disp.ram_total_gib) ? clamp(disp.ram_gib / disp.ram_total_gib, 0, 1) : 0;
      live.experts = disp.experts_map || null;
      live.gpus = readGpus(disp, gpuRows);
      live.drives = (disp.drives || []).map(d => ({
        r: Number(d.r) || 0, w: Number(d.w) || 0,
      }));
      live.idleMain = uiIdle("hex_idle_prefill", "raindrop");
      live.idleCtx = uiIdle("hex_idle_ctx", "raindrop");
      if (live.decodeLive) {
        const now = performance.now();
        if (!live.experts && now - decodeSynthAt > 180) { setDecodeRates(); decodeSynthAt = now; }
        else if (live.experts) setDecodeRates();
      } else mainRate = null;
      if (on) kick();
    } catch (e) { /* feed must never throw into pollLoop */ }
  }
  function refreshTheme() { loadTheme(); }

  function probe() {
    return {
      mode: layoutMode, active: on,
      ctxShown: cloudCtxShown, ctxPct: live.ctxPct, online: live.online, reduce: live.reduce,
      decodeLive: live.decodeLive, prefillLive: live.prefillLive,
      cloudCells: cloudL ? cloudL.n : 0, mainCells: cloudMain.length,
      fallers: ctxFall.count(), busy: ctxFall.busy(),
      frameCount, sizeNulls, drawCloudCalls, lastErr, rebuilds, prevKey, lastKey,
    };
  }
  return { enter, exit, active: () => on, feed, refreshTheme, probe };
})();
