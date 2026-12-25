// Shared pieces of the cloth bake: the recorded inputs, the fold chain run from the real source, hand capsules, and the
// checks ("gates") a baked track must pass. Used by bake.js and by tools/fukusa-test.js.
'use strict';
const fs = require('fs'),
  path = require('path'),
  vm = require('vm');
const root = path.resolve(__dirname, '../..');
const THREE = require(path.join(root, 'vendor/three.min.js'));

// ---- a recording made by record.js: one row of REC numbers per 1/60 s ----
// row: [0] t, [1..3] cloth position, [4..7] cloth quaternion (after the refit), [8..10] the refit's shift, [11] handled?,
// [12..18] fold angles, [19] wrapHalf, [20] wrapTail, [21] drape, [22] belt pitch, [23] low obi?, [24..26] hip,
// [27..30] trunk quaternion, [31] legs, then per hand (left, right) 116 numbers: 12 capsules × 7 (a, b, radius; stage
// space, the settle's shrunk radii), the plan and the plan it blends from (w, anchor, kind, target, aim, real contact),
// the blend weight, 6 spare, active?
const HAND = 32,
  HREC = 116;
function loadRecording(work, teacher, prefix) {
  const base = path.join(work, `${prefix || 'rec'}-${teacher}`);
  const meta = JSON.parse(fs.readFileSync(base + '.json', 'utf8'));
  const raw = fs.readFileSync(base + '.bin');
  const data = new Float64Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  const R = { meta, data, REC: meta.REC, NF: meta.NF, n0: meta.n0, teacher };
  R.row = (fi) => data.subarray(fi * R.REC, (fi + 1) * R.REC);
  R.tOf = (fi) => (R.n0 + fi) / 60;
  R.fOf = (t) => Math.round(t * 60) - R.n0;
  // the largest radius each capsule ever has: the whole hand, not shrunk where it holds
  R.fullR = new Float64Array(24);
  for (let fi = 0; fi < R.NF; fi++) for (let c = 0; c < 24; c++) R.fullR[c] = Math.max(R.fullR[c], R.row(fi)[HAND + Math.floor(c / 12) * HREC + (c % 12) * 7 + 6]);
  const buf = new Float64Array(24 * 7);
  // the 24 capsules of a frame (7 numbers each); full = with the whole-hand radii
  R.caps = (fi, full, out) => {
    const D = R.row(fi),
      B = out || buf;
    for (let si = 0; si < 2; si++) B.set(D.subarray(HAND + si * HREC, HAND + si * HREC + 84), si * 84);
    if (full) for (let c = 0; c < 24; c++) B[7 * c + 6] = R.fullR[c];
    return B;
  };
  return R;
}

// ---- the page's own fold chain (and the cloth layer's decoder) in a sandbox ----
function chainContext(trackText) {
  const O = { fukusa: new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()) };
  const STEPS = [{}, {}, {}, {}];
  const quiet = { log() {}, warn() {}, error: console.error };
  const ctx = vm.createContext({ THREE, O, STEPS, KNL: [-0.1, 0.2, 0.24], performance, console: quiet, Buffer, ease: (t) => ((t = Math.max(0, Math.min(1, t))), t * t * (3 - 2 * t)) });
  vm.runInContext(fs.readFileSync(path.join(root, 'src/js/20-rig.js'), 'utf8'), ctx);
  const cloth = fs.readFileSync(path.join(root, 'src/js/42-cloth.js'), 'utf8').replace(/\/\*@TEXT:[^@]+@\*\//, () => JSON.stringify(trackText == null ? 'null' : trackText));
  vm.runInContext(fs.readFileSync(path.join(root, 'src/js/41-fukusa.js'), 'utf8') + '\n' + cloth + `;globalThis.F = { fukU, FST, prepareFolds, foldSilkPoint, foldD, FUK_CLOCK_IN, FUK_CLOCK_OUT, FUK_RIGHT_PINCH, FUK_LEFT_CLAMP, FUK_STROKE_1, FUK_CURL_Q, FUK_A, FUK_B, FUK_MESH, FUK_PC, FUK_DIAGONAL, CLOTH, clothBase, fukusaTarget, updateFukusa };`, ctx);
  return { F: ctx.F, O, STEPS, ctx };
}
// the fold state of a recorded frame
function setFold(F, D) {
  for (let k = 0; k < 7; k++) F.FST.ang[k] = D[12 + k];
  F.FST.wrapHalf = D[19];
  F.FST.wrapTail = D[20];
  F.FST.drape = D[21];
  F.prepareFolds();
}
// mesh-local fold-chain positions of material points (mx, mz) for a recorded frame, as the page stores them (Float32)
const _v = new THREE.Vector3();
function localTarget(F, D, mx, mz, out) {
  setFold(F, D);
  for (let i = 0; i < mx.length; i++) {
    F.foldSilkPoint(mx[i], mz[i], _v);
    out[3 * i] = _v.x;
    out[3 * i + 1] = _v.y;
    out[3 * i + 2] = _v.z;
  }
  return out;
}
// local -> stage with the recorded cloth pose
const _q = new THREE.Quaternion();
function toStage(D, L, out) {
  _q.set(D[4], D[5], D[6], D[7]);
  for (let i = 0; i < L.length; i += 3) {
    _v.set(L[i], L[i + 1], L[i + 2]).applyQuaternion(_q);
    out[i] = _v.x + D[1];
    out[i + 1] = _v.y + D[2];
    out[i + 2] = _v.z + D[3];
  }
  return out;
}
function rotate(D, L, out, inverse) {
  _q.set(D[4], D[5], D[6], D[7]);
  if (inverse) _q.invert();
  for (let i = 0; i < L.length; i += 3) {
    _v.set(L[i], L[i + 1], L[i + 2]).applyQuaternion(_q);
    out[i] = _v.x;
    out[i + 1] = _v.y;
    out[i + 2] = _v.z;
  }
  return out;
}
// distance from a point to the surface of the nearest capsule (negative inside); caps: n × 7
function capDistance(caps, nc, x, y, z) {
  let best = 9;
  for (let c = 0; c < nc; c++) {
    const o = 7 * c,
      r = caps[o + 6];
    if (!(r > 0.001)) continue;
    const ax = caps[o],
      ay = caps[o + 1],
      az = caps[o + 2],
      bx = caps[o + 3] - ax,
      by = caps[o + 4] - ay,
      bz = caps[o + 5] - az,
      bb = bx * bx + by * by + bz * bz;
    const px = x - ax,
      py = y - ay,
      pz = z - az;
    let u = bb > 1e-12 ? (px * bx + py * by + pz * bz) / bb : 0;
    u = u < 0 ? 0 : u > 1 ? 1 : u;
    const d = Math.sqrt((px - bx * u) ** 2 + (py - by * u) ** 2 + (pz - bz * u) ** 2) - r;
    if (d < best) best = d;
  }
  return best;
}
const smooth = (s) => (s <= 0 ? 0 : s >= 1 ? 1 : s * s * (3 - 2 * s));

// ---- gates ----
// crossing triangle pairs (pairs that share no vertex and cut through each other), with a uniform grid.
// `detail` (an array) receives [triangle, triangle, depth] of every pair: depth is how far the piercing edge's nearer end
// reaches beyond the other triangle's plane. Two layers that lie 0.5 mm apart and are triangulated differently cut each
// other by a hair as soon as the stack bends (facets against facets); such pairs have depths well under the layer gap.
function crossingPairs(P, T, skip, detail) {
  const nT = T.length / 3,
    CELL = 0.008,
    grid = new Map(),
    box = new Float64Array(6 * nT);
  for (let t = 0; t < nT; t++) {
    if (skip && skip[t]) continue;
    const a = 3 * T[3 * t],
      b = 3 * T[3 * t + 1],
      c = 3 * T[3 * t + 2];
    for (let d = 0; d < 3; d++) {
      box[6 * t + d] = Math.min(P[a + d], P[b + d], P[c + d]);
      box[6 * t + 3 + d] = Math.max(P[a + d], P[b + d], P[c + d]);
    }
    const i0 = Math.floor(box[6 * t] / CELL),
      i1 = Math.floor(box[6 * t + 3] / CELL),
      j0 = Math.floor(box[6 * t + 1] / CELL),
      j1 = Math.floor(box[6 * t + 4] / CELL),
      k0 = Math.floor(box[6 * t + 2] / CELL),
      k1 = Math.floor(box[6 * t + 5] / CELL);
    for (let i = i0; i <= i1; i++)
      for (let j = j0; j <= j1; j++)
        for (let k = k0; k <= k1; k++) {
          const key = (i + 512) * 1048576 + (j + 512) * 1024 + (k + 512);
          let L = grid.get(key);
          if (!L) grid.set(key, (L = []));
          L.push(t);
        }
  }
  const segTri = (p, q, a, b, c) => {
    const e1x = P[b] - P[a],
      e1y = P[b + 1] - P[a + 1],
      e1z = P[b + 2] - P[a + 2],
      e2x = P[c] - P[a],
      e2y = P[c + 1] - P[a + 1],
      e2z = P[c + 2] - P[a + 2],
      dx = P[q] - P[p],
      dy = P[q + 1] - P[p + 1],
      dz = P[q + 2] - P[p + 2];
    const hx = dy * e2z - dz * e2y,
      hy = dz * e2x - dx * e2z,
      hz = dx * e2y - dy * e2x;
    const det = e1x * hx + e1y * hy + e1z * hz;
    if (Math.abs(det) < 1e-18) return false;
    const sx = P[p] - P[a],
      sy = P[p + 1] - P[a + 1],
      sz = P[p + 2] - P[a + 2];
    const u = (sx * hx + sy * hy + sz * hz) / det;
    if (u <= 1e-9 || u >= 1 - 1e-9) return false;
    const qx = sy * e1z - sz * e1y,
      qy = sz * e1x - sx * e1z,
      qz = sx * e1y - sy * e1x;
    const v = (dx * qx + dy * qy + dz * qz) / det;
    if (v <= 1e-9 || u + v >= 1 - 1e-9) return false;
    const tt = (e2x * qx + e2y * qy + e2z * qz) / det;
    if (!(tt > 1e-9 && tt < 1 - 1e-9)) return false;
    // depth: the nearer end of the segment, measured along the triangle's normal
    const nx = e1y * e2z - e1z * e2y,
      ny = e1z * e2x - e1x * e2z,
      nz = e1x * e2y - e1y * e2x,
      nl = Math.hypot(nx, ny, nz) || 1;
    depth = (Math.min(tt, 1 - tt) * Math.abs(dx * nx + dy * ny + dz * nz)) / nl;
    return true;
  };
  let depth = 0;
  const seen = new Set();
  let count = 0;
  for (const L of grid.values())
    for (let x = 0; x < L.length; x++)
      for (let y = x + 1; y < L.length; y++) {
        const s = L[x],
          t = L[y];
        const a0 = T[3 * s],
          a1 = T[3 * s + 1],
          a2 = T[3 * s + 2],
          b0 = T[3 * t],
          b1 = T[3 * t + 1],
          b2 = T[3 * t + 2];
        if (a0 === b0 || a0 === b1 || a0 === b2 || a1 === b0 || a1 === b1 || a1 === b2 || a2 === b0 || a2 === b1 || a2 === b2) continue;
        let ov = true;
        for (let d = 0; d < 3; d++) if (box[6 * s + d] > box[6 * t + 3 + d] || box[6 * t + d] > box[6 * s + 3 + d]) ov = false;
        if (!ov) continue;
        const key = s < t ? s * nT + t : t * nT + s;
        if (seen.has(key)) continue;
        seen.add(key);
        const A = [3 * a0, 3 * a1, 3 * a2],
          B = [3 * b0, 3 * b1, 3 * b2];
        let hit = false,
          deep = 0;
        for (let e = 0; e < 3; e++) {
          if (segTri(A[e], A[(e + 1) % 3], B[0], B[1], B[2])) (hit = true), (deep = Math.max(deep, depth));
          if (segTri(B[e], B[(e + 1) % 3], A[0], A[1], A[2])) (hit = true), (deep = Math.max(deep, depth));
        }
        if (hit) {
          count++;
          if (detail) detail.push([s, t, deep]);
        }
      }
  return count;
}
// triangles on or beside a crease line (the fold chain's own rounded creases cut each other where two creases meet)
function creaseTriangles(mx, mz, T, band) {
  const DD = Math.hypot(0.135, 0.15),
    UX = 0.135 / DD,
    UZ = 0.15 / DD,
    HS = 0.135 * UZ;
  const out = new Uint8Array(T.length / 3);
  for (let t = 0; t < out.length; t++) {
    let x = 0,
      z = 0;
    for (let j = 0; j < 3; j++) {
      x += mx[T[3 * t + j]] / 3;
      z += mz[T[3 * t + j]] / 3;
    }
    const u = UX * x + UZ * z,
      v = UZ * x - UX * z;
    out[t] = [0, DD / 2, -DD / 2].some((c) => Math.abs(u - c) < band) || [0, HS, -HS].some((c) => Math.abs(v - c) < band) ? 1 : 0;
  }
  return out;
}
// layer order along the stack normal (mesh-local y): rays on a 1 cm grid through the flat, stacked parts of the fold chain;
// each hit is labelled by its material region (which side of every folded crease); a pair of regions whose order in the
// displaced cloth differs from the fold chain's is a crossed pair
function layerOrder(LT, LP, I, mx, mz, ang) {
  const DD = Math.hypot(0.135, 0.15),
    UX = 0.135 / DD,
    UZ = 0.15 / DD;
  const reg = (u, v) => (ang[2] ? (u > 0 ? 1 : 0) : 0) + (v > 0 ? 2 : 0) + (ang[1] && Math.abs(v) > 0.100345 ? 4 : 0) + (ang[3] && Math.abs(u) > DD / 2 ? 8 : 0) + (ang[6] && Math.abs(v) > 0.0502 && Math.abs(v) < 0.1505 ? 16 : 0) + (ang[4] && Math.abs(u) > 0.15 ? 32 : 0) + (ang[5] && Math.abs(u) > 0.075 ? 64 : 0);
  const nt = I.length / 3,
    flat = new Uint8Array(nt),
    lab = new Int32Array(nt);
  let x0 = 9,
    x1 = -9,
    z0 = 9,
    z1 = -9;
  for (let t = 0; t < nt; t++) {
    const a = 3 * I[3 * t],
      b = 3 * I[3 * t + 1],
      c = 3 * I[3 * t + 2];
    const e1x = LT[b] - LT[a],
      e1y = LT[b + 1] - LT[a + 1],
      e1z = LT[b + 2] - LT[a + 2],
      e2x = LT[c] - LT[a],
      e2y = LT[c + 1] - LT[a + 1],
      e2z = LT[c + 2] - LT[a + 2];
    const nx = e1y * e2z - e1z * e2y,
      ny = e1z * e2x - e1x * e2z,
      nz = e1x * e2y - e1y * e2x;
    flat[t] = Math.abs(ny) / (Math.hypot(nx, ny, nz) || 1) >= 0.985 ? 1 : 0;
    const cx = (mx[I[3 * t]] + mx[I[3 * t + 1]] + mx[I[3 * t + 2]]) / 3,
      cz = (mz[I[3 * t]] + mz[I[3 * t + 1]] + mz[I[3 * t + 2]]) / 3;
    lab[t] = reg(UX * cx + UZ * cz, UZ * cx - UX * cz);
  }
  for (let i = 0; i < LT.length; i += 3) {
    x0 = Math.min(x0, LT[i]);
    x1 = Math.max(x1, LT[i]);
    z0 = Math.min(z0, LT[i + 2]);
    z1 = Math.max(z1, LT[i + 2]);
  }
  const hits = (L, x, z) => {
    const h = [];
    for (let t = 0; t < nt; t++) {
      const a = 3 * I[3 * t],
        b = 3 * I[3 * t + 1],
        c = 3 * I[3 * t + 2];
      const ax = L[a],
        az = L[a + 2],
        bx = L[b],
        bz = L[b + 2],
        cx = L[c],
        cz = L[c + 2];
      if ((x < ax && x < bx && x < cx) || (x > ax && x > bx && x > cx) || (z < az && z < bz && z < cz) || (z > az && z > bz && z > cz)) continue;
      const den = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(den) < 1e-14) continue;
      const l1 = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / den,
        l2 = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / den,
        l3 = 1 - l1 - l2;
      if (l1 < 0 || l2 < 0 || l3 < 0) continue;
      h.push([l1 * L[a + 1] + l2 * L[b + 1] + l3 * L[c + 1], t]);
    }
    h.sort((p, q) => p[0] - q[0]);
    return h;
  };
  let rays = 0,
    bad = 0,
    pairs = 0;
  for (let x = x0 + 0.005; x < x1; x += 0.01)
    for (let z = z0 + 0.005; z < z1; z += 0.01) {
      const ht = hits(LT, x, z);
      if (ht.length < 2 || ht.some((h) => !flat[h[1]])) continue; // a crease band or an open flap is not a stacked spacing
      const seqT = [],
        seqP = [];
      for (const h of ht) if (!seqT.length || seqT[seqT.length - 1] !== lab[h[1]]) seqT.push(lab[h[1]]);
      for (const h of hits(LP, x, z)) if (!seqP.length || seqP[seqP.length - 1] !== lab[h[1]]) seqP.push(lab[h[1]]);
      rays++;
      let k = 0;
      for (let i = 0; i < seqT.length; i++)
        for (let j = i + 1; j < seqT.length; j++) {
          const pi = seqP.indexOf(seqT[i]),
            pj = seqP.indexOf(seqT[j]);
          if (pi >= 0 && pj >= 0 && pi > pj) k++;
        }
      pairs += k;
      if (k) bad++;
    }
  return { rays, bad, pairs };
}
// The loose end's free corner while it hangs below the left palm: rows of [t, height in the fold chain, height with the
// layer] (room metres, 60 a second). Nothing holds it up, so with the layer its droop may not shrink and grow again (dip),
// nor may the corner rise in the room by itself (rise: the most in 0.1 s; climbs: the most in all, each time it hangs; both
// less what the fold chain rises). The second time it does come up a little, slowly: the index, whose plan is fixed, finds the
// end nearly level when it hooks it.
const HANGS = [
  // from, to, the climb allowed
  [21.4, 23.45, 0.007],
  [23.95, 25.35, 0.012],
];
function hangingEnd(rows) {
  const out = { dip: 0, dipAt: 0, rise: 0, riseAt: 0, climbs: [] };
  for (const [a, b, limit] of HANGS) {
    const c = { climb: 0, at: 0, limit };
    out.climbs.push(c);
    const R = rows.filter((r) => r[0] > a - 1e-6 && r[0] < b + 1e-6),
      droop = R.map((r) => r[1] - r[2]);
    let top = -9; // the largest droop so far
    for (let i = 0; i < R.length; i++) {
      top = Math.max(top, droop[i]);
      const later = Math.max(...droop.slice(i)),
        dip = Math.min(top, later) - droop[i];
      if (dip > out.dip) (out.dip = dip), (out.dipAt = R[i][0]);
      for (let j = 0; j < i; j++) {
        const up = R[i][2] - R[j][2] - Math.max(0, R[i][1] - R[j][1]);
        if (up > c.climb) (c.climb = up), (c.at = R[i][0]);
        if (i - j === 6 && up > out.rise) (out.rise = up), (out.riseAt = R[i][0]);
      }
    }
  }
  return out;
}
// unique edges of a triangle list
function meshEdges(I) {
  const set = new Set();
  for (let t = 0; t < I.length; t += 3) for (const [a, b] of [[I[t], I[t + 1]], [I[t + 1], I[t + 2]], [I[t + 2], I[t]]]) set.add(a < b ? a * 65536 + b : b * 65536 + a);
  return [...set].map((k) => [Math.floor(k / 65536), k % 65536]);
}
module.exports = { root, THREE, HAND, HREC, loadRecording, chainContext, setFold, localTarget, toStage, rotate, capDistance, smooth, crossingPairs, creaseTriangles, layerOrder, hangingEnd, meshEdges };
