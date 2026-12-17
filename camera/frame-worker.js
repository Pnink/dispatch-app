/* AI Frame worker: all the heavy lifting happens here, off the main thread, so the camera
   preview stays smooth. The page sends a small RGBA frame (~240px wide) and gets back the
   suggested framing, the horizon, detected subjects and a hint. */
'use strict';
var module = { exports: {} }, exports = module.exports;

const SUBJECTS = new Set(['car', 'truck', 'motorcycle', 'bicycle', 'bus', 'train', 'boat', 'airplane', 'bird', 'dog', 'cat', 'horse', 'sheep', 'cow', 'elephant', 'bear', 'zebra', 'giraffe']);
let detector = null, detBusy = false, frameNo = 0;
let dets = [];                 // smoothed detections, kept a little while so labels don't flicker
let horizon = null, horizonMiss = 0;
let target = null, pending = null, pendingCount = 0;
let hint = '', hintCandidate = '', hintCount = 0, good = false;
let lastKey = '';

(async function loadDetector() {
  try {
    importScripts('vendor/vision_worker_bundle.js');
    const { FilesetResolver, ObjectDetector } = module.exports;
    const base = new URL('vendor/', self.location.href).href;
    const fs = await FilesetResolver.forVisionTasks(base + 'wasm');
    detector = await ObjectDetector.createFromOptions(fs, {
      baseOptions: { modelAssetPath: base + 'efficientdet_lite0.tflite', delegate: 'CPU' },
      runningMode: 'IMAGE', scoreThreshold: .45, maxResults: 6
    });
    postMessage({ type: 'detector', ok: true });
  } catch (e) { postMessage({ type: 'detector', ok: false, error: String(e && e.message || e) }); }
})();

const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
function boxBlur(src, W, H, r) {
  const tmp = new Float32Array(W * H), out = new Float32Array(W * H), n = 2 * r + 1;
  for (let y = 0; y < H; y++) { let acc = 0; const o = y * W;
    for (let x = -r; x <= r; x++) acc += src[o + clamp(x, 0, W - 1)];
    for (let x = 0; x < W; x++) { tmp[o + x] = acc / n; acc += src[o + clamp(x + r + 1, 0, W - 1)] - src[o + clamp(x - r, 0, W - 1)]; } }
  for (let x = 0; x < W; x++) { let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[clamp(y, 0, H - 1) * W + x];
    for (let y = 0; y < H; y++) { out[y * W + x] = acc / n; acc += tmp[clamp(y + r + 1, 0, H - 1) * W + x] - tmp[clamp(y - r, 0, H - 1) * W + x]; } }
  return out;
}
function integral(src, W, H) {
  const I = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) { let row = 0;
    for (let x = 0; x < W; x++) { row += src[y * W + x]; I[(y + 1) * (W + 1) + x + 1] = I[y * (W + 1) + x + 1] + row; } }
  return I;
}
const area = (I, W, x0, y0, x1, y1) => I[y1 * (W + 1) + x1] - I[y0 * (W + 1) + x1] - I[y1 * (W + 1) + x0] + I[y0 * (W + 1) + x0];

function runDetection(img) {
  if (!detector || detBusy) return;
  detBusy = true;
  try {
    const res = detector.detect(img);
    const fresh = [];
    for (const d of res.detections || []) {
      const c = d.categories && d.categories[0]; if (!c || !SUBJECTS.has(c.categoryName)) continue;
      const b = d.boundingBox;
      fresh.push({ label: c.categoryName, score: c.score, x: b.originX / img.width, y: b.originY / img.height, w: b.width / img.width, h: b.height / img.height, miss: 0 });
    }
    // match to previous detections and smooth them
    const next = [];
    for (const f of fresh) {
      const prev = dets.find(p => p.label === f.label && Math.abs(p.x + p.w / 2 - f.x - f.w / 2) < .2 && Math.abs(p.y + p.h / 2 - f.y - f.h / 2) < .2);
      if (prev) for (const k of ['x', 'y', 'w', 'h']) f[k] = prev[k] * .5 + f[k] * .5;
      next.push(f);
    }
    for (const p of dets) if (!next.some(n => n.label === p.label && Math.abs(n.x - p.x) < .2) && p.miss < 2) next.push({ ...p, miss: p.miss + 1 });
    dets = next;
  } catch (e) { /* skip */ }
  detBusy = false;
}

function findHorizon(Lb, G, W, H) {
  const pts = [];
  for (let x = 1; x < W - 1; x += 2) {
    let best = 0, by = -1;
    for (let y = Math.round(H * .12); y < Math.round(H * .88); y++) {
      const g = Math.abs(Lb[(y + 2) * W + x] - Lb[(y - 2) * W + x]);
      if (g > best) { best = g; by = y; }
    }
    if (best > 14) pts.push([x, by]);
  }
  if (pts.length < W / 5) return null;
  let bestLine = null, bestIn = 0;
  for (let it = 0; it < 80; it++) {
    const a = pts[(Math.random() * pts.length) | 0], b = pts[(Math.random() * pts.length) | 0];
    if (Math.abs(a[0] - b[0]) < W / 4) continue;
    const m = (b[1] - a[1]) / (b[0] - a[0]); if (Math.abs(m) > .2) continue;
    const c = a[1] - m * a[0];
    let n = 0; for (const p of pts) if (Math.abs(p[1] - (m * p[0] + c)) < 2.2) n++;
    if (n > bestIn) { bestIn = n; bestLine = [m, c]; }
  }
  if (!bestLine || bestIn < Math.max(10, (W / 2) * .6)) return null;
  let sx = 0, sy = 0, sxx = 0, sxy = 0, n = 0;
  for (const p of pts) if (Math.abs(p[1] - (bestLine[0] * p[0] + bestLine[1])) < 2.2) { sx += p[0]; sy += p[1]; sxx += p[0] * p[0]; sxy += p[0] * p[1]; n++; }
  const m = (n * sxy - sx * sy) / (n * sxx - sx * sx || 1), c = (sy - m * sx) / n;
  const yMid = (c + m * W / 2) / H;
  if (yMid < .15 || yMid > .85) return null;
  // a real horizon has open sky above it: brighter and smoother than the ground
  let up = 0, nu = 0, dn = 0, nd = 0, gu = 0, gd = 0;
  for (let x = 0; x < W; x += 3) { const yl = m * x + c;
    for (let y = 0; y < H; y += 3) { const i = y * W + x;
      if (y < yl - 3) { up += Lb[i]; gu += G[i]; nu++; } else if (y > yl + 3) { dn += Lb[i]; gd += G[i]; nd++; } } }
  if (!nu || !nd || up / nu < dn / nd + 10 || gu / nu > gd / nd * 1.3 + 2) return null;
  return { y: yMid, angle: Math.atan(m) * 180 / Math.PI, m: m * W / H, c: c / H };
}

function analyze(full, FW, FH, sizes = [1, .9, .8, .7, .6]) {
  // downsample 2x for the composition search
  const W = FW >> 1, H = FH >> 1, N = W * H, px = full.data;
  const L = new Float32Array(N), A = new Float32Array(N), B = new Float32Array(N), clip = new Float32Array(N);
  let mL = 0, mA = 0, mB = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let R = 0, Gg = 0, Bl = 0;
    for (const [ox, oy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) { const p = ((2 * y + oy) * FW + 2 * x + ox) * 4; R += px[p]; Gg += px[p + 1]; Bl += px[p + 2]; }
    R /= 4; Gg /= 4; Bl /= 4;
    const i = y * W + x;
    L[i] = .299 * R + .587 * Gg + .114 * Bl; A[i] = R - Gg; B[i] = (R + Gg) / 2 - Bl;
    clip[i] = (R > 248 && Gg > 248 && Bl > 248) || L[i] < 8 ? 1 : 0;
    mL += L[i]; mA += A[i]; mB += B[i];
  }
  mL /= N; mA /= N; mB /= N;
  const Lb = boxBlur(L, W, H, 1);
  const G = new Float32Array(N), C = new Float32Array(N);
  let gMax = 1e-3, cMax = 1e-3;
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x, gx = Lb[i + 1] - Lb[i - 1], gy = Lb[i + W] - Lb[i - W];
    G[i] = Math.sqrt(gx * gx + gy * gy); if (G[i] > gMax) gMax = G[i];
  }
  for (let i = 0; i < N; i++) {
    const da = A[i] - mA, db = B[i] - mB, dl = L[i] - mL;
    C[i] = Math.sqrt(da * da + db * db + .25 * dl * dl); if (C[i] > cMax) cMax = C[i];
  }
  const Gs = boxBlur(G, W, H, 3), Cs = boxBlur(C, W, H, 2);
  let sal = new Float32Array(N), sMean = 0, sMax = 1e-3;
  for (let i = 0; i < N; i++) { sal[i] = .45 * Gs[i] / gMax + .55 * Cs[i] / cMax; sMean += sal[i]; }
  sMean /= N;
  for (let i = 0; i < N; i++) { sal[i] = Math.max(0, sal[i] - sMean * .9); if (sal[i] > sMax) sMax = sal[i]; }
  for (let i = 0; i < N; i++) sal[i] /= sMax;
  const live = dets.filter(d => d.miss === 0 || d.miss === 1);
  const subj = live.slice().sort((a, b) => b.w * b.h * b.score - a.w * a.h * a.score)[0] || null;
  for (const d of live) {
    const wgt = 1.2 * d.score;
    const x0 = clamp(Math.floor(d.x * W), 0, W), x1 = clamp(Math.ceil((d.x + d.w) * W), 0, W), y0 = clamp(Math.floor(d.y * H), 0, H), y1 = clamp(Math.ceil((d.y + d.h) * H), 0, H);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) sal[y * W + x] += wgt;
  }
  sal = boxBlur(sal, W, H, 2);

  const h = findHorizon(Lb, G, W, H);
  if (h) { horizon = horizon ? { y: horizon.y * .7 + h.y * .3, angle: horizon.angle * .7 + h.angle * .3, m: horizon.m * .7 + h.m * .3, c: horizon.c * .7 + h.c * .3 } : h; horizonMiss = 0; }
  else if (++horizonMiss > 5) horizon = null;

  const X = new Float32Array(N), Y = new Float32Array(N);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = y * W + x; X[i] = sal[i] * x; Y[i] = sal[i] * y; }
  const I = integral(sal, W, H), IX = integral(X, W, H), IY = integral(Y, W, H), IC = integral(clip, W, H);
  const tot = area(I, W, 0, 0, W, H) + 1e-6;

  const score = (x0, y0, cw, ch) => {
    const x1 = x0 + cw, y1 = y0 + ch, inside = area(I, W, x0, y0, x1, y1) + 1e-6;
    const sIn = inside / tot, b = 2;
    const cut = (inside - area(I, W, x0 + b, y0 + b, x1 - b, y1 - b)) / ((2 * (cw + ch) - 4 * b) * b);
    const cx = (area(IX, W, x0, y0, x1, y1) / inside - x0) / cw, cy = (area(IY, W, x0, y0, x1, y1) / inside - y0) / ch;
    let dT = 9; for (const tx of [1 / 3, 2 / 3]) for (const ty of [1 / 3, 2 / 3]) dT = Math.min(dT, Math.hypot(cx - tx, cy - ty));
    const thirds = clamp(1 - dT / .22, 0, 1), centre = clamp(1 - Math.hypot(cx - .5, cy - .5) / .22, 0, 1);
    const comp = Math.max(thirds, centre * (subj ? .9 : .55));
    let hor = 0;
    if (horizon) {
      const hy = (horizon.y * H - y0) / ch;
      if (hy > 0 && hy < 1) hor = clamp(1 - Math.min(Math.abs(hy - 1 / 3), Math.abs(hy - 2 / 3)) / .16, 0, 1) - (Math.abs(hy - .5) < .07 ? .6 : 0);
      else hor = -.2;
    }
    const clipF = area(IC, W, x0, y0, x1, y1) / (cw * ch), s = cw / W;
    let size = 1.0 * s;
    if (subj) {
      size += .8 * clamp(1 - Math.abs(subj.w / s - .55) / .4, 0, 1);
      if (subj.x * W < x0 - 1 || (subj.x + subj.w) * W > x1 + 1 || subj.y * H < y0 - 1 || (subj.y + subj.h) * H > y1 + 1) size -= 1.2;
    }
    return 1.5 * sIn - 1.3 * cut + 1.0 * comp + .8 * hor - 1.5 * clipF + size;
  };

  let best = null;
  for (const s of sizes) {
    const cw = Math.round(W * s), ch = Math.round(H * s), step = Math.max(3, Math.round(W * .05));
    const xs = [], ys = [];
    for (let x = 0; x <= W - cw; x += step) xs.push(x); if (xs[xs.length - 1] !== W - cw) xs.push(W - cw);
    for (let y = 0; y <= H - ch; y += step) ys.push(y); if (ys[ys.length - 1] !== H - ch) ys.push(H - ch);
    for (const x of xs) for (const y of ys) {
      const v = score(x, y, cw, ch);
      if (!best || v > best.v) best = { v, x: x / W, y: y / H, w: cw / W, h: ch / H };
    }
  }
  // Steadiness: keep the current box unless a clearly better one wins twice in a row.
  if (target) {
    const cur = score(Math.round(target.x * W), Math.round(target.y * H), Math.round(target.w * W), Math.round(target.h * H));
    const same = Math.abs(best.x - target.x) < .06 && Math.abs(best.y - target.y) < .06 && Math.abs(best.w - target.w) < .06;
    if (same || best.v < cur + .1) { pending = null; pendingCount = 0; target = { ...target, v: cur }; }
    else {
      if (pending && Math.abs(pending.x - best.x) < .06 && Math.abs(pending.y - best.y) < .06 && Math.abs(pending.w - best.w) < .06) pendingCount++;
      else { pending = best; pendingCount = 1; }
      if (pendingCount >= 2) { target = best; pending = null; pendingCount = 0; }
    }
  } else target = best;
  return { subj, L, A, B, W, H };
}

function makeHint(subj, mirrored) {
  const t = target;
  const name = subj ? subj.label.replace(/^\w/, c => c.toUpperCase()) + ' · ' : '';
  const tilt = horizon ? horizon.angle : 0;
  const dx = (t.x + t.w / 2 - .5) * (mirrored ? -1 : 1), dy = t.y + t.h / 2 - .5;
  // looser limits to stay green than to turn green, so it doesn't flicker
  const lim = good ? { tilt: 2.4, off: .09, w: .86 } : { tilt: 1.6, off: .06, w: .9 };
  let text, g = false;
  if (Math.abs(tilt) > lim.tilt) text = 'Level the horizon — turn ' + ((tilt > 0) !== mirrored ? 'clockwise ↻' : 'counter-clockwise ↺');
  else if (Math.abs(dx) > lim.off || Math.abs(dy) > lim.off) {
    const parts = [];
    if (Math.abs(dx) > lim.off) parts.push(dx > 0 ? 'Pan right →' : '← Pan left');
    if (Math.abs(dy) > lim.off) parts.push(dy > 0 ? 'tilt down ↓' : 'tilt up ↑');
    text = parts.join(', ');
  } else if (t.w < lim.w) text = 'Zoom in or step closer';
  else { text = 'Great framing — take it'; g = true; }
  text = name + text;
  // only change the hint once the new one has held for two frames
  if (text === hintCandidate) hintCount++; else { hintCandidate = text; hintCount = 1; }
  if (hintCount >= 2 || !hint) { hint = text; good = g; }
}

/* ---------- guided mode: scan once, then follow the chosen spot as the phone moves ---------- */
let tmpl = null, tbox = null, lostCount = 0;
function grayHalf(img) {
  const W = img.width >> 1, H = img.height >> 1, g = new Float32Array(W * H), d = img.data, FW = img.width;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let v = 0;
    for (const [ox, oy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) { const p = ((2 * y + oy) * FW + 2 * x + ox) * 4; v += .299 * d[p] + .587 * d[p + 1] + .114 * d[p + 2]; }
    g[y * W + x] = v / 4;
  }
  return { g, W, H };
}
function half(src) {   // 2x downsample of a gray image
  const W = src.W >> 1, H = src.H >> 1, g = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = 2 * y * src.W + 2 * x; g[y * W + x] = (src.g[i] + src.g[i + 1] + src.g[i + src.W] + src.g[i + src.W + 1]) / 4; }
  return { g, W, H };
}
function makeTemplate(img, b) {   // b in 0..1; template taken from the quarter-res gray image
  const x0 = Math.round(b.x * img.W), y0 = Math.round(b.y * img.H), w = Math.max(6, Math.round(b.w * img.W)), h = Math.max(6, Math.round(b.h * img.H));
  const t = new Float32Array(w * h); let m = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = img.g[clamp(y0 + y, 0, img.H - 1) * img.W + clamp(x0 + x, 0, img.W - 1)]; t[y * w + x] = v; m += v; }
  m /= w * h; let ss = 0;
  for (let i = 0; i < t.length; i++) { t[i] -= m; ss += t[i] * t[i]; }
  return { t, w, h, norm: Math.sqrt(ss) || 1 };
}
function matchAt(img, T, x0, y0, I, I2) {
  let sTI = 0;
  for (let y = 0; y < T.h; y++) { const ro = (y0 + y) * img.W + x0, to = y * T.w; for (let x = 0; x < T.w; x++) sTI += T.t[to + x] * img.g[ro + x]; }
  const n = T.w * T.h, s = area(I, img.W, x0, y0, x0 + T.w, y0 + T.h), s2 = area(I2, img.W, x0, y0, x0 + T.w, y0 + T.h);
  const v = s2 - s * s / n; return v > 1 ? sTI / (T.norm * Math.sqrt(v)) : 0;
}
function trackFrame(img) {
  const q = half(grayHalf(img));
  const I = integral(q.g, q.W, q.H), sq = new Float32Array(q.g.length);
  for (let i = 0; i < sq.length; i++) sq[i] = q.g[i] * q.g[i];
  const I2 = integral(sq, q.W, q.H);
  let best = -2, bx = 0, by = 0;
  for (let y = 0; y <= q.H - tmpl.h; y++) for (let x = 0; x <= q.W - tmpl.w; x++) {
    const v = matchAt(q, tmpl, x, y, I, I2); if (v > best) { best = v; bx = x; by = y; }
  }
  if (best > .5) {
    const nx = bx / q.W, ny = by / q.H;
    tbox = { ...tbox, x: tbox.x * .3 + nx * .7, y: tbox.y * .3 + ny * .7 };
    lostCount = 0;
    if (best > .8) {   // adapt slowly to changing light
      const fresh = makeTemplate(q, { x: nx, y: ny, w: tbox.w, h: tbox.h });
      if (fresh.w === tmpl.w && fresh.h === tmpl.h) { let ss = 0; for (let i = 0; i < tmpl.t.length; i++) { tmpl.t[i] = tmpl.t[i] * .9 + fresh.t[i] * .1; ss += tmpl.t[i] * tmpl.t[i]; } tmpl.norm = Math.sqrt(ss) || 1; }
    }
  } else lostCount++;
  return best;
}
function describe(r, b, subj, img) {
  // a short, honest description of the spot from its colours, light and what was detected
  const { L, A, B, W, H } = r, x0 = Math.round(b.x * W), y0 = Math.round(b.y * H), x1 = Math.round((b.x + b.w) * W), y1 = Math.round((b.y + b.h) * H);
  let n = 0, lum = 0, warm = 0, blue = 0, green = 0, grey = 0, edges = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = y * W + x; n++; lum += L[i]; warm += A[i] + B[i];
    if (B[i] < -18) blue++; if (A[i] < -12 && B[i] > -5) green++; if (Math.abs(A[i]) < 8 && Math.abs(B[i]) < 8) grey++;
    if (x > x0 && y > y0) edges += Math.abs(L[i] - L[i - 1]) > 18 || Math.abs(L[i] - L[i - W]) > 18 ? 1 : 0;
  }
  lum /= n; warm /= n; blue /= n; green /= n; grey /= n; edges /= n;
  let gl = 0; for (let i = 0; i < L.length; i++) gl += A[i] + B[i]; gl /= L.length;
  const light = lum < 60 ? 'moody' : (gl > 30 && lum < 190) ? 'golden-hour' : gl < -20 ? 'cool blue' : grey > .6 ? 'soft, overcast' : lum > 175 ? 'bright' : 'natural-light';
  const NOUN = { car: 'car', truck: 'truck', motorcycle: 'motorbike', bicycle: 'bike', bus: 'bus', train: 'train', boat: 'boat', airplane: 'plane', bird: 'bird', dog: 'dog', cat: 'cat', horse: 'horse', sheep: 'sheep', cow: 'cow' };
  let noun;
  if (subj && subj.x < b.x + b.w && subj.x + subj.w > b.x && subj.y < b.y + b.h && subj.y + subj.h > b.y) noun = NOUN[subj.label] || subj.label;
  else if (horizon && blue > .3 && horizon.y > b.y && horizon.y < b.y + b.h) noun = 'water and horizon';
  else if (green > .35) noun = edges > .25 ? 'trees and foliage' : 'green landscape';
  else if (blue > .55) noun = 'open sky';
  else if (edges > .3) noun = 'rooftops and buildings';
  else noun = 'details';
  return `${light} ${noun}`;
}
function lightWord(r) {
  let gl = 0, lum = 0; for (let i = 0; i < r.L.length; i++) { gl += r.A[i] + r.B[i]; lum += r.L[i]; }
  gl /= r.L.length; lum /= r.L.length;
  return gl > 30 && lum < 190 ? 'golden' : lum < 60 ? 'dark' : 'normal';
}

self.onmessage = e => {
  const m = e.data;
  if (m.type === 'reset') { target = pending = horizon = null; dets = []; hint = hintCandidate = ''; good = false; tmpl = tbox = null; return; }
  const img = new ImageData(new Uint8ClampedArray(m.buf), m.w, m.h);
  const t0 = performance.now();
  if (m.type === 'scan') {
    target = pending = null; dets = [];
    runDetection(img);
    const r = analyze(img, m.w, m.h, [.6, .52, .45, .39, .34]);
    tbox = { x: target.x, y: target.y, w: target.w, h: target.h };
    tmpl = makeTemplate(half(grayHalf(img)), tbox); lostCount = 0;
    postMessage({ type: 'scanned', buf: m.buf, box: tbox, label: describe(r, tbox, r.subj, img), light: lightWord(r), horizon }, [m.buf]);
    return;
  }
  if (m.type === 'track') {
    if (!tmpl) { postMessage({ type: 'tracked', buf: m.buf, lost: true }, [m.buf]); return; }
    const conf = trackFrame(img);
    // keep an eye on the horizon for the level line (cheap: every third frame)
    if (frameNo++ % 3 === 0) { const g = grayHalf(img), G = new Float32Array(g.g.length); const Lb = boxBlur(g.g, g.W, g.H, 1);
      for (let y = 1; y < g.H - 1; y++) for (let x = 1; x < g.W - 1; x++) { const i = y * g.W + x; G[i] = Math.hypot(Lb[i + 1] - Lb[i - 1], Lb[i + g.W] - Lb[i - g.W]); }
      const h = findHorizon(Lb, G, g.W, g.H); if (h) { horizon = horizon ? { y: horizon.y * .6 + h.y * .4, angle: horizon.angle * .6 + h.angle * .4, m: horizon.m * .6 + h.m * .4, c: horizon.c * .6 + h.c * .4 } : h; horizonMiss = 0; } else if (++horizonMiss > 6) horizon = null; }
    postMessage({ type: 'tracked', buf: m.buf, box: tbox, conf, lost: lostCount > 4, horizon, ms: Math.round(performance.now() - t0) }, [m.buf]);
    return;
  }
  postMessage({ type: 'noop', buf: m.buf }, [m.buf]);
};
