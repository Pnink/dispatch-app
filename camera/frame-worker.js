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

function analyze(full, FW, FH) {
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
  for (const s of [1, .9, .8, .7, .6]) {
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
  return subj;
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

self.onmessage = e => {
  const m = e.data;
  if (m.type === 'reset') { target = pending = horizon = null; dets = []; hint = hintCandidate = ''; good = false; return; }
  if (m.type !== 'frame') return;
  const key = m.ratio + '|' + m.zoom;
  if (key !== lastKey) { lastKey = key; target = pending = null; }
  const img = new ImageData(new Uint8ClampedArray(m.buf), m.w, m.h);
  const t0 = performance.now();
  if (frameNo++ % 3 === 0) runDetection(img);
  const subj = analyze(img, m.w, m.h);
  makeHint(subj, m.mirrored);
  postMessage({
    type: 'result', buf: m.buf, ms: Math.round(performance.now() - t0),
    box: { x: target.x, y: target.y, w: target.w, h: target.h }, horizon, good, hint,
    dets: dets.filter(d => d.miss < 2).map(d => ({ label: d.label, x: d.x, y: d.y, w: d.w, h: d.h }))
  }, [m.buf]);
};
