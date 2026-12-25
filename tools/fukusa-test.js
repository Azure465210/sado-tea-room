// Checks of the fukusa (41-fukusa.js): fold geometry, contacts, the vertical diagonal, the pad, layers, seeking, continuity,
// timing, plus the rig's bone lengths. Runs without a browser:   node tools/fukusa-test.js
// With a built page it also checks the real fingers on the cloth for both teachers (needs Playwright):
//   node tools/fukusa-test.js --browser dist/sado-tea-room.html
// (contacts, the drawn cloth's and the wrists' continuity at 60 fps, and every finger capsule against the cloth; all of it
// once with the cloth physics layer of 42-cloth.js on and once with it off, and a jump back to 8 s followed by play)
// The running times are printed and only fail on a gross excess, since other work on the machine counts too; on a quiet
// machine   node tools/fukusa-test.js --timing   holds them to their budgets.
const assert = require('node:assert/strict'),
  fs = require('node:fs'),
  vm = require('node:vm'),
  path = require('node:path'),
  { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const bi = process.argv.indexOf('--browser');
if (bi >= 0) return browser(process.argv[bi + 1]);
if (typeof gc !== 'function' && !process.env.FUKUSA_TEST_CHILD) {
  // the allocation check needs --expose-gc: run this file again with it
  const r = spawnSync(process.execPath, ['--expose-gc', __filename, ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, FUKUSA_TEST_CHILD: '1' } });
  process.exit(r.status);
}
const THREE = require('../vendor/three.min.js');
const O = { fukusa: new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()) };
const STEPS = [{}, {}, {}, {}];
const ctx = vm.createContext({ THREE, O, STEPS, KNL: [-0.1, 0.2, 0.24], performance, console, atob, ease: (t) => { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t); } });
vm.runInContext(fs.readFileSync(path.join(root, 'src/js/20-rig.js'), 'utf8') + ';globalThis.testRig=RIG;', ctx);
vm.runInContext(fs.readFileSync(path.join(root, 'src/js/41-fukusa.js'), 'utf8') + `
globalThis.F = { FUK_MESH, FST, FUK_GAP, FUK_DIAGONAL, FUK_A, FUK_B, FUK_FREE_CORNER, FUK_RIGHT_PINCH, FUK_LEFT_CLAMP, FUK_REGRIP, FUK_PINCH_PARTNER, FUK_HOLD_ANGLE, FUK_HOLD_PSI, FUK_PC, fukusaTarget, foldD, prepareFolds, fukusaPlan, settleFukusa, PLAN, FUK_SETTLE, fukusaFoldState };`, ctx);
const F = ctx.F,
  cloth = O.fukusa,
  pos = cloth.geometry.attributes.position,
  N = F.FUK_MESH.n,
  I = F.FUK_MESH.index;
const V = () => new THREE.Vector3();
const point = (m) => ctx.foldSilkPoint(m[0], m[1], V());
const world = (m) => point(m).applyQuaternion(cloth.quaternion).add(cloth.position);
const two = STEPS[2],
  three = STEPS[3];
function go(t, s = two) {
  cloth.position.set(0, 0.45, 0.28);
  cloth.quaternion.identity();
  ctx.updateFukusa(s, t);
  cloth.updateMatrix();
}
const vtx = (i, out = V()) => out.fromBufferAttribute(pos, i);
const results = [];
const TIMING = process.argv.includes('--timing');
const budget = (ms, quiet, gross) => ms <= (TIMING ? quiet : gross); // milliseconds a frame: the budget on a quiet machine, and the gross excess
const fails = new Map(); // FUKUSA_ALL=1 lists every failing check instead of stopping at the first
const ok = (cond, msg) => {
  if (cond) return;
  if (!process.env.FUKUSA_ALL) assert.ok(cond, msg);
  const k = msg.replace(/[-\d.]+/g, '#');
  if (!fails.has(k)) fails.set(k, { n: 0, first: msg });
  fails.get(k).n++;
};
process.on('exit', () => {
  if (fails.size) for (const [, f] of fails) console.log('FAIL ×' + f.n + ': ' + f.first);
});

// 1. isometry and area: every render edge keeps its material length (1 %, or 0.3 mm on the tiny edges beside a crease)
const edges = new Set();
for (let t = 0; t < I.length; t += 3)
  for (const [a, b] of [[I[t], I[t + 1]], [I[t + 1], I[t + 2]], [I[t + 2], I[t]]]) edges.add(a < b ? a * 65536 + b : b * 65536 + a);
const edgeList = [...edges].map((k) => [Math.floor(k / 65536), k % 65536]);
const MX = F.FUK_MESH.mx,
  MZ = F.FUK_MESH.mz;
const pa = V(),
  pb = V(),
  pc = V();
function area() {
  let A = 0;
  for (let t = 0; t < I.length; t += 3) {
    vtx(I[t], pa);
    vtx(I[t + 1], pb).sub(pa);
    vtx(I[t + 2], pc).sub(pa);
    A += pb.cross(pc).length() / 2;
  }
  return A;
}
let worstEdge = 0;
const uOf = (i) => MX[i] * (0.135 / F.FUK_DIAGONAL) + MZ[i] * (0.15 / F.FUK_DIAGONAL),
  vOf = (i) => MX[i] * (0.15 / F.FUK_DIAGONAL) - MZ[i] * (0.135 / F.FUK_DIAGONAL);
const CREASE_U = [0, F.FUK_DIAGONAL / 2, -F.FUK_DIAGONAL / 2, 0.15, -0.15, 0.075, -0.075],
  CREASE_V = [0, 0.100345, -0.100345, 0.0502, -0.0502, 0.1505, -0.1505];
const Q0 = new Float64Array(3),
  Q1 = new Float64Array(3);
for (const [t, s] of [[5], [11], [13.6], [15.7], [18.9], [21], [22.5], [23.6], [25.7], [27], [29], [31], [34.9], [36.5], [38], [40.5], [44], [47], [4.3, three], [7, three]]) {
  go(t, s || two);
  for (const [a, b] of edgeList) {
    // the mapping's length along the edge (8 pieces, so a coarse triangle over a round crease is not counted as stretch)
    const m = Math.hypot(MX[a] - MX[b], MZ[a] - MZ[b]);
    let d = 0;
    F.foldD(MX[a], MZ[a], Q0);
    for (let k = 1; k <= 8; k++) {
      F.foldD(MX[a] + ((MX[b] - MX[a]) * k) / 8, MZ[a] + ((MZ[b] - MZ[a]) * k) / 8, Q1);
      d += Math.hypot(Q1[0] - Q0[0], Q1[1] - Q0[1], Q1[2] - Q0[2]);
      Q0.set(Q1);
    }
    const err = Math.abs(d - m);
    // where two creases cross, the layers of the first are wrapped at different radii by the second: a real stack slips there
    // by up to π × its thickness; elsewhere the cloth must keep its length
    const nearCrease = (i) => (CREASE_U.some((c) => Math.abs(uOf(i) - c) < 0.004) && CREASE_V.some((c) => Math.abs(vOf(i) - c) < 0.004)) || (CREASE_V.some((c) => Math.abs(vOf(i) - c) < 0.01) && CREASE_U.some((c) => Math.abs(uOf(i) - c) < 0.045));
    const crossing = nearCrease(a) || nearCrease(b);
    if (!crossing) worstEdge = Math.max(worstEdge, err / Math.max(m, 0.03));
    // folding the whole 8-layer pad round the scoop (39.9–43) squeezes its folded edge by up to π × its thickness
    const clampZone = F.FST.ang[6] > 0 && (CREASE_U.some((c) => Math.abs(uOf(a) - c) < 0.015) || Math.abs(Math.abs(vOf(a)) - 0.0502) < 0.02 || Math.abs(Math.abs(vOf(a)) - 0.1505) < 0.02 || Math.abs(Math.abs(vOf(a)) - 0.100345) < 0.01);
    ok(err <= Math.max(0.01 * m, clampZone ? 0.004 : crossing ? 0.0015 : 0.0005), `edge length changed at ${t}s: ${(d * 1000).toFixed(2)} vs ${(m * 1000).toFixed(2)} mm (u ${uOf(a).toFixed(4)} v ${vOf(a).toFixed(4)})`);
  }
  const A = area();
  ok(Math.abs(A - 0.081) <= 0.081 * (F.FST.ang[6] > 0 ? 0.03 : 0.005), `area changed at ${t}s: ${A.toFixed(5)}`);
  ok([...pos.array].every(Number.isFinite), `finite at ${t}s`);
}
results.push('isometry (worst ' + (worstEdge * 100).toFixed(2) + ' %) and area');

// 2. contacts track the same material points
const near = (a, b, tol, msg) => ok(a.distanceTo(b) <= tol, msg + ` (${(a.distanceTo(b) * 1000).toFixed(3)} mm)`);
for (const t of [12.65, 13.5, 15.2, 16.9, 18.9, 20.3, 21.35, 22.5, 23.3]) {
  go(t);
  near(ctx.fukusaHandPoint('R', t, V()), world(F.FUK_RIGHT_PINCH), 1e-6, `right pinch at ${t}s`);
}
for (const t of [10.2, 11.6, 13.6, 15.7]) {
  go(t);
  near(ctx.fukusaHandPoint('L', t, V()), world(F.FUK_LEFT_CLAMP), 1e-6, `left clamp at ${t}s`);
}
go(17.55);
near(ctx.fukusaHandPoint('L', 17.55, V()), world(F.FUK_REGRIP), 1e-6, 'left regrip at 17.55s');
for (const t of [20.3, 21.35, 23.55, 25.7, 27.0]) {
  go(t);
  near(ctx.fukusaHandPoint('L', t, V()), world([0, 0]), 1e-6, `left thumb on the centre at ${t}s`);
}
go(17);
{
  const L = ctx.fukusaHandPoint('L', 17, V());
  let d = 9;
  const w = V();
  for (let i = 0; i < N; i++) d = Math.min(d, vtx(i, w).applyQuaternion(cloth.quaternion).add(cloth.position).distanceTo(L));
  ok(d > 0.04, `released left hand is ${(d * 100).toFixed(1)} cm from the cloth`);
}
results.push('pinch, clamp, regrip and thumb contacts');

// 3. the user's correction: right hand above at B, left hand below at A, the A–B diagonal vertical
const up = new THREE.Vector3(0, 1, 0);
let worstAngle = 0;
for (let t = 15.2; t <= 16.35 + 1e-9; t += 0.05) {
  go(t);
  const d = world(F.FUK_RIGHT_PINCH).sub(world(F.FUK_LEFT_CLAMP)),
    ab = world(F.FUK_B).sub(world(F.FUK_A));
  const a1 = (d.angleTo(up) * 180) / Math.PI,
    a2 = (ab.angleTo(up) * 180) / Math.PI;
  worstAngle = Math.max(worstAngle, a1, a2);
  ok(a1 <= 2 && a2 <= 2, `vertical hold at ${t.toFixed(2)}s: pins ${a1.toFixed(2)}°, A–B ${a2.toFixed(2)}°`);
  ok(d.y >= 0.3, `right hand ${(d.y * 100).toFixed(1)} cm above the left at ${t.toFixed(2)}s`);
}
for (let t = 16.35; t <= 19.55 + 1e-9; t += 0.05) {
  go(t);
  const ab = world(F.FUK_B).sub(world(F.FUK_A));
  ok((ab.angleTo(up) * 180) / Math.PI <= 10, `hanging from B at ${t.toFixed(2)}s`);
}
go(15.7);
{
  const A = world(F.FUK_A),
    B = world(F.FUK_B),
    C = world(F.FUK_FREE_CORNER);
  const ab = V().subVectors(B, A).normalize(),
    ac = V().subVectors(C, A);
  const off = ac.clone().addScaledVector(ab, -ac.dot(ab));
  off.y = 0;
  ok(off.length() >= 0.12, `free corner ${(off.length() * 100).toFixed(1)} cm from the diagonal`);
  // the cloth seen face-on (along its normal) is the flat triangle
  const n = new THREE.Vector3(Math.cos(F.FUK_HOLD_PSI), 0, Math.sin(F.FUK_HOLD_PSI)),
    e1 = up.clone(),
    e2 = new THREE.Vector3().crossVectors(n, e1);
  const pts = [];
  const w = V();
  for (let i = 0; i < N; i++) {
    vtx(i, w).applyQuaternion(cloth.quaternion).add(cloth.position);
    pts.push([w.dot(e1), w.dot(e2)]);
  }
  const hull = convexHull(pts);
  let A2 = 0;
  for (let i = 0; i < hull.length; i++) {
    const p = hull[i],
      q = hull[(i + 1) % hull.length];
    A2 += p[0] * q[1] - q[0] * p[1];
  }
  A2 = Math.abs(A2) / 2;
  ok(Math.abs(A2 - 0.0405) <= 0.0405 * 0.15, `hanging triangle area ${A2.toFixed(4)} vs 0.0405`);
}
results.push(`vertical diagonal (worst ${worstAngle.toFixed(2)}°), hang from B, the triangle`);

// 4. the corners meet over the thumb
go(23.55);
// B lies on A with the stack between them (3 mm of layers)
near(world(F.FUK_A), world(F.FUK_B), 0.0035, 'B on A at 23.55s');
near(world(F.FUK_RIGHT_PINCH), world(F.FUK_PINCH_PARTNER), 0.0035, 'pinch over its partner at 23.55s');
results.push('B lands on A');

// 5. the pad and the obi packet (measured in the cloth's own D-frame)
const P3 = new Float64Array(3);
function dBox(s, t) {
  go(t, s);
  const lo = [9, 9, 9],
    hi = [-9, -9, -9];
  for (let i = 0; i < N; i++) {
    F.foldD(MX[i], MZ[i], P3);
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], P3[k]);
      hi[k] = Math.max(hi[k], P3[k]);
    }
  }
  return { lo, hi, size: hi.map((h, k) => h - lo[k]) };
}
function fill(box) {
  // projected area / bounding box, on a 2 mm raster of the triangles (in the D-frame's a, b)
  const g = 0.002,
    nx = Math.ceil(box.size[0] / g),
    ny = Math.ceil(box.size[1] / g),
    hit = new Uint8Array(nx * ny);
  const P = [];
  for (let i = 0; i < N; i++) P.push(Array.from(F.foldD(MX[i], MZ[i], new Float64Array(3))));
  for (let t = 0; t < I.length; t += 3) {
    const a = P[I[t]],
      b = P[I[t + 1]],
      c = P[I[t + 2]];
    const x0 = Math.max(0, Math.floor((Math.min(a[0], b[0], c[0]) - box.lo[0]) / g)),
      x1 = Math.min(nx - 1, Math.floor((Math.max(a[0], b[0], c[0]) - box.lo[0]) / g)),
      y0 = Math.max(0, Math.floor((Math.min(a[1], b[1], c[1]) - box.lo[1]) / g)),
      y1 = Math.min(ny - 1, Math.floor((Math.max(a[1], b[1], c[1]) - box.lo[1]) / g));
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++) {
        const px = box.lo[0] + (x + 0.5) * g,
          py = box.lo[1] + (y + 0.5) * g;
        const d1 = (b[0] - a[0]) * (py - a[1]) - (b[1] - a[1]) * (px - a[0]),
          d2 = (c[0] - b[0]) * (py - b[1]) - (c[1] - b[1]) * (px - b[0]),
          d3 = (a[0] - c[0]) * (py - c[1]) - (a[1] - c[1]) * (px - c[0]);
        if ((d1 >= 0 && d2 >= 0 && d3 >= 0) || (d1 <= 0 && d2 <= 0 && d3 <= 0)) hit[x * ny + y] = 1;
      }
  }
  let n = 0;
  for (const h of hit) n += h;
  return n / hit.length;
}
for (const t of [27.0, 29.0, 39.1]) {
  const b = dBox(two, t);
  ok(Math.abs(b.size[0] - 0.1009) <= 0.006 && Math.abs(b.size[1] - 0.1003) <= 0.006, `pad footprint at ${t}s: ${(b.size[0] * 100).toFixed(2)} × ${(b.size[1] * 100).toFixed(2)} cm`);
  // the stack's thickness in the middle of the pad (the half crease may still be wrapped round the thumb)
  const cx = (b.lo[0] + b.hi[0]) / 2,
    cy = (b.lo[1] + b.hi[1]) / 2;
  let c0 = 9,
    c1 = -9;
  for (let i = 0; i < N; i++) {
    F.foldD(MX[i], MZ[i], P3);
    if (Math.abs(P3[0] - cx) < 0.015 && Math.abs(P3[1] - cy) < 0.015) {
      c0 = Math.min(c0, P3[2]);
      c1 = Math.max(c1, P3[2]);
    }
  }
  ok(c1 - c0 >= 0.004 && c1 - c0 <= 0.01, `pad thickness at ${t}s: ${((c1 - c0) * 1000).toFixed(1)} mm`);
  const fr = fill(b);
  ok(fr > 0.9, `pad fill ratio at ${t}s: ${fr.toFixed(3)}`);
}
{
  const b = dBox(two, 5); // women: the packet over the obi's top edge
  // the visible part, from the obi edge (P_L) down
  ok(Math.abs(b.size[1] - 0.1003) <= 0.008, `obi packet width ${(b.size[1] * 100).toFixed(1)} cm`);
  F.foldD(F.FUK_LEFT_CLAMP[0], F.FUK_LEFT_CLAMP[1], P3);
  ok(Math.abs(b.hi[0] - P3[0] - 0.15) <= 0.008, `obi packet hangs ${((b.hi[0] - P3[0]) * 100).toFixed(1)} cm below the obi edge`);
  vm.runInContext('fukusaLowerObi = true', ctx);
  const m = dBox(two, 5);
  vm.runInContext('fukusaLowerObi = false', ctx);
  ok(Math.abs(m.size[1] - 0.1003) <= 0.008, `men's packet width ${(m.size[1] * 100).toFixed(1)} cm`);
  ok(m.size[0] >= 0.15 && m.size[0] <= 0.208, `men's packet length ${(m.size[0] * 100).toFixed(1)} cm`);
}
results.push('pad 10 × 10 cm, about 8 mm, filled; obi packets');

// 6. no layer interpenetration: rays along the stack normal through a 1 cm grid, and the same layer order 1/60 s later
function stackHits(t, from) {
  go(t);
  const P = [];
  for (let i = 0; i < N; i++) P.push(from ? from(i) : Array.from(F.foldD(MX[i], MZ[i], new Float64Array(3))));
  const out = new Map();
  let minGap = 9;
  const hinges = [];
  for (let k = 0; k < 7; k++) if (F.FST.th[k] > 1e-6) hinges.push([[1, 1, 0, 0, 0, 1, 1][k], [0, 0.100345, 0, -F.FUK_DIAGONAL / 2, -0.15, -0.075, 0.0502][k]]);
  for (let x = -0.2; x <= 0.2; x += 0.01)
    for (let y = -0.2; y <= 0.2; y += 0.01) {
      if (hinges.some(([ax, h]) => Math.abs((ax ? y : x) - h) < 0.008)) continue;
      const hits = [];
      for (let k = 0; k < I.length; k += 3) {
        const a = P[I[k]],
          b = P[I[k + 1]],
          c = P[I[k + 2]];
        const den = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
        if (Math.abs(den) < 1e-14) continue;
        const l1 = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / den,
          l2 = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / den,
          l3 = 1 - l1 - l2;
        if (l1 < -1e-9 || l2 < -1e-9 || l3 < -1e-9) continue;
        // skip the rounded crease bands (their surface is not across the ray)
        const nz = Math.abs(((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / Math.hypot(...cross(sub(b, a), sub(c, a))));
        if (nz < 0.985) continue; // only the flat (stacked) parts: an open flap or a round crease is not a layer spacing
        // the material region of the hit: which side of each crease line the triangle's centroid lies on
        const mu = (FUKu(I[k]) + FUKu(I[k + 1]) + FUKu(I[k + 2])) / 3,
          mv = (FUKv(I[k]) + FUKv(I[k + 1]) + FUKv(I[k + 2])) / 3;
        hits.push([l1 * a[2] + l2 * b[2] + l3 * c[2], region(mu, mv)]);
      }
      hits.sort((p, q) => p[0] - q[0]);
      const uniq = [];
      for (const h of hits) if (!uniq.length || h[0] - uniq[uniq.length - 1][0] > 1e-7 || h[1] !== uniq[uniq.length - 1][1]) uniq.push(h);
      for (let i = 1; i < uniq.length; i++) if (uniq[i][1] !== uniq[i - 1][1]) minGap = Math.min(minGap, uniq[i][0] - uniq[i - 1][0]);
      out.set(x.toFixed(2) + ',' + y.toFixed(2), uniq.map((h) => h[1]).join('/'));
    }
  return { minGap, order: out };
}
const FUKu = (i) => MX[i] * (0.135 / F.FUK_DIAGONAL) + MZ[i] * (0.15 / F.FUK_DIAGONAL),
  FUKv = (i) => MX[i] * (0.15 / F.FUK_DIAGONAL) - MZ[i] * (0.135 / F.FUK_DIAGONAL);
// the material region of a triangle: which side of every crease that is folded now
const region = (u, v) => {
  const A = F.FST.ang;
  return (A[2] ? (u > 0 ? 1 : 0) : 0) + (v > 0 ? 2 : 0) + (A[1] && Math.abs(v) > 0.100345 ? 4 : 0) + (A[3] && Math.abs(u) > F.FUK_DIAGONAL / 2 ? 8 : 0) + (A[6] && Math.abs(v) > 0.0502 && Math.abs(v) < 0.1505 ? 16 : 0) + (A[4] && Math.abs(u) > 0.15 ? 32 : 0) + (A[5] && Math.abs(u) > 0.075 ? 64 : 0);
};
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
for (const t of [19.6, 23.6, 26.6, 29, 31.5, 39.1, 40.5]) {
  const h0 = stackHits(t),
    h1 = stackHits(t + 1 / 60);
  ok(h0.minGap >= 0.45 * F.FUK_GAP, `layers ${(h0.minGap * 1000).toFixed(3)} mm apart at ${t}s`);
  let same = true;
  for (const [k, v] of h0.order) if (h1.order.get(k) !== v && v.split('/').length === (h1.order.get(k) || '').split('/').length) same = false;
  ok(same, `layer order changes between ${t}s and ${t + 1 / 60}s`);
}
results.push('layers stay apart and in order');

// 7. crisp creases: the innermost rounded band of a pressed crease is at most 6 mm wide; no folded-over shading spikes
go(29);
for (let k = 0; k < 4; k++) ok(Math.PI * F.FST.r0[k] <= 0.0065, `crease ${k} band ${(Math.PI * F.FST.r0[k] * 1000).toFixed(1)} mm`);
{
  const nrm = [];
  for (let t = 0; t < I.length; t += 3) {
    vtx(I[t], pa);
    vtx(I[t + 1], pb).sub(pa);
    vtx(I[t + 2], pc).sub(pa);
    nrm.push(pb.clone().cross(pc).normalize());
  }
  const byEdge = new Map();
  for (let t = 0, f = 0; t < I.length; t += 3, f++)
    for (const [a, b] of [[I[t], I[t + 1]], [I[t + 1], I[t + 2]], [I[t + 2], I[t]]]) {
      const key = a < b ? a * 65536 + b : b * 65536 + a;
      if (byEdge.has(key)) {
        const g = byEdge.get(key);
        const atCrossing = (i) => CREASE_U.some((c) => Math.abs(uOf(i) - c) < 0.008) && CREASE_V.some((c) => Math.abs(vOf(i) - c) < 0.003);
        if (atCrossing(a) && atCrossing(b)) continue; // the corner where two creases cross
        const ang = (Math.acos(Math.max(-1, Math.min(1, nrm[f].dot(nrm[g])))) * 180) / Math.PI;
        if (ang > 100 && process.env.FUKUSA_ALL) console.log('  njump', ang.toFixed(0), uOf(a).toFixed(4), vOf(a).toFixed(4), uOf(b).toFixed(4), vOf(b).toFixed(4));
        ok(ang <= 100, `normal jump ${ang.toFixed(0)}° across an edge of the pad`);
      } else byEdge.set(key, f);
    }
}
results.push('crisp creases');

// 8. determinism and reverse seeks
function snapshot(t) {
  go(t);
  return Float32Array.from(pos.array);
}
const fresh = {};
for (const t of [15.7, 22.15, 25.7, 36, 41.2]) fresh[t] = snapshot(t);
for (const t of [27, 12, 23, 18, 29, 40, 0, 14, 19, 22.15, 25.7, 36, 34.4, 41.2, 44.5, 15.7]) {
  const a = snapshot(t);
  if (fresh[t]) ok(a.every((v, i) => v === fresh[t][i]), `seek to ${t}s gives a different cloth`);
  ok(a.every(Number.isFinite), `finite after seeking to ${t}s`);
}
results.push('seeking is bit-exact');

// 9. continuity: no vertex jumps more than 1.5 cm in 1/60 s (world, inside the handling windows; shape everywhere)
const prev = new Float32Array(N * 3),
  cur = new Float32Array(N * 3);
function sampleWorld(t, out) {
  go(t);
  const w = V();
  for (let i = 0; i < N; i++) {
    vtx(i, w);
    if (ctx.fukusaHandlingNow()) w.applyQuaternion(cloth.quaternion).add(cloth.position);
    out[3 * i] = w.x;
    out[3 * i + 1] = w.y;
    out[3 * i + 2] = w.z;
  }
  return ctx.fukusaHandlingNow();
}
vm.runInContext('globalThis.fukusaHandlingNow = () => fukusaHandling', ctx);
const dense = [9.5, 10.2, 12.65, 14.55, 15.2, 20.3, 23.55, 26.55, 27.95, 29.0, 33.6, 34.2, 39.1, 43.3, 45.2];
const times = [];
for (let t = 9.4; t <= 46.3; t += 1 / 60) times.push(t);
for (const d of dense) for (let k = -12; k <= 12; k++) times.push(d + k / 240);
times.sort((a, b) => a - b);
let worstStep = 0,
  worstAt = 0,
  worstFast = 0;
for (let i = 0; i < times.length; i++) {
  const t = times[i];
  const h0 = sampleWorld(t, prev);
  const h1 = sampleWorld(t + 1 / 60, cur);
  if (h0 !== h1) continue; // the hand-over to the tracks: the browser part checks the drawn cloth's continuity across it
  let m = 0;
  for (let k = 0; k < N; k++) m = Math.max(m, Math.hypot(cur[3 * k] - prev[3 * k], cur[3 * k + 1] - prev[3 * k + 1], cur[3 * k + 2] - prev[3 * k + 2]));
  if (t >= 33.55 && t < 39.1) worstFast = Math.max(worstFast, m); // the second folding replays the first about 2.9× faster
  else if (m > worstStep) {
    worstStep = m;
    worstAt = t;
  }
  if (m > 0.015 && process.env.FUKUSA_ALL) console.log('  jump', (m * 100).toFixed(2), 'cm at', t.toFixed(3));
  i += 3; // every fourth sample is enough between the dense points
}
ok(worstStep <= 0.015, `vertex jumps ${(worstStep * 100).toFixed(2)} cm in 1/60 s at ${worstAt.toFixed(3)}s`);
ok(worstFast <= 0.025, `vertex jumps ${(worstFast * 100).toFixed(2)} cm in 1/60 s in the second folding`);
results.push(`continuity (worst ${(worstStep * 100).toFixed(2)} cm per 1/60 s; ${(worstFast * 100).toFixed(2)} cm in the faster second folding)`);

// 10. hang sanity: released at the bottom, the cloth hangs nearly under its pin
go(16.9);
{
  // area-weighted centre of mass of the triangles
  const c = V(),
    w = V();
  let A = 0;
  for (let t = 0; t < I.length; t += 3) {
    vtx(I[t], pa);
    vtx(I[t + 1], pb);
    vtx(I[t + 2], pc);
    const a = w.subVectors(pb, pa).cross(V().subVectors(pc, pa)).length() / 2;
    A += a;
    c.addScaledVector(pa.add(pb).add(pc), a / 3);
  }
  c.multiplyScalar(1 / A).applyQuaternion(cloth.quaternion).add(cloth.position);
  const pin = world(F.FUK_RIGHT_PINCH);
  ok(Math.hypot(c.x - pin.x, c.z - pin.z) <= 0.02, `centre of mass ${(Math.hypot(c.x - pin.x, c.z - pin.z) * 100).toFixed(1)} cm from the pin`);
}
results.push('hangs under its pin');

// 11. the rig: bone lengths; the raised right forearm stays near level only as asked (level ≤ 0.3)
const pose = { legs: 0, torso: [0, 0, 0], snap: true, L: { grip: new THREE.Vector3(0.19, 0.635, 0.37) }, R: { grip: new THREE.Vector3(-0.19, 0.635, 0.37) } };
const rig = ctx.testRig;
rig.solve(pose);
for (const arm of Object.values(rig.S.arms)) {
  ok(Math.abs(arm.shoulder.distanceTo(arm.elbow) - 0.29) < 0.00001, 'upper arm length');
  ok(Math.abs(arm.elbow.distanceTo(arm.wrist) - 0.232) < 0.00001, 'forearm length');
}
for (let t = 12.65; t <= 23.55; t += 0.1) {
  go(t);
  const P = F.fukusaPlan('R', t);
  ok(P.level <= 0.3, `right level ${P.level} at ${t.toFixed(2)}s`);
}
results.push('rig bone lengths, right level ≤ 0.3');

// 12. performance and allocations of the settle (synthetic hands near the cloth)
ctx.F2 = F;
function fakeS(t) {
  const S = { arms: {} };
  for (const side of [1, -1]) {
    const key = side > 0 ? 'L' : 'R',
      P = ctx.F2.fukusaPlan(key, t);
    const g = new THREE.Vector3(P.aim.x * -1, P.aim.y, P.aim.z + 0.17);
    S.arms[side] = { side, wrist: g.clone().add(new THREE.Vector3(0, 0, -0.1)), elbow: g.clone().add(new THREE.Vector3(0, -0.1, -0.3)), fwd: new THREE.Vector3(0, 0, 1), up: new THREE.Vector3(0, 1, 0), curl: 0.4, fingers: null, thumb: 0.4, pinch: null };
  }
  return S;
}
const perf = {};
for (const t of [15.7, 25.7]) {
  go(t);
  const S = fakeS(t);
  const settle = () => {
    ctx.F2.fukusaPlan('L', t);
    ctx.F2.fukusaPlan('R', t);
    ctx.F2.settleFukusa(S, 1 / 60, false);
  };
  for (let k = 0; k < 300; k++) settle();
  gc();
  const h0 = process.memoryUsage().heapUsed;
  let ms = Infinity; // the best of five batches: other work on the machine is not the settle's cost
  for (let rep = 0; rep < 5; rep++) {
    const t0 = performance.now();
    for (let k = 0; k < 200; k++) settle();
    ms = Math.min(ms, (performance.now() - t0) / 200);
  }
  gc();
  const dh = process.memoryUsage().heapUsed - h0; // what stays allocated
  perf[t] = { ms, dh };
  ok(budget(ms, 2, 6), `settle takes ${ms.toFixed(3)} ms at ${t}s`);
  ok(dh < 64 * 1024, `settle allocates ${(dh / 1024).toFixed(1)} KB per 1000 calls at ${t}s`);
  ok([...pos.array].every(Number.isFinite), 'settled cloth is finite');
}
{
  // the settle is deterministic too
  go(25.7);
  const S = fakeS(25.7);
  ctx.F2.fukusaPlan('L', 25.7);
  ctx.F2.fukusaPlan('R', 25.7);
  ctx.F2.settleFukusa(S, 0, true);
  const a = Float32Array.from(pos.array);
  go(12);
  go(25.7);
  ctx.F2.fukusaPlan('L', 25.7);
  ctx.F2.fukusaPlan('R', 25.7);
  ctx.F2.settleFukusa(S, 0, true);
  ok(a.every((v, i) => v === pos.array[i]), 'settle is not deterministic');
}
{
  // the target rebuild alone
  const t0 = performance.now();
  for (let k = 0; k < 200; k++) go(15.7 + (k % 2) * 0.01);
  perf.target = (performance.now() - t0) / 200;
}
results.push(`settle ${perf[15.7].ms.toFixed(3)} / ${perf[25.7].ms.toFixed(3)} ms, target rebuild ${perf.target.toFixed(3)} ms, ${(perf[15.7].dh / 1024).toFixed(1)} KB per 1000 settles`);

// 15. the cloth layer (42-cloth.js): the baked cloth physics played back on top of the fold chain
{
  const file = path.join(root, 'src/data/fukusa-cloth.json');
  ok(fs.existsSync(file), 'src/data/fukusa-cloth.json is missing: run node tools/cloth/bake.js');
  const text = fs.readFileSync(file, 'utf8');
  // as the build does it: the track's text in place of the token
  vm.runInContext(fs.readFileSync(path.join(root, 'src/js/42-cloth.js'), 'utf8').replace('/*@TEXT:src/data/fukusa-cloth.json@*/', () => JSON.stringify(text)) + ';globalThis.CL = { CLOTH, clothBase, target: () => fukusaTarget, clockIn: FUK_CLOCK_IN, stroke: FUK_STROKE_0, hook: FUK_CURL_Q, place: FK.PL2, positions: fukusaPositions, normals: fukusaNormals, PC: FUK_PC };', ctx);
  const CL = ctx.CL,
    st = CL.CLOTH.tool.stats();
  ok(st.track && st.on, 'the cloth track does not load: ' + st.why);
  const [w0, w1] = st.window;
  ok(Math.abs(w0 - 12.9) < 1e-9 && w1 <= 26.55 + 1e-9, `the cloth layer's window is ${w0}–${w1} s`);
  ok(text.length <= 250 * 1024, `the cloth track is ${(text.length / 1024).toFixed(0)} KB`);
  // a track made from another choreography is refused, with words that say what to do: the cloth's place, the first
  // folding's timing, a hand's plan; the second folding's clock is not the track's business
  const stale = (what, change, back, refused) => {
    change();
    const d = CL.CLOTH.decode(text);
    back();
    ok(refused ? !d.track && /re-bake/.test(d.why) : d.track, `${what}: the cloth track is ${d.track ? 'accepted' : 'refused: ' + d.why}`);
  };
  const state = ctx.firstFoldState;
  stale('the hold 5 mm higher', () => (CL.place.y += 0.005), () => (CL.place.y -= 0.005), true);
  stale('the first folding 0.05 s later', () => (ctx.firstFoldState = (t, sign, A) => state(t - 0.05, sign, A)), () => (ctx.firstFoldState = state), true);
  stale('the index stroke 3 cm further', () => (CL.stroke[0] += 0.03), () => (CL.stroke[0] -= 0.03), true);
  stale('the second folding 0.05 s later', () => (CL.clockIn[4] += 0.05), () => (CL.clockIn[4] -= 0.05), false);
  // a damaged file never stops the page: it gets the plain fold chain and a reason
  const damage = {
    'an empty file': () => '',
    'half a file': () => text.slice(0, text.length / 2),
    'coefficients cut to an odd length': (J) => (J.coef = J.coef.slice(0, -8) + 'AAA='),
    'an invalid character': (J) => (J.basis = '!' + J.basis.slice(1)),
    'no modes': (J) => delete J.basis,
    'no scale': (J) => delete J.scale,
    'a scale that is no number': (J) => (J.scale[3] = 'x'),
    'no lattice heights': (J) => delete J.grid.y,
    'no lattice step': (J) => delete J.grid.hx,
    'no start': (J) => delete J.t0,
    'a node outside the lattice': (J) => (J.grid.nx = 3),
    'no fingerprint': (J) => delete J.fingerprint,
  };
  for (const [what, f] of Object.entries(damage)) {
    const J = JSON.parse(text),
      r = f(J);
    let d = null;
    try {
      d = CL.CLOTH.decode(/file/.test(what) ? r : JSON.stringify(J));
    } catch (e) {
      ok(false, `a track with ${what} stops the page: ${e.message}`);
    }
    ok(!d || (!d.track && d.why), `a track with ${what} is accepted`);
  }
  ok(CL.CLOTH.decode(text).track, 'the cloth track does not load again after these checks');
  // the layer's shape at t (mesh-local): the fold chain's own array outside the window
  const layer = (t) => {
    go(t);
    return CL.clothBase(CL.target(), t);
  };
  for (const t of [9.6, 12, 12.9, w1, 27, 29, 33.7, 36, 39, 41]) ok(layer(t) === CL.target(), `the cloth layer changes the cloth at ${t}s, outside its window`);
  ok(layer(w0 + 1 / 120) !== CL.target() && layer(w1 - 1 / 120) !== CL.target(), 'the cloth layer is off at the ends of its window');
  // the same moment gives the same bits, whatever was shown before
  const first = {},
    probe = [13.1, 15.7, 16.35, 19.2, 22.15, 24, 25.7, 26.5];
  for (const t of probe) first[t] = Float32Array.from(layer(t));
  for (const t of [26.5, 8, 22.15, 13.1, 40, 25.7, 15.7, 30, 16.35, 24, 12, 19.2]) {
    const a = layer(t);
    if (first[t]) ok(a.every((v, i) => v === first[t][i]), `the cloth layer differs after seeking to ${t}s`);
    ok(a.every(Number.isFinite), `the cloth layer is not finite at ${t}s`);
  }
  // cap, continuity and the ends, frame by frame at 60 fps
  const prevL = new Float32Array(N * 3),
    prevT = new Float32Array(N * 3),
    prevD = new Float32Array(N * 3),
    q = new THREE.Quaternion(),
    w = V();
  let big = 0,
    bigAt = 0,
    mean = 0,
    frames = 0,
    step = 0,
    stepAt = 0,
    stepChain = 0,
    dD = 0,
    dDAt = 0,
    havePrev = false,
    endMax = 0;
  for (let t = w0 - 2 / 60; t <= w1 + 2 / 60 + 1e-9; t += 1 / 60) {
    const L = layer(t),
      T = CL.target();
    q.copy(cloth.quaternion);
    let sum = 0;
    for (let i = 0; i < N; i++) {
      const o = 3 * i,
        dx = L[o] - T[o],
        dy = L[o + 1] - T[o + 1],
        dz = L[o + 2] - T[o + 2],
        d = Math.hypot(dx, dy, dz);
      sum += d;
      if (d > big) (big = d), (bigAt = t);
      if (t < w0 + 0.02 || t > w1 - 0.02) endMax = Math.max(endMax, d);
      // the drawn place of the vertex in the room, with and without the layer, and the layer's own change
      w.set(L[o], L[o + 1], L[o + 2]).applyQuaternion(q).add(cloth.position);
      const lx = w.x,
        ly = w.y,
        lz = w.z;
      w.set(T[o], T[o + 1], T[o + 2]).applyQuaternion(q).add(cloth.position);
      const tx = w.x,
        ty = w.y,
        tz = w.z;
      w.set(dx, dy, dz).applyQuaternion(q);
      if (havePrev) {
        const m = Math.hypot(lx - prevL[o], ly - prevL[o + 1], lz - prevL[o + 2]);
        if (m > step) (step = m), (stepAt = t);
        stepChain = Math.max(stepChain, Math.hypot(tx - prevT[o], ty - prevT[o + 1], tz - prevT[o + 2]));
        const c = Math.hypot(w.x - prevD[o], w.y - prevD[o + 1], w.z - prevD[o + 2]);
        if (c > dD) (dD = c), (dDAt = t);
      }
      prevL[o] = lx;
      prevL[o + 1] = ly;
      prevL[o + 2] = lz;
      prevT[o] = tx;
      prevT[o + 1] = ty;
      prevT[o + 2] = tz;
      prevD[o] = w.x;
      prevD[o + 1] = w.y;
      prevD[o + 2] = w.z;
    }
    havePrev = true;
    mean += sum / N;
    frames++;
  }
  ok(big <= 0.041, `the cloth layer moves a vertex ${(big * 100).toFixed(2)} cm from the fold chain at ${bigAt.toFixed(2)}s (cap 4 cm)`);
  ok(big >= 0.005, `the cloth layer does next to nothing (largest displacement ${(big * 1000).toFixed(1)} mm)`);
  ok(endMax <= 0.0006, `the cloth layer starts or ends with a step of ${(endMax * 1000).toFixed(2)} mm`);
  ok(step <= Math.max(0.015, stepChain + 0.001), `with the cloth layer a vertex jumps ${(step * 100).toFixed(2)} cm in 1/60 s at ${stepAt.toFixed(3)}s`);
  ok(dD <= 0.006, `the cloth layer's displacement changes by ${(dD * 1000).toFixed(1)} mm in 1/60 s at ${dDAt.toFixed(3)}s`);
  // the right way and by the right amount: the end that reaches past the left palm hangs about 3 cm lower in the room, and
  // while nothing holds it up it neither bobs nor lifts itself
  const cornerA = edgeList.flat().reduce((a, i) => (Math.hypot(MX[i] - F.FUK_A[0], MZ[i] - F.FUK_A[1]) < Math.hypot(MX[a] - F.FUK_A[0], MZ[a] - F.FUK_A[1]) ? i : a), 0);
  const heights = (t) => {
    const L = layer(t),
      T = CL.target(),
      y = (A) => w.set(A[3 * cornerA], A[3 * cornerA + 1], A[3 * cornerA + 2]).applyQuaternion(cloth.quaternion).y + cloth.position.y;
    return [t, y(T), y(L)];
  };
  const droop = [21.6, 24.2].map((t) => {
    const [, plain, hanging] = heights(t);
    return plain - hanging;
  });
  for (const d of droop) ok(d >= 0.025 && d <= 0.04, `the loose end hangs ${(d * 1000).toFixed(1)} mm lower with the cloth layer (25 to 40 mm expected)`);
  const hang = [];
  for (let k = Math.round(21.3 * 60); k <= 25.4 * 60; k++) hang.push(heights(k / 60));
  const end = require('./cloth/lib.js').hangingEnd(hang);
  ok(end.dip <= 0.002, `the droop of the loose end shrinks and grows again by ${(end.dip * 1000).toFixed(1)} mm at ${end.dipAt.toFixed(2)}s`);
  ok(end.rise <= 0.005, `the loose end lifts itself by ${(end.rise * 1000).toFixed(1)} mm in 0.1 s at ${end.riseAt.toFixed(2)}s`);
  for (const c of end.climbs) ok(c.climb <= c.limit, `the loose end climbs by ${(c.climb * 1000).toFixed(1)} mm by itself until ${c.at.toFixed(2)}s (limit ${c.limit * 1000})`);
  // ... but where the index hooks the end, the cloth is where the hand plan expects it by the time the finger is there
  {
    const Q = edgeList.flat().reduce((a, i) => (Math.hypot(MX[i] - CL.hook[0], MZ[i] - CL.hook[1]) < Math.hypot(MX[a] - CL.hook[0], MZ[a] - CL.hook[1]) ? i : a), 0);
    let away = 0,
      at = 0;
    for (let k = Math.round(24.95 * 60); k <= 26 * 60; k++) {
      const L = layer(k / 60),
        T = CL.target(),
        d = Math.hypot(L[3 * Q] - T[3 * Q], L[3 * Q + 1] - T[3 * Q + 1], L[3 * Q + 2] - T[3 * Q + 2]);
      if (d > away) (away = d), (at = k / 60);
    }
    ok(away <= 0.004, `the cloth layer draws the end ${(away * 1000).toFixed(1)} mm away from the index that hooks it, at ${at.toFixed(2)}s`);
  }
  // the drawn cloth is the layer's at that very moment (with the hands away from it), and so is its shading
  const away = { arms: {} };
  for (const side of [1, -1]) away.arms[side] = { side, wrist: V().set(side, 2, 1), elbow: V().set(side, 2, 0.7), fwd: V().set(0, 0, 1), up: V().set(0, 1, 0), curl: 0.4, fingers: null, thumb: 0.4, pinch: null };
  const drawn = new THREE.BufferGeometry().setIndex(Array.from(I));
  for (const t of [15.7, 21.6, 24.2, 27.5]) {
    const want = Float32Array.from(layer(t)),
      plain = Float32Array.from(CL.target());
    go(t);
    for (const k of ['L', 'R']) F.PLAN[k].w = 0;
    F.settleFukusa(away, 1 / 60, false);
    const got = CL.positions.array;
    let off = 0,
      shown = 0;
    for (let i = 0; i < 3 * N; i += 3) {
      off = Math.max(off, Math.hypot(got[i] - want[i], got[i + 1] - want[i + 1], got[i + 2] - want[i + 2]));
      shown = Math.max(shown, Math.hypot(got[i] - plain[i], got[i + 1] - plain[i + 1], got[i + 2] - plain[i + 2]));
    }
    ok(off < 1e-6, `the drawn cloth is ${(off * 1000).toFixed(2)} mm from the cloth layer's at ${t}s`);
    ok(t > w1 ? shown === 0 : shown > 0.003, `the drawn cloth is ${(shown * 1000).toFixed(2)} mm from the plain fold chain at ${t}s`);
    drawn.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(got), 3));
    drawn.computeVertexNormals();
    const nr = CL.normals.array,
      nw = drawn.attributes.normal.array;
    let tilt = 0;
    for (let i = 0; i < 3 * N; i++) tilt = Math.max(tilt, Math.abs(nr[i] - nw[i]));
    ok(tilt < 1e-3, `the drawn cloth's normals are not those of its surface at ${t}s (${tilt.toFixed(3)})`);
  }
  // between two frames of the track the layer moves on evenly (a screen need not run at 60 frames a second)
  {
    let last = null,
      most = 0;
    for (let k = 0; k <= 96; k++) {
      const t = 23.8 + k / 960,
        d = heights(t);
      if (last !== null) most = Math.max(most, Math.abs(d[1] - d[2] - last));
      last = d[1] - d[2];
    }
    ok(most > 1e-5 && most < 0.0007, `between two frames of the track the cloth layer moves ${(most * 1000).toFixed(2)} mm in 1/960 s`);
  }
  // layers: along the stack normal the layer keeps the fold chain's order of layers, and they stay apart
  const PC = CL.PC;
  let rays = 0;
  for (const t of [15.7, 19.3, 19.6, 21, 22.15, 23.6, 24, 25.2, 26]) {
    const h0 = stackHits(t);
    const L = Float32Array.from(layer(t));
    const h1 = stackHits(t, (i) => [L[3 * i] + PC[0], L[3 * i + 2] + PC[1], PC[2] - L[3 * i + 1]]);
    // every two layers a ray meets in the fold chain, it meets in the same order with the cloth layer (a ray near a
    // region's edge can meet a neighbouring region instead: the layer moves the cloth sideways too)
    let same = true;
    for (const [k, v] of h0.order) {
      const a = v.split('/'),
        u = (h1.order.get(k) || '').split('/');
      if (a.length < 2) continue;
      rays++;
      for (let i = 0; i < a.length; i++)
        for (let j = i + 1; j < a.length; j++) {
          const pi = u.indexOf(a[i]),
            pj = u.indexOf(a[j]);
          if (pi >= 0 && pj >= 0 && pi > pj) same = false;
        }
    }
    ok(same, `the cloth layer changes the order of the layers at ${t}s`);
    ok(h1.minGap >= Math.min(h0.minGap, 0.45 * F.FUK_GAP) - 0.00012, `with the cloth layer, layers are ${(h1.minGap * 1000).toFixed(3)} mm apart at ${t}s (fold chain ${(h0.minGap * 1000).toFixed(3)})`);
  }
  // cost: the layer against the plain fold chain in the same run, and the settle with the layer on
  const bench = (t, n) => {
    go(t);
    const T = CL.target();
    for (let k = 0; k < 200; k++) CL.clothBase(T, t + (k % 7) * 0.001);
    const t0 = performance.now();
    for (let k = 0; k < n; k++) CL.clothBase(T, t + (k % 7) * 0.001);
    return (performance.now() - t0) / n;
  };
  let on = Math.min(bench(15.7, 2000), bench(22.15, 2000));
  CL.CLOTH.set(false);
  ok(layer(15.7) === CL.target(), 'switched off, the cloth layer still changes the cloth');
  const off = bench(15.7, 2000);
  CL.CLOTH.set(true);
  if (on - off > 0.3) on = Math.min(bench(15.7, 2000), bench(22.15, 2000)); // once more: other work on the machine
  ok(budget(on - off, 0.3, 1), `the cloth layer takes ${(on - off).toFixed(3)} ms per frame (budget 0.3)`);
  {
    const t = 15.7;
    go(t);
    const S = fakeS(t);
    const settle = () => {
      ctx.F2.fukusaPlan('L', t);
      ctx.F2.fukusaPlan('R', t);
      ctx.F2.settleFukusa(S, 1 / 60, false);
    };
    for (let k = 0; k < 200; k++) settle();
    gc();
    const h0 = process.memoryUsage().heapUsed;
    // with the layer against without it, in alternating batches of the same run (the best of five each)
    let ms = Infinity,
      msOff = Infinity;
    for (let rep = 0; rep < 5; rep++) {
      for (const layerOn of [true, false]) {
        CL.CLOTH.set(layerOn);
        const t0 = performance.now();
        for (let k = 0; k < 200; k++) settle();
        const m = (performance.now() - t0) / 200;
        if (layerOn) ms = Math.min(ms, m);
        else msOff = Math.min(msOff, m);
      }
    }
    CL.CLOTH.set(true);
    settle();
    gc();
    const dh = process.memoryUsage().heapUsed - h0;
    ok(budget(ms - msOff, 0.35, 1.2), `settle takes ${ms.toFixed(3)} ms with the cloth layer and ${msOff.toFixed(3)} ms without it at ${t}s`);
    ok(dh < 64 * 1024, `settle with the cloth layer allocates ${(dh / 1024).toFixed(1)} KB per 1000 calls`);
    ok([...pos.array].every(Number.isFinite), 'settled cloth with the layer is finite');
    results.push(`cloth layer: track ${(text.length / 1024).toFixed(0)} KB loads and fits the fold chain, a stale or damaged one is refused, pure function of time, the loose end hangs ${droop.map((d) => (d * 1000).toFixed(0)).join(' and ')} mm lower at 21.6 and 24.2 s and never lifts itself by more than ${(end.rise * 1000).toFixed(1)} mm in 0.1 s, nothing outside ${w0}–${w1} s, largest displacement ${(big * 100).toFixed(2)} cm (mean ${((mean / frames) * 1000).toFixed(1)} mm), ${(step * 100).toFixed(2)} cm per 1/60 s (fold chain ${(stepChain * 100).toFixed(2)}), layer order kept on ${rays} rays, ${(on - off).toFixed(3)} ms per frame, settle ${ms.toFixed(3)} ms (${msOff.toFixed(3)} without the layer)`);
  }
}

// 14. narration: both scripts follow the lesson's lines and timing rule
for (const sc of ['ifu', 'shizue']) {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'check-script.js'), path.join(root, 'src/data', sc + '-script.json')], { encoding: 'utf8' });
  ok(r.status === 0, `check-script ${sc}: ${r.stdout}`);
}
results.push('scripts');
console.log('PASS: ' + results.join('; ') + '.');

function convexHull(P) {
  P = P.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const c = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [],
    hi = [];
  for (const p of P) {
    while (lo.length >= 2 && c(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop();
    lo.push(p);
  }
  for (let i = P.length - 1; i >= 0; i--) {
    const p = P[i];
    while (hi.length >= 2 && c(hi[hi.length - 2], hi[hi.length - 1], p) <= 0) hi.pop();
    hi.push(p);
  }
  return lo.slice(0, -1).concat(hi.slice(0, -1));
}

// ---- 13. in the page, both teachers: the real fingers on the cloth ----
async function browser(html) {
  const { chromium } = require('playwright');
  const b = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  let fails = 0;
  for (const teacher of ['shizue', 'ifu']) {
    const p = await b.newPage({ viewport: { width: 320, height: 240 } });
    await p.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
    await p.goto('file://' + path.resolve(html) + '#teacher=' + teacher);
    await p.waitForTimeout(1200);
    // the room opens behind the two-part introduction: Next, voice off, then Enter
    await p.click('#introContinue').catch(() => {});
    await p.uncheck('#voiceStart').catch(() => {});
    await p.click('#start').catch(() => {});
    // the cloth physics layer: on unless something switched it off; every check runs with it on, then with it off
    const layer0 = await p.evaluate(() => (window.__sado.cloth ? window.__sado.cloth.stats() : null));
    if (!layer0 || !layer0.on) {
      fails++;
      console.log(teacher, 'FAIL: the cloth physics layer is not on in the page', JSON.stringify(layer0));
    }
    const shots = {};
    for (const mode of layer0 && layer0.track ? ['on', 'off'] : ['off']) {
    const who = teacher + ' (cloth physics ' + mode + ')';
    await p.evaluate((on) => window.__sado.cloth && window.__sado.cloth(on), mode === 'on');
    const rows = await p.evaluate(() => {
      const S = window.__sado,
        O = S.O,
        T = THREE,
        out = [];
      S.setMotion('smooth');
      const times = [10.9, 12.6, 13.6, 15.7, 17.55, 18.9, 21.0, 23.0, 24.4, 24.5, 25.0, 25.2, 25.8, 27.2, 28.4, 30.7, 31.0, 36.0, 40.6, 41.0];
      const HP = { 1: S.rig.makeHandPoints(), '-1': S.rig.makeHandPoints() };
      const tri = new T.Triangle(),
        q = new T.Vector3(),
        v = new T.Vector3();
      for (const t of times) {
        S.sample(2, t, 0);
        for (let k = 0; k < 10; k++) S.sample(2, t, 1 / 60); // as when the lesson plays into this moment (the elbow eases)
        const f = O.fukusa;
        f.updateMatrixWorld(true);
        const pos = f.geometry.attributes.position,
          I = f.geometry.index.array;
        const W = [];
        for (let i = 0; i < pos.count; i++) W.push(new T.Vector3().fromBufferAttribute(pos, i).applyMatrix4(f.matrixWorld));
        const dist = (p) => {
          let d = 9;
          for (let k = 0; k < I.length; k += 3) {
            tri.set(W[I[k]], W[I[k + 1]], W[I[k + 2]]);
            tri.closestPointToPoint(p, q);
            d = Math.min(d, q.distanceTo(p));
          }
          return d;
        };
        const row = { t };
        for (const side of [1, -1]) {
          const a = S.rig.S.arms[side],
            h = S.rig.makeHandPoints && S.rig.handPoints(a, HP[side]);
          const key = side > 0 ? 'L' : 'R';
          const P = S.fukusaPlan ? S.fukusaPlan(key) : null;
          if (!P || !(P.w > 0.5) || P.kind === 'free') continue;
          // world (scene) positions of the hand parts: host space shifted by HOST_Z
          const toW = (u) => v.set(u.x, u.y, u.z - 0.17).clone();
          let c, r;
          if (P.kind === 'clamp') {
            c = toW(h.clamp);
            r = 0;
          } else if (P.kind === 'pinch') {
            c = toW(h.pinchMid);
            r = 0;
          } else if (P.kind === 'thumb') {
            c = toW(h.thumbTip);
            r = 0.0072;
          } else if (P.kind === 'index') {
            c = toW(h.tip[0]);
            r = h.tipR[0];
          } else continue;
          row[key] = +((dist(c) - r) * 1000).toFixed(1);
          // wrist above the lap
          const lap = S.rig.lapHeight(a.wrist.x, a.wrist.z);
          row[key + 'wrist'] = +((a.wrist.y - lap) * 100).toFixed(1);
        }
        out.push(row);
      }
      return out;
    });
    for (const r of rows) {
      const tol = r.t === 25 ? 4.5 : 3; // (at 25 s the index is just landing on the loose end)
      const bad = (r.L != null && Math.abs(r.L) > 3) || (r.R != null && Math.abs(r.R) > tol) || (r.Lwrist != null && r.Lwrist < 2);
      if (bad) fails++;
      console.log(who, JSON.stringify(r), bad ? 'FAIL' : '');
    }
    // continuity in the page: the DRAWN cloth (after the settle) and both hands, played frame by frame at 60 fps
    const cont = await p.evaluate(() => {
      const S = window.__sado,
        f = S.O.fukusa,
        R = S.rig,
        pos = f.geometry.attributes.position,
        HP = { 1: R.makeHandPoints(), '-1': R.makeHandPoints() };
      const v = new THREE.Vector3();
      let prev = null,
        ph = null;
      const worst = { first: [0, 0], second: [0, 0], hand: [0, 0], handFast: [0, 0], shots: {} };
      const KEEP = { 162: 12.0, 252: 13.5, 384: 15.7, 582: 19.0, 771: 22.15, 984: 25.7, 1092: 27.5, 1602: 36.0 }; // frames after 9.3 s
      S.sample(2, 9.3, 0);
      for (let k = 0, t = 9.3; t <= 46.3; k++, t = 9.3 + k / 60) {
        S.sample(2, t, 1 / 60);
        f.updateMatrixWorld(true);
        const W = new Float64Array(pos.count * 3);
        for (let i = 0; i < pos.count; i++) {
          v.fromBufferAttribute(pos, i).applyMatrix4(f.matrixWorld);
          W[3 * i] = v.x;
          W[3 * i + 1] = v.y;
          W[3 * i + 2] = v.z;
        }
        const H = [];
        for (const side of [1, -1]) {
          const a = R.S.arms[side];
          R.handPoints(a, HP[side]);
          H.push(a.wrist.clone(), HP[side].tip[0].clone(), HP[side].thumbTip.clone());
        }
        if (prev) {
          let m = 0;
          for (let i = 0; i < W.length; i += 3) m = Math.max(m, Math.hypot(W[i] - prev[i], W[i + 1] - prev[i + 1], W[i + 2] - prev[i + 2]));
          const k = t > 33.6 && t < 39.1 ? 'second' : 'first'; // the second folding replays the first about 2.9× faster
          if (m > worst[k][0]) worst[k] = [m, t];
          // the wrists, while this module plans the hands (9.5–29.0 and 33.6–39.1) and across both hand-overs
          if ((t > 9.5 && t < 29.1) || (t > 33.6 && t < 39.2)) {
            let hm = 0;
            for (let i = 0; i < H.length; i += 3) hm = Math.max(hm, H[i].distanceTo(ph[i]));
            const hk = t > 33.6 && t < 39.2 ? 'handFast' : 'hand';
            if (hm > worst[hk][0]) worst[hk] = [hm, t];
          }
        }
        prev = W;
        ph = H;
        if (KEEP[k]) worst.shots[k] = Array.from(W);
      }
      return worst;
    });
    shots[mode] = cont.shots;
    const cm = (x) => (x[0] * 100).toFixed(2) + ' cm at ' + x[1].toFixed(3) + 's';
    const cBad = cont.first[0] > 0.02 || cont.second[0] > 0.03 || cont.hand[0] > 0.025 || cont.handFast[0] > 0.04;
    if (cBad) fails++;
    console.log(who, `continuity (drawn cloth per 1/60 s): worst ${cm(cont.first)}, second folding ${cm(cont.second)}; wrists ${cm(cont.hand)}, second folding ${cm(cont.handFast)}`, cBad ? 'FAIL' : '');
    // every finger and thumb capsule against the cloth's triangles at the pose pictures (the digits that hold the cloth
    // between them, and the left thumb inside the half fold, are planned contacts and are left out)
    const pen = await p.evaluate(() => {
      const S = window.__sado,
        f = S.O.fukusa,
        R = S.rig,
        T = THREE,
        out = [];
      const tri = new T.Triangle(),
        q = new T.Vector3();
      for (const t of [12.6, 15.7, 21.0, 23.0, 24.5, 25.8, 27.2, 28.4, 31.0, 36.0, 41.0]) {
        S.sample(2, t, 0);
        for (let k = 0; k < 20; k++) S.sample(2, t, 1 / 60);
        f.updateMatrixWorld(true);
        const pos = f.geometry.attributes.position,
          I = f.geometry.index.array,
          W = [];
        for (let i = 0; i < pos.count; i++) W.push(new T.Vector3().fromBufferAttribute(pos, i).applyMatrix4(f.matrixWorld));
        const dist = (p) => {
          let d = 9;
          for (let k = 0; k < I.length; k += 3) {
            const A = W[I[k]];
            if (Math.abs(A.x - p.x) > 0.06 || Math.abs(A.y - p.y) > 0.06 || Math.abs(A.z - p.z) > 0.06) continue;
            tri.set(A, W[I[k + 1]], W[I[k + 2]]);
            tri.closestPointToPoint(p, q);
            d = Math.min(d, q.distanceTo(p));
          }
          return d;
        };
        let worst = 9,
          at = '';
        for (const side of [1, -1]) {
          const key = side > 0 ? 'L' : 'R',
            P = S.fukusaPlan(key),
            kind = P && P.w > 0.5 ? P.kind : 'free';
          const a = R.S.arms[side],
            h = R.handPoints(a, R.makeHandPoints());
          const segs = [];
          for (let i = 0; i < 4; i++) {
            if (kind === 'clamp' && i < 2) continue; // the cloth lies between index and middle finger
            if (kind === 'pinch' && i === 0) continue;
            segs.push([key + 'f' + i, h.base[i], h.mid[i], h.rad[i]], [key + 'f' + i + 't', h.mid[i], h.tip[i], h.tipR[i]]);
          }
          if (!(kind === 'pinch' || (kind === 'thumb' && key === 'L' && t > 20.3))) segs.push([key + 'th', h.thumbMid, h.thumbTip, 0.0072]);
          for (const [nm, A, B, r] of segs)
            for (let s = 0; s <= 4; s++) {
              const p = A.clone().lerp(B, s / 4);
              p.z -= 0.17; // host space -> world
              const d = dist(p) - r;
              if (d < worst) {
                worst = d;
                at = nm;
              }
            }
        }
        out.push({ t, worst: +(worst * 1000).toFixed(1), at });
      }
      return out;
    });
    for (const r of pen) {
      const bad = r.worst < -6; // a few mm where a finger presses (or the tail is tucked in between the pad and the fingers)
      if (bad) fails++;
      console.log(who, 'finger capsules', JSON.stringify(r), bad ? 'FAIL' : '');
    }
    }
    if (shots.on && shots.off) {
      // the layer really shows inside its window, and nowhere else
      const diff = (a, b) => {
        let m = 0;
        for (let i = 0; i < a.length; i += 3) m = Math.max(m, Math.hypot(a[i] - b[i], a[i + 1] - b[i + 1], a[i + 2] - b[i + 2]));
        return m;
      };
      const d = {};
      for (const k of Object.keys(shots.on)) d[k] = diff(shots.on[k], shots.off[k]);
      const inside = Math.max(d[384], d[771]),
        before = d[162],
        after = Math.max(d[1092], d[1602]);
      // ... and the right way: the vertex it moves most hangs 25 to 40 mm lower in the room
      let down = 0;
      for (let i = 0; i < shots.on[771].length; i += 3) down = Math.max(down, shots.off[771][i + 1] - shots.on[771][i + 1]);
      const bad = !(inside >= 0.003) || before !== 0 || after > 0.0002 || !(down >= 0.025 && down <= 0.04);
      if (bad) fails++;
      console.log(teacher, `cloth physics on against off, drawn cloth: ${(d[384] * 1000).toFixed(1)} mm at 15.7 s, ${(d[771] * 1000).toFixed(1)} mm at 22.15 s (up to ${(down * 1000).toFixed(1)} mm lower); ${(before * 1000).toFixed(3)} mm at 12.0 s, ${(d[1092] * 1000).toFixed(3)} mm at 27.5 s, ${(d[1602] * 1000).toFixed(3)} mm at 36.0 s`, bad ? 'FAIL' : '');
      // a jump back into the step (to 8 s, from the second folding), then play: the cloth is the one of the uninterrupted
      // lesson, with no jolt, and the layer did not switch itself off
      const seek = await p.evaluate(() => {
        const S = window.__sado,
          f = S.O.fukusa,
          pos = f.geometry.attributes.position,
          v = new THREE.Vector3();
        S.cloth(true);
        S.sample(2, 36, 0);
        for (let k = 0; k < 30; k++) S.sample(2, 36 + k / 60, 1 / 60);
        S.sample(2, 8, 0);
        const KEEP = { 252: 1, 384: 1, 582: 1, 771: 1, 984: 1, 1092: 1 },
          out = { shots: {}, worst: [0, 0] };
        let prev = null;
        for (let k = -78; k <= 1100; k++) {
          const t = 9.3 + k / 60;
          S.sample(2, t, 1 / 60);
          f.updateMatrixWorld(true);
          const W = new Float64Array(pos.count * 3);
          for (let i = 0; i < pos.count; i++) {
            v.fromBufferAttribute(pos, i).applyMatrix4(f.matrixWorld);
            W[3 * i] = v.x;
            W[3 * i + 1] = v.y;
            W[3 * i + 2] = v.z;
          }
          if (prev) {
            let m = 0;
            for (let i = 0; i < W.length; i += 3) m = Math.max(m, Math.hypot(W[i] - prev[i], W[i + 1] - prev[i + 1], W[i + 2] - prev[i + 2]));
            if (m > out.worst[0]) out.worst = [m, t];
          }
          prev = W;
          if (KEEP[k]) out.shots[k] = Array.from(W);
        }
        out.stats = S.cloth.stats();
        return out;
      });
      let far = 0;
      for (const k of Object.keys(seek.shots)) far = Math.max(far, diff(seek.shots[k], shots.on[k]));
      const sBad = far > 0.0005 || seek.worst[0] > 0.02 || !seek.stats.on || !(seek.stats.calls > 0);
      if (sBad) fails++;
      console.log(teacher, `jump to 8 s, then play: the cloth is within ${(far * 1000).toFixed(3)} mm of the uninterrupted lesson's at 13.5–27.5 s; worst ${(seek.worst[0] * 100).toFixed(2)} cm per 1/60 s at ${seek.worst[1].toFixed(3)}s; layer ${seek.stats.on ? 'on' : 'OFF (' + seek.stats.why + ')'}, ${seek.stats.msPerFrame.toFixed(3)} ms per frame in the page`, sBad ? 'FAIL' : '');
    }
    // Settings → "Cloth physics": the button shows the state, switches the layer and remembers the choice
    const btn = await p.evaluate(() => {
      const el = document.getElementById('clothBtn'),
        S = window.__sado;
      if (!el || !S.cloth) return null;
      S.cloth(true);
      const out = [el.textContent, el.getAttribute('aria-pressed')];
      el.click();
      out.push(el.textContent, el.getAttribute('aria-pressed'), S.cloth.stats().on, localStorage.getItem('sado.clothPhysics'));
      el.click();
      out.push(el.textContent, S.cloth.stats().on, localStorage.getItem('sado.clothPhysics'));
      return out;
    });
    const want = ['Cloth physics: on', 'true', 'Cloth physics: off', 'false', false, 'off', 'Cloth physics: on', true, 'on'];
    const bBad = JSON.stringify(btn) !== JSON.stringify(want);
    if (bBad) fails++;
    console.log(teacher, 'Settings button "Cloth physics":', JSON.stringify(btn), bBad ? 'FAIL' : '');
    // ... and the Key poses pictures of the open step are drawn again with it
    const strip = await p.evaluate(() => {
      const S = window.__sado;
      // only the cloth may differ between the pictures: hold the lesson, and stop the clock the steam and the talking run on
      // (a minute on, when nobody talks any more)
      const now = performance.now() + 6e4;
      performance.now = () => now;
      S.hold(2, 5);
      const cards = [...document.querySelectorAll('#poses canvas')],
        n = cards.length,
        // one picture is drawn per frame: enough frames for all of them, then what they show
        read = () => (S.tick(0.05 * (n + 2)), cards.map((c) => c.getContext('2d').getImageData(0, 0, c.width, c.height).data.slice())),
        diff = (A, B) => A.map((a, i) => a.reduce((k, v, j) => k + (Math.abs(v - B[i][j]) > 8 ? 1 : 0), 0));
      read(); // (the first round also settles what moves by itself, such as Urone If's nod)
      const el = document.getElementById('clothBtn');
      el.click();
      el.click();
      const on = read();
      el.click();
      const off = read();
      el.click();
      const again = read();
      delete performance.now;
      return { pictures: n, changed: diff(on, off).filter((x) => x > 0).length, back: diff(on, again).filter((x) => x > 0).length };
    });
    const pBad = !(strip.changed >= 2 && strip.changed < strip.pictures) || strip.back > 0;
    if (pBad) fails++;
    console.log(teacher, `Key poses after the button: ${strip.changed} of ${strip.pictures} pictures change with the cloth, ${strip.back} differ after switching back`, pBad ? 'FAIL' : '');
    await p.close();
  }
  await b.close();
  console.log(fails ? `FAIL: ${fails} contact rows out of tolerance` : 'PASS: browser contacts for both teachers, cloth physics on and off');
  process.exit(fails ? 1 : 0);
}
