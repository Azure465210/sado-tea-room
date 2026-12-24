// ---------- guided XPBD cloth for the fukusa: the offline solver of the cloth bake (bake.js); it never runs in the page ----------
// Small-steps XPBD (Macklin et al. 2019): several substeps per 1/60 s frame, one Gauss–Seidel pass each.
// Constraints, in solve order:
//   stretch  — every mesh edge plus the second diagonal of each grid cell; edges along the weave (≈ material x / z) are
//              nearly inextensible, edges on the bias (the u / v grid lines, 45° to the weave) are compliant: woven silk
//              stretches on the bias, which is what lets it drape into cones;
//   bending  — signed dihedral angle on every interior edge, rest angle = the fold chain's angle at that edge this frame
//              (so creases the fingers have made are remembered, weakly: real silk holds a crease weakly);
//   holds    — the pinched / clamped / thumb-held cloth follows the hand's contact point (plus an offset the caller gives:
//              the bake holds the cloth where the fold chain has it), with the fold chain's local shape around it;
//   guidance — a critically damped spring toward the fold-chain target, per vertex, stiffness a function of the fold clock
//              (weak while the cloth hangs, strong where it is being folded or about to be touched, very strong at the end
//              of each sub-stage so the choreography lands);
//   contact  — capsules (finger segments, thumb, palm, forearm), the lap height field, the trunk column, the floor, with
//              Coulomb friction; self-contact between layers (vertex–triangle, spatial hash, thickness), the side of each
//              pair taken from the fold chain where it has the two layers stacked, else from the previous substep.
// Everything is in Float64Arrays allocated once; a frame allocates nothing. The result is a pure function of
// (sync state, inputs of the frames since the sync), so two runs are bit-identical and a seek from a checkpoint replays
// exactly what straight playback did.
const FukusaCloth = (function () {
  const HW = 0.135,
    HL = 0.15,
    D = Math.sqrt(HW * HW + HL * HL),
    UX = HW / D,
    UZ = HL / D;
  const SAIL = HW * UZ,
    CLAMP = SAIL / 2,
    VM = HW * UZ + HL * UX;
  const xOf = (u, v) => u * UX + v * UZ,
    zOf = (u, v) => u * UZ - v * UX;

  // ---- mesh: a (u, v) grid whose lines include every crease of the fold chain, clipped to the 27 × 30 cm rectangle ----
  function buildMesh(h) {
    const lines = (bp) => {
      const L = [];
      for (let i = 0; i + 1 < bp.length; i++) {
        const n = Math.max(1, Math.ceil((bp[i + 1] - bp[i]) / h - 1e-9));
        for (let k = 0; k < n; k++) L.push(bp[i] + ((bp[i + 1] - bp[i]) * k) / n);
      }
      L.push(bp[bp.length - 1]);
      return L;
    };
    const UL = lines([-D, -0.15, -D / 2, -0.075, 0, 0.075, D / 2, 0.15, D]);
    const VL = lines([-VM, -3 * CLAMP, -SAIL, -CLAMP, 0, CLAMP, SAIL, 3 * CLAMP, VM]);
    const planes = [(u, v) => HW - xOf(u, v), (u, v) => HW + xOf(u, v), (u, v) => HL - zOf(u, v), (u, v) => HL + zOf(u, v)];
    const key = new Map(),
      mu = [],
      mv = [],
      cells = [];
    const vid = (u, v) => {
      const k = Math.round(u * 1e7) + ',' + Math.round(v * 1e7);
      let i = key.get(k);
      if (i == null) {
        i = mu.length;
        key.set(k, i);
        mu.push(u);
        mv.push(v);
      }
      return i;
    };
    for (let i = 0; i + 1 < UL.length; i++)
      for (let j = 0; j + 1 < VL.length; j++) {
        let poly = [
          [UL[i], VL[j]],
          [UL[i + 1], VL[j]],
          [UL[i + 1], VL[j + 1]],
          [UL[i], VL[j + 1]],
        ];
        for (const f of planes) {
          const out = [];
          for (let k = 0; k < poly.length; k++) {
            const a = poly[k],
              b = poly[(k + 1) % poly.length],
              fa = f(a[0], a[1]),
              fb = f(b[0], b[1]);
            if (fa >= -1e-12) out.push(a);
            if (fa >= -1e-12 !== fb >= -1e-12) {
              const s = fa / (fa - fb);
              out.push([a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s]);
            }
          }
          poly = out;
          if (poly.length < 3) break;
        }
        if (poly.length >= 3) cells.push(poly.map((p) => vid(p[0], p[1])));
      }
    // merge points closer than 2.6 mm (a grid point just inside the edge and the edge's cut point): keep the corner, then the
    // edge point, so the outline stays exact
    let n = mu.length;
    const onB = (i) => planes.filter((f) => Math.abs(f(mu[i], mv[i])) < 1e-9).length;
    const rep = new Int32Array(n).map((_, i) => i);
    const find = (i) => (rep[i] === i ? i : (rep[i] = find(rep[i])));
    for (let a = 0; a < n; a++)
      for (let b = a + 1; b < n; b++) {
        if (Math.sqrt((mu[a] - mu[b]) ** 2 + (mv[a] - mv[b]) ** 2) > 0.0026) continue;
        const ra = find(a),
          rb = find(b);
        if (ra === rb) continue;
        if (onB(rb) > onB(ra)) rep[ra] = rb;
        else rep[rb] = ra;
      }
    const remap = new Int32Array(n).fill(-1),
      U = [],
      V = [];
    for (let i = 0; i < n; i++) {
      const r = find(i);
      if (remap[r] < 0) {
        remap[r] = U.length;
        U.push(mu[r]);
        V.push(mv[r]);
      }
      remap[i] = remap[r];
    }
    n = U.length;
    const tris = [],
      cellDiag = [];
    for (const c0 of cells) {
      const c = [];
      for (const i of c0) {
        const r = remap[i];
        if (!c.length || (c[c.length - 1] !== r && c[0] !== r)) c.push(r);
      }
      if (c.length < 3) continue;
      // triangulate the (convex) cell; a full quad is split along its diagonal and remembers the other one
      if (c.length === 4) {
        const area = (a, b, d) => (U[b] - U[a]) * (V[d] - V[a]) - (U[d] - U[a]) * (V[b] - V[a]);
        // alternate the split direction like a checkerboard so the mesh has no preferred shear
        const cu = (U[c[0]] + U[c[2]]) / 2,
          cv = (V[c[0]] + V[c[2]]) / 2;
        const par = (Math.round(cu / h) + Math.round(cv / h)) & 1;
        const q = par ? [c[1], c[2], c[3], c[0]] : c;
        tris.push([q[0], q[1], q[2]], [q[0], q[2], q[3]]);
        cellDiag.push([q[1], q[3]]);
        void area;
      } else for (let k = 1; k + 1 < c.length; k++) tris.push([c[0], c[k], c[k + 1]]);
    }
    const T = [];
    for (const [a, b, c] of tris) {
      const ar = (U[b] - U[a]) * (V[c] - V[a]) - (U[c] - U[a]) * (V[b] - V[a]);
      if (Math.abs(ar) < 1e-10) continue;
      if (ar > 0) T.push(a, b, c);
      else T.push(a, c, b);
    }
    // drop points no triangle uses (merged away)
    {
      const used = new Int32Array(n).fill(-1);
      let m = 0;
      for (const i of T) if (used[i] < 0) used[i] = 1;
      const U2 = [],
        V2 = [];
      for (let i = 0; i < n; i++)
        if (used[i] > 0) {
          used[i] = m++;
          U2.push(U[i]);
          V2.push(V[i]);
        }
      for (let k = 0; k < T.length; k++) T[k] = used[T[k]];
      for (const dgl of cellDiag) {
        dgl[0] = used[dgl[0]];
        dgl[1] = used[dgl[1]];
      }
      U.length = 0;
      V.length = 0;
      U.push(...U2);
      V.push(...V2);
      n = m;
    }
    const mx = new Float64Array(n),
      mz = new Float64Array(n),
      uu = Float64Array.from(U),
      vv = Float64Array.from(V);
    for (let i = 0; i < n; i++) {
      mx[i] = xOf(U[i], V[i]);
      mz[i] = zOf(U[i], V[i]);
    }
    return { n, u: uu, v: vv, mx, mz, tri: Uint32Array.from(T), cellDiag };
  }

  // ---- parameters (SI units) ----
  const DEF = {
    h: 0.01, // grid spacing (m)
    mass: 0.025, // kg: lined shioze silk, 27 × 30 cm
    substeps: 6,
    weaveCompliance: 2e-6, // m/N per edge: the threads hardly stretch
    biasCompliance: 0.004, // the bias gives a few per cent under the cloth's own weight
    bendB: 6e-6, // N·m: bending rigidity of the two sewn layers (light silk, a few µN·m per layer)
    creaseB: 4e-5, // a crease being pressed by the fingers / remembered (on fold lines, scaled by how pressed it is)
    thick: 0.0003, // contact thickness between layers (the fold chain keeps 0.5 mm)
    capMargin: 0.0004,
    muCap: 0.6, // silk on skin
    muSelf: 0.15, // silk on silk slides
    muLap: 0.4,
    drag: 0.25, // isotropic air damping (1/s)
    cd: 1.5, // drag coefficient across the cloth
    rhoAir: 1.2,
    fWeak: 0.5, // Hz: guidance while the cloth hangs free
    fStrong: 40, // Hz: guidance at a landing
    zeta: 0.7,
    selfEvery: 2, // self-contact every n-th substep
    gVmax: 0.5, // m/s: the fastest the guidance may move a point toward its target
    hVmax: 1.2, // m/s: the same for a hold that takes the cloth
    fStack: 12, // Hz: guidance floor inside a pressed stack of three or more layers (a pressed silk pad is stiff)
    triCaps: 3, // finger capsules also against triangle middles: 0 off, 1 all digits, 2 unheld triangles only, 3 non-holding digits only
    vCap: 1.5, // m/s: the fastest a point may move relative to the fold chain's own motion
  };

  function create(opts) {
    const P = Object.assign({}, DEF, opts || {});
    const M = buildMesh(P.h);
    const n = M.n,
      T = M.tri,
      nt = T.length / 3;
    // lumped mass
    const mass = new Float64Array(n),
      area = new Float64Array(n);
    let A = 0;
    for (let t = 0; t < nt; t++) {
      const a = T[3 * t],
        b = T[3 * t + 1],
        c = T[3 * t + 2];
      const ar = 0.5 * Math.abs((M.mx[b] - M.mx[a]) * (M.mz[c] - M.mz[a]) - (M.mx[c] - M.mx[a]) * (M.mz[b] - M.mz[a]));
      A += ar;
      area[a] += ar / 3;
      area[b] += ar / 3;
      area[c] += ar / 3;
    }
    const rho = P.mass / A;
    const w = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      mass[i] = area[i] * rho;
      w[i] = 1 / mass[i];
    }
    // edges, with the two triangles on each side
    const emap = new Map(),
      E = [];
    const ek = (a, b) => (a < b ? a * 100000 + b : b * 100000 + a);
    for (let t = 0; t < nt; t++)
      for (let k = 0; k < 3; k++) {
        const a = T[3 * t + k],
          b = T[3 * t + ((k + 1) % 3)],
          c = T[3 * t + ((k + 2) % 3)];
        const key = ek(a, b);
        let e = emap.get(key);
        if (!e) {
          e = { a, b, c0: c, c1: -1, t0: t, t1: -1 };
          emap.set(key, e);
          E.push(e);
        } else {
          e.c1 = c;
          e.t1 = t;
        }
      }
    // stretch constraints: mesh edges + the other diagonal of each full grid cell
    const SA = [],
      SB = [],
      SL = [],
      SC = [];
    const addS = (a, b) => {
      const dx = M.mx[b] - M.mx[a],
        dz = M.mz[b] - M.mz[a],
        L = Math.sqrt(dx * dx + dz * dz);
      const phi = Math.atan2(dz, dx),
        s2 = Math.sin(2 * phi) ** 2; // 0 along the weave, 1 on the bias
      SA.push(a);
      SB.push(b);
      SL.push(L);
      SC.push(P.weaveCompliance + (P.biasCompliance - P.weaveCompliance) * s2 * s2);
    };
    for (const e of E) addS(e.a, e.b);
    for (const [a, b] of M.cellDiag) if (!emap.has(ek(a, b))) addS(a, b);
    const ns = SA.length;
    const sA = Uint32Array.from(SA),
      sB = Uint32Array.from(SB),
      sL = Float64Array.from(SL),
      sC = Float64Array.from(SC);
    // bending: interior edges (a, b) with opposite vertices c (left triangle, a→b) and d (right)
    const BI = [];
    for (const e of E) {
      if (e.c1 < 0) continue;
      // orient so that triangle t0 has a→b in its winding
      const t0 = e.t0;
      let a = e.a,
        b = e.b;
      const tw = [T[3 * t0], T[3 * t0 + 1], T[3 * t0 + 2]];
      const ia = tw.indexOf(a);
      if (tw[(ia + 1) % 3] !== b) [a, b] = [b, a];
      BI.push(a, b, e.c0, e.c1);
    }
    const nb = BI.length / 4,
      bI = Uint32Array.from(BI),
      bK = new Float64Array(nb), // stiffness per unit B: 3 |e|² / (A0 + A1) … times 2 for the quadratic energy form
      bCrease = new Uint8Array(nb), // which fold line the edge lies on (bit mask), 0 for none
      bRest = new Float64Array(nb),
      bRest1 = new Float64Array(nb);
    const triA = (a, b, c) => 0.5 * Math.abs((M.mx[b] - M.mx[a]) * (M.mz[c] - M.mz[a]) - (M.mx[c] - M.mx[a]) * (M.mz[b] - M.mz[a]));
    for (let k = 0; k < nb; k++) {
      const a = bI[4 * k],
        b = bI[4 * k + 1],
        c = bI[4 * k + 2],
        d = bI[4 * k + 3];
      const L2 = (M.mx[b] - M.mx[a]) ** 2 + (M.mz[b] - M.mz[a]) ** 2;
      bK[k] = (6 * L2) / (triA(a, b, c) + triA(a, b, d));
      const onU = (x) => Math.abs(M.u[a] - x) < 1e-7 && Math.abs(M.u[b] - x) < 1e-7,
        onV = (x) => Math.abs(M.v[a] - x) < 1e-7 && Math.abs(M.v[b] - x) < 1e-7;
      let m = 0;
      if (onV(0)) m |= 1; // diag
      if (onV(SAIL) || onV(-SAIL)) m |= 2; // sail
      if (onU(0)) m |= 4; // half
      if (onU(-D / 2) || onU(D / 2)) m |= 8; // tail
      if (onU(-0.15) || onU(0.15)) m |= 16; // obi
      if (onU(-0.075) || onU(0.075)) m |= 32; // thigh
      if (onV(CLAMP) || onV(-CLAMP) || onV(3 * CLAMP) || onV(-3 * CLAMP)) m |= 64; // clamp
      bCrease[k] = m;
    }
    // state
    const x = new Float64Array(3 * n),
      xp = new Float64Array(3 * n),
      vel = new Float64Array(3 * n),
      x0 = new Float64Array(3 * n), // frame start
      tg0 = new Float64Array(3 * n), // target at frame start / end
      tg1 = new Float64Array(3 * n),
      tg = new Float64Array(3 * n), // target at the substep
      tv = new Float64Array(3 * n), // target velocity over the frame
      gf = new Float64Array(n), // guidance frequency (Hz) per vertex this frame
      nrm = new Float64Array(3 * n);
    // holds: up to 4 (two hands × blended branch); per vertex weight and goal offset
    const MAXH = 4,
      hIdx = new Int32Array(MAXH * n),
      hCnt = new Int32Array(MAXH),
      hW = new Float64Array(MAXH * n),
      hOff0 = new Float64Array(MAXH * 3),
      hOff1 = new Float64Array(MAXH * 3);
    let nh = 0;
    const held = new Float64Array(n); // how firmly each point is held this frame (held points are placed by the grip)
    // capsules: frame start / end (7 numbers each)
    const MAXC = 32,
      cap0 = new Float64Array(MAXC * 7),
      cap1 = new Float64Array(MAXC * 7),
      capS = new Float64Array(MAXC * 7),
      capShr = new Float64Array(MAXC); // the settle's shrunk radius: what a held point may not enter
    let nc = 0;
    const env = { lap: null, lapNX: 0, lapNZ: 0, lapX0: 0, lapZ0: 0, lapD: 0.005, MX: -1, HZ: -0.17, hip: new Float64Array(3), tq: new Float64Array(4), trunk: { a: 0.165, b: 0.125, y0: -0.06, y1: 0.44 } };
    // self-contact candidates (vertex, triangle), rebuilt once per frame
    const MAXP = 60000,
      pV = new Uint32Array(MAXP),
      pT = new Uint32Array(MAXP),
      pS = new Int8Array(MAXP);
    let np = 0;
    const CELL = 0.012,
      HS = 8191,
      hHead = new Int32Array(HS + 1),
      hNext = new Int32Array(nt),
      tBox = new Float64Array(nt * 6);
    const triOf = new Int32Array(n * 8).fill(-1); // up to 8 triangles per vertex (for adjacency exclusion)
    {
      const cnt = new Uint8Array(n);
      for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) {
        const v = T[3 * t + k];
        if (cnt[v] < 8) triOf[8 * v + cnt[v]++] = t;
      }
    }
    const stats = { selfPairs: 0, selfHits: 0, capHits: 0, triCapHits: 0 };
    // finger capsules against triangle middles (a 7 mm fingertip fits between the vertices of a 1 cm mesh): candidate
    // (capsule, triangle) pairs, rebuilt once per frame from the grown triangle boxes
    const MAXTC = 6000,
      tcC = new Int16Array(MAXTC),
      tcT = new Int32Array(MAXTC);
    let ntc = 0;

    function setTargetFrame(t0a, t1a) {
      tg0.set(t0a);
      tg1.set(t1a);
      for (let i = 0; i < 3 * n; i++) tv[i] = (t1a[i] - t0a[i]) * 60;
    }
    // hard sync: the state becomes the target (velocity = the target's)
    function sync(target, targetNext) {
      x.set(target);
      for (let i = 0; i < 3 * n; i++) vel[i] = (targetNext[i] - target[i]) * 60;
    }
    function normals(p) {
      nrm.fill(0);
      for (let t = 0; t < nt; t++) {
        const a = 3 * T[3 * t],
          b = 3 * T[3 * t + 1],
          c = 3 * T[3 * t + 2];
        const e1x = p[b] - p[a],
          e1y = p[b + 1] - p[a + 1],
          e1z = p[b + 2] - p[a + 2],
          e2x = p[c] - p[a],
          e2y = p[c + 1] - p[a + 1],
          e2z = p[c + 2] - p[a + 2];
        const nx = e1y * e2z - e1z * e2y,
          ny = e1z * e2x - e1x * e2z,
          nz = e1x * e2y - e1y * e2x;
        for (const o of [a, b, c]) {
          nrm[o] += nx;
          nrm[o + 1] += ny;
          nrm[o + 2] += nz;
        }
      }
      for (let i = 0; i < n; i++) {
        const o = 3 * i,
          l = Math.sqrt(nrm[o] * nrm[o] + (nrm[o + 1]) ** 2 + (nrm[o + 2]) ** 2) || 1;
        nrm[o] /= l;
        nrm[o + 1] /= l;
        nrm[o + 2] /= l;
      }
    }
    // dihedral angle of bending element k at positions p (signed, about a→b, positive when it folds toward the normal of t0)
    function dihedral(p, a, b, c, d, out) {
      const ax = p[a],
        ay = p[a + 1],
        az = p[a + 2];
      const ex = p[b] - ax,
        ey = p[b + 1] - ay,
        ez = p[b + 2] - az;
      const cx = p[c] - ax,
        cy = p[c + 1] - ay,
        cz = p[c + 2] - az;
      const dx = p[d] - ax,
        dy = p[d + 1] - ay,
        dz = p[d + 2] - az;
      // n1 = e × (c − a) (triangle a, b, c), n2 = (d − a) × e (triangle b, a, d)
      const n1x = ey * cz - ez * cy,
        n1y = ez * cx - ex * cz,
        n1z = ex * cy - ey * cx;
      const n2x = dy * ez - dz * ey,
        n2y = dz * ex - dx * ez,
        n2z = dx * ey - dy * ex;
      const el = Math.sqrt(ex * ex + ey * ey + ez * ez);
      const n1l2 = n1x * n1x + n1y * n1y + n1z * n1z,
        n2l2 = n2x * n2x + n2y * n2y + n2z * n2z;
      if (n1l2 < 1e-20 || n2l2 < 1e-20 || el < 1e-9) return false;
      const cs = n1x * n2x + n1y * n2y + n1z * n2z;
      const cr = ((n1y * n2z - n1z * n2y) * ex + (n1z * n2x - n1x * n2z) * ey + (n1x * n2y - n1y * n2x) * ez) / el;
      out[0] = Math.atan2(cr, cs);
      // gradients (Bridson et al. 2003 / Wardetzky et al. 2007)
      const s1 = el / n1l2,
        s2 = el / n2l2;
      out[1] = -n1x * s1;
      out[2] = -n1y * s1;
      out[3] = -n1z * s1; // ∂θ/∂c
      out[4] = -n2x * s2;
      out[5] = -n2y * s2;
      out[6] = -n2z * s2; // ∂θ/∂d
      const e2 = el * el;
      const tc = (cx * ex + cy * ey + cz * ez) / e2,
        td = (dx * ex + dy * ey + dz * ez) / e2;
      // ∂θ/∂a = (tc − 1)·∂θ/∂c·(−1)… written out: ga = (1 − tc) gc' + (1 − td) gd' with the signs of the c, d terms
      out[7] = -((1 - tc) * out[1] + (1 - td) * out[4]);
      out[8] = -((1 - tc) * out[2] + (1 - td) * out[5]);
      out[9] = -((1 - tc) * out[3] + (1 - td) * out[6]);
      out[10] = -(tc * out[1] + td * out[4]);
      out[11] = -(tc * out[2] + td * out[5]);
      out[12] = -(tc * out[3] + td * out[6]);
      return true;
    }
    const DG = new Float64Array(13);
    function restAngles(p, out) {
      for (let k = 0; k < nb; k++) {
        if (dihedral(p, 3 * bI[4 * k], 3 * bI[4 * k + 1], 3 * bI[4 * k + 2], 3 * bI[4 * k + 3], DG)) out[k] = DG[0];
        else out[k] = 0;
      }
    }
    // inputs for one frame (frame start values are the previous frame's end values)
    // holds: [{w0, w1 per-vertex weights arrays not needed: centre (target space), radius, weight, offset0, offset1}]
    const holdSpec = [];
    for (let k = 0; k < MAXH; k++) holdSpec.push({ cx: 0, cy: 0, cz: 0, r: 0.015, a: 0 });
    function setHolds(list) {
      // list: [{c:[x,y,z] (target-space centre at frame end), r, a (0..1), off0:[3], off1:[3]}]
      nh = Math.min(MAXH, list.length);
      held.fill(0);
      for (let k = 0; k < nh; k++) {
        const L = list[k];
        hOff0.set(L.off0, 3 * k);
        hOff1.set(L.off1, 3 * k);
        const r = L.r,
          r0 = r * 0.55;
        let c = 0;
        for (let i = 0; i < n; i++) {
          const dx = tg1[3 * i] - L.c[0],
            dy = tg1[3 * i + 1] - L.c[1],
            dz = tg1[3 * i + 2] - L.c[2];
          const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (d >= r) continue;
          const s = d <= r0 ? 1 : 1 - smooth((d - r0) / (r - r0));
          hIdx[k * n + c] = i;
          hW[k * n + c] = L.a * s;
          c++;
        }
        hCnt[k] = c;
        for (let j = 0; j < c; j++) if (hW[k * n + j] > held[hIdx[k * n + j]]) held[hIdx[k * n + j]] = hW[k * n + j];
      }
    }
    function setCapsules(c0, c1, count, shrunk) {
      nc = Math.min(MAXC, count);
      if (shrunk) capShr.set(shrunk.subarray(0, nc));
      else for (let c = 0; c < nc; c++) capShr[c] = c1[7 * c + 6];
      cap0.set(c0.subarray(0, nc * 7));
      cap1.set(c1.subarray(0, nc * 7));
    }
    function setGuidance(freq) {
      gf.set(freq);
    }
    function setEnv(o) {
      Object.assign(env, o);
    }
    const smooth = (s) => (s <= 0 ? 0 : s >= 1 ? 1 : s * s * (3 - 2 * s));

    // ---- self-contact candidates: triangles hashed by their (frame-start) boxes grown by the margin ----
    const sideTmp = new Float64Array(4);
    function ptTri(p, i, ta, tb, tc, out) {
      // signed distance of point i to triangle (ta, tb, tc) along its normal, and whether its projection is inside
      const ax = p[ta],
        ay = p[ta + 1],
        az = p[ta + 2];
      const e1x = p[tb] - ax,
        e1y = p[tb + 1] - ay,
        e1z = p[tb + 2] - az,
        e2x = p[tc] - ax,
        e2y = p[tc + 1] - ay,
        e2z = p[tc + 2] - az;
      let nx = e1y * e2z - e1z * e2y,
        ny = e1z * e2x - e1x * e2z,
        nz = e1x * e2y - e1y * e2x;
      const nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
      if (nl < 1e-14) return false;
      nx /= nl;
      ny /= nl;
      nz /= nl;
      const qx = p[i] - ax,
        qy = p[i + 1] - ay,
        qz = p[i + 2] - az;
      const d = qx * nx + qy * ny + qz * nz;
      // barycentric of the projection
      const d00 = e1x * e1x + e1y * e1y + e1z * e1z,
        d01 = e1x * e2x + e1y * e2y + e1z * e2z,
        d11 = e2x * e2x + e2y * e2y + e2z * e2z,
        d20 = qx * e1x + qy * e1y + qz * e1z,
        d21 = qx * e2x + qy * e2y + qz * e2z;
      const den = d00 * d11 - d01 * d01;
      const bv = (d11 * d20 - d01 * d21) / den,
        bw = (d00 * d21 - d01 * d20) / den,
        bu = 1 - bv - bw;
      out[0] = d;
      out[1] = bu;
      out[2] = bv;
      out[3] = bw;
      return true;
    }
    // vertex rings (for skipping the triangles next to a vertex)
    const ringS = new Int32Array(n + 1),
      ringL = [];
    {
      const sets = [];
      for (let i = 0; i < n; i++) sets.push(new Set());
      for (let t = 0; t < nt; t++)
        for (let k = 0; k < 3; k++) for (let j = 0; j < 3; j++) if (j !== k) sets[T[3 * t + k]].add(T[3 * t + j]);
      for (let i = 0; i < n; i++) {
        ringS[i] = ringL.length;
        for (const j of sets[i]) ringL.push(j);
      }
      ringS[n] = ringL.length;
    }
    const stackN = new Int32Array(n);
    const ringA = Int32Array.from(ringL),
      mark = new Int32Array(n),
      POOL = nt * 12,
      eT = new Int32Array(POOL),
      eNext = new Int32Array(POOL);
    function buildPairs(margin) {
      np = 0;
      hHead.fill(-1);
      const p = x;
      let ne = 0;
      // every triangle goes into each cell its grown box touches; a vertex then looks in its own cell only
      for (let t = 0; t < nt; t++) {
        const a = 3 * T[3 * t],
          b = 3 * T[3 * t + 1],
          c = 3 * T[3 * t + 2];
        for (let k = 0; k < 3; k++) {
          tBox[6 * t + k] = Math.min(p[a + k], p[b + k], p[c + k]) - margin;
          tBox[6 * t + 3 + k] = Math.max(p[a + k], p[b + k], p[c + k]) + margin;
        }
        const x0 = Math.floor(tBox[6 * t] / CELL),
          x1 = Math.floor(tBox[6 * t + 3] / CELL),
          y0 = Math.floor(tBox[6 * t + 1] / CELL),
          y1 = Math.floor(tBox[6 * t + 4] / CELL),
          z0 = Math.floor(tBox[6 * t + 2] / CELL),
          z1 = Math.floor(tBox[6 * t + 5] / CELL);
        for (let ix = x0; ix <= x1; ix++)
          for (let iy = y0; iy <= y1; iy++)
            for (let iz = z0; iz <= z1; iz++) {
              if (ne >= POOL) continue;
              const hsh = (((ix * 73856093) ^ (iy * 19349663) ^ (iz * 83492791)) >>> 0) % HS;
              eT[ne] = t;
              eNext[ne] = hHead[hsh];
              hHead[hsh] = ne++;
            }
      }
      // Only the nearest layer on each side is kept: the layers beyond it are kept apart through it.
      // stackN counts the other layers the fold chain has pressed against this point (a pressed stack is stiff).
      for (let i = 0; i < n; i++) {
        let sN = 0,
          sD = 0;
        let bestP = -1,
          bestN = -1,
          dP = 1,
          dN = 1;
        const o = 3 * i,
          px = p[o],
          py = p[o + 1],
          pz = p[o + 2];
        mark[i] = i + 1;
        for (let r = ringS[i]; r < ringS[i + 1]; r++) mark[ringA[r]] = i + 1;
        const ix = Math.floor(px / CELL),
          iy = Math.floor(py / CELL),
          iz = Math.floor(pz / CELL);
        const hsh = (((ix * 73856093) ^ (iy * 19349663) ^ (iz * 83492791)) >>> 0) % HS;
        for (let e = hHead[hsh]; e >= 0; e = eNext[e]) {
          const t = eT[e];
          if (px < tBox[6 * t] || px > tBox[6 * t + 3] || py < tBox[6 * t + 1] || py > tBox[6 * t + 4] || pz < tBox[6 * t + 2] || pz > tBox[6 * t + 5]) continue;
          // the triangles touching i or its ring (the crease apex region) are skipped
          if (mark[T[3 * t]] === i + 1 || mark[T[3 * t + 1]] === i + 1 || mark[T[3 * t + 2]] === i + 1) continue;
          // the side: from the fold chain where the two are stacked there, else from the current state
          let s = 0,
            dd = 1;
          const ta = 3 * T[3 * t],
            tb = 3 * T[3 * t + 1],
            tc = 3 * T[3 * t + 2];
          if (ptTri(tg0, o, ta, tb, tc, sideTmp) && Math.abs(sideTmp[0]) < 0.004 && sideTmp[1] > -0.2 && sideTmp[2] > -0.2 && sideTmp[3] > -0.2) {
            s = sideTmp[0] >= 0 ? 1 : -1;
            dd = Math.abs(sideTmp[0]);
            // distinct layers: a point over a vertex of the layer below is inside several of its triangles at one depth
            if (dd < 0.003 && sideTmp[1] > -0.01 && sideTmp[2] > -0.01 && sideTmp[3] > -0.01) {
              if (sN === 0) {
                sN = 1;
                sD = sideTmp[0];
              } else if (Math.abs(sideTmp[0] - sD) > 0.00015) sN = 2;
            }
          } else if (ptTri(p, o, ta, tb, tc, sideTmp) && sideTmp[1] > -0.1 && sideTmp[2] > -0.1 && sideTmp[3] > -0.1 && Math.abs(sideTmp[0]) < 0.006) {
            s = sideTmp[0] >= 0 ? 1 : -1;
            dd = Math.abs(sideTmp[0]) + 0.002; // a stacked pair of the fold chain wins over a passing one
          }
          if (s > 0 && dd < dP) {
            dP = dd;
            bestP = t;
          } else if (s < 0 && dd < dN) {
            dN = dd;
            bestN = t;
          }
        }
        stackN[i] = sN;
        if (bestP >= 0 && np < MAXP) {
          pV[np] = i;
          pT[np] = bestP;
          pS[np] = 1;
          np++;
        }
        if (bestN >= 0 && np < MAXP) {
          pV[np] = i;
          pT[np] = bestN;
          pS[np] = -1;
          np++;
        }
      }
      stats.selfPairs = Math.max(stats.selfPairs, np);
    }
    function solveSelf(h) {
      const p = x,
        th = P.thick;
      for (let k = 0; k < np; k++) {
        const i = 3 * pV[k],
          t = pT[k],
          ta = 3 * T[3 * t],
          tb = 3 * T[3 * t + 1],
          tc = 3 * T[3 * t + 2];
        if (!ptTri(p, i, ta, tb, tc, sideTmp)) continue;
        const bu = sideTmp[1],
          bv = sideTmp[2],
          bw = sideTmp[3];
        if (bu < -0.02 || bv < -0.02 || bw < -0.02) continue;
        const s = pS[k],
          C = s * sideTmp[0] - th;
        if (C >= 0) continue;
        if (C < -0.01) continue; // a deep pair is a false candidate (the layers are not stacked here)
        // normal
        const ax = p[ta],
          ay = p[ta + 1],
          az = p[ta + 2];
        let nx = (p[tb + 1] - ay) * (p[tc + 2] - az) - (p[tb + 2] - az) * (p[tc + 1] - ay),
          ny = (p[tb + 2] - az) * (p[tc] - ax) - (p[tb] - ax) * (p[tc + 2] - az),
          nz = (p[tb] - ax) * (p[tc + 1] - ay) - (p[tb + 1] - ay) * (p[tc] - ax);
        const nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
        nx *= s / nl;
        ny *= s / nl;
        nz *= s / nl;
        const wi = w[pV[k]],
          wa = w[T[3 * t]],
          wb = w[T[3 * t + 1]],
          wc = w[T[3 * t + 2]];
        const den = wi + bu * bu * wa + bv * bv * wb + bw * bw * wc;
        const lam = -C / den;
        p[i] += nx * lam * wi;
        p[i + 1] += ny * lam * wi;
        p[i + 2] += nz * lam * wi;
        for (const [o, bb, ww] of [[ta, bu, wa], [tb, bv, wb], [tc, bw, wc]]) {
          p[o] -= nx * lam * bb * ww;
          p[o + 1] -= ny * lam * bb * ww;
          p[o + 2] -= nz * lam * bb * ww;
        }
        stats.selfHits++;
        // friction between the layers: damp the relative tangential motion of this substep
        const rx = p[i] - xp[i] - (bu * (p[ta] - xp[ta]) + bv * (p[tb] - xp[tb]) + bw * (p[tc] - xp[tc])),
          ry = p[i + 1] - xp[i + 1] - (bu * (p[ta + 1] - xp[ta + 1]) + bv * (p[tb + 1] - xp[tb + 1]) + bw * (p[tc + 1] - xp[tc + 1])),
          rz = p[i + 2] - xp[i + 2] - (bu * (p[ta + 2] - xp[ta + 2]) + bv * (p[tb + 2] - xp[tb + 2]) + bw * (p[tc + 2] - xp[tc + 2]));
        const rn = rx * nx + ry * ny + rz * nz,
          tx = rx - rn * nx,
          ty = ry - rn * ny,
          tz = rz - rn * nz,
          tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
        if (tl > 1e-12) {
          const f = Math.min(1, (P.muSelf * -C) / tl) * (wi / den);
          p[i] -= tx * f;
          p[i + 1] -= ty * f;
          p[i + 2] -= tz * f;
        }
      }
    }

    // ---- one frame of 1/60 s ----
    const tmp13 = new Float64Array(13);
    function frame() {
      const ns_ = P.substeps,
        h = 1 / 60 / ns_,
        h2 = h * h;
      x0.set(x);
      normals(x);
      // self-contact candidates for this frame (margin: the fastest point moves ≲ 2 cm per frame)
      buildPairs(0.006);
      buildTriCaps();
      for (let sub = 0; sub < ns_; sub++) {
        const s = (sub + 1) / ns_;
        // inputs at the end of this substep
        for (let i = 0; i < 3 * n; i++) tg[i] = tg0[i] + (tg1[i] - tg0[i]) * s;
        for (let i = 0; i < nc * 7; i++) capS[i] = cap0[i] + (cap1[i] - cap0[i]) * s;
        // predict
        const damp = Math.exp(-P.drag * h);
        for (let i = 0; i < n; i++) {
          const o = 3 * i;
          vel[o + 1] -= 9.81 * h;
          // quadratic air drag across the cloth
          const vn = vel[o] * nrm[o] + vel[o + 1] * nrm[o + 1] + vel[o + 2] * nrm[o + 2];
          const k = Math.min(1, (0.5 * P.rhoAir * P.cd * Math.abs(vn) * area[i] * w[i]) * h);
          vel[o] = (vel[o] - nrm[o] * vn * k) * damp;
          vel[o + 1] = (vel[o + 1] - nrm[o + 1] * vn * k) * damp;
          vel[o + 2] = (vel[o + 2] - nrm[o + 2] * vn * k) * damp;
          xp[o] = x[o];
          xp[o + 1] = x[o + 1];
          xp[o + 2] = x[o + 2];
          x[o] += vel[o] * h;
          x[o + 1] += vel[o + 1] * h;
          x[o + 2] += vel[o + 2] * h;
        }
        // stretch
        for (let k = 0; k < ns; k++) {
          const a = 3 * sA[k],
            b = 3 * sB[k];
          const dx = x[b] - x[a],
            dy = x[b + 1] - x[a + 1],
            dz = x[b + 2] - x[a + 2];
          const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (l < 1e-12) continue;
          const wa = w[sA[k]],
            wb = w[sB[k]];
          const C = l - sL[k],
            lam = -C / (wa + wb + sC[k] / h2);
          const fx = (dx / l) * lam,
            fy = (dy / l) * lam,
            fz = (dz / l) * lam;
          x[a] -= fx * wa;
          x[a + 1] -= fy * wa;
          x[a + 2] -= fz * wa;
          x[b] += fx * wb;
          x[b + 1] += fy * wb;
          x[b + 2] += fz * wb;
        }
        // bending toward the fold chain's angles
        for (let k = 0; k < nb; k++) {
          const ia = bI[4 * k],
            ib = bI[4 * k + 1],
            ic = bI[4 * k + 2],
            id = bI[4 * k + 3];
          const a = 3 * ia,
            b = 3 * ib,
            c = 3 * ic,
            d = 3 * id;
          if (!dihedral(x, a, b, c, d, tmp13)) continue;
          const rest = bRest[k] + (bRest1[k] - bRest[k]) * s;
          let C = tmp13[0] - rest;
          if (C > Math.PI) C -= 2 * Math.PI;
          else if (C < -Math.PI) C += 2 * Math.PI;
          const alpha = bAlpha[k];
          const g = tmp13;
          const wa = w[ia],
            wb = w[ib],
            wc = w[ic],
            wd = w[id];
          const den = wc * (g[1] * g[1] + g[2] * g[2] + g[3] * g[3]) + wd * (g[4] * g[4] + g[5] * g[5] + g[6] * g[6]) + wa * (g[7] * g[7] + g[8] * g[8] + g[9] * g[9]) + wb * (g[10] * g[10] + g[11] * g[11] + g[12] * g[12]);
          if (den < 1e-12) continue;
          const lam = -C / (den + alpha / h2);
          x[c] += g[1] * lam * wc;
          x[c + 1] += g[2] * lam * wc;
          x[c + 2] += g[3] * lam * wc;
          x[d] += g[4] * lam * wd;
          x[d + 1] += g[5] * lam * wd;
          x[d + 2] += g[6] * lam * wd;
          x[a] += g[7] * lam * wa;
          x[a + 1] += g[8] * lam * wa;
          x[a + 2] += g[9] * lam * wa;
          x[b] += g[10] * lam * wb;
          x[b + 1] += g[11] * lam * wb;
          x[b + 2] += g[12] * lam * wb;
        }
        // guidance toward the target (position part of a damped spring of frequency gf)
        // the correction is speed-limited, so a guidance that switches on never yanks the cloth
        const gmax = P.gVmax * h;
        for (let i = 0; i < n; i++) {
          const om = 2 * Math.PI * (stackN[i] >= 2 && gf[i] < P.fStack ? P.fStack : gf[i]),
            k = (om * om * h2) / (1 + om * om * h2);
          if (k <= 0) continue;
          const o = 3 * i;
          let cx = (tg[o] - x[o]) * k,
            cy = (tg[o + 1] - x[o + 1]) * k,
            cz = (tg[o + 2] - x[o + 2]) * k;
          const cl = Math.sqrt(cx * cx + cy * cy + cz * cz);
          if (cl > gmax) {
            const f = gmax / cl;
            cx *= f;
            cy *= f;
            cz *= f;
          }
          x[o] += cx;
          x[o + 1] += cy;
          x[o + 2] += cz;
        }
        // holds: the held cloth goes where the real fingers are (target shape around the contact, shifted)
        for (let q = 0; q < nh; q++) {
          const ox = hOff0[3 * q] + (hOff1[3 * q] - hOff0[3 * q]) * s,
            oy = hOff0[3 * q + 1] + (hOff1[3 * q + 1] - hOff0[3 * q + 1]) * s,
            oz = hOff0[3 * q + 2] + (hOff1[3 * q + 2] - hOff0[3 * q + 2]) * s;
          const hmax = P.hVmax * h;
          for (let j = 0; j < hCnt[q]; j++) {
            const a = hW[q * n + j];
            if (a <= 0) continue;
            const o = 3 * hIdx[q * n + j];
            let cx = (tg[o] + ox - x[o]) * a,
              cy = (tg[o + 1] + oy - x[o + 1]) * a,
              cz = (tg[o + 2] + oz - x[o + 2]) * a;
            const cl = Math.sqrt(cx * cx + cy * cy + cz * cz);
            if (cl > hmax) {
              const f = hmax / cl;
              cx *= f;
              cy *= f;
              cz *= f;
            }
            x[o] += cx;
            x[o + 1] += cy;
            x[o + 2] += cz;
          }
        }
        // self-contact, then the body, then the layers again (a finger pushing the bottom layer must lift the stack)
        const selfNow = sub % P.selfEvery === P.selfEvery - 1;
        if (selfNow) solveSelf(h);
        collide(s, selfNow);
      }
      // velocities from positions, and the velocity part of the guidance spring
      // (done per substep in the loop below would be more exact; once per frame keeps it cheap)
      const hf = 1 / 60;
      for (let i = 0; i < n; i++) {
        const om = 2 * Math.PI * (stackN[i] >= 2 && gf[i] < P.fStack ? P.fStack : gf[i]);
        const kd = 1 - Math.exp(-2 * P.zeta * om * hf);
        const o = 3 * i;
        vel[o] += (tv[o] - vel[o]) * kd;
        vel[o + 1] += (tv[o + 1] - vel[o + 1]) * kd;
        vel[o + 2] += (tv[o + 2] - vel[o + 2]) * kd;
      }
    }
    // the velocity of each substep must come from positions; collide() is called at the end of each substep
    function buildTriCaps() {
      ntc = 0;
      for (let c = 0; c < nc; c++) {
        const C = 7 * c,
          r = Math.max(cap0[C + 6], cap1[C + 6]);
        if (!(r > 0.001) || r > 0.0125) continue;
        const g = r + 0.01;
        const x0b = Math.min(cap0[C], cap0[C + 3], cap1[C], cap1[C + 3]) - g,
          x1b = Math.max(cap0[C], cap0[C + 3], cap1[C], cap1[C + 3]) + g,
          y0b = Math.min(cap0[C + 1], cap0[C + 4], cap1[C + 1], cap1[C + 4]) - g,
          y1b = Math.max(cap0[C + 1], cap0[C + 4], cap1[C + 1], cap1[C + 4]) + g,
          z0b = Math.min(cap0[C + 2], cap0[C + 5], cap1[C + 2], cap1[C + 5]) - g,
          z1b = Math.max(cap0[C + 2], cap0[C + 5], cap1[C + 2], cap1[C + 5]) + g;
        for (let t = 0; t < nt && ntc < MAXTC; t++) {
          const b = 6 * t;
          if (tBox[b + 3] < x0b || tBox[b] > x1b || tBox[b + 4] < y0b || tBox[b + 1] > y1b || tBox[b + 5] < z0b || tBox[b + 2] > z1b) continue;
          tcC[ntc] = c;
          tcT[ntc++] = t;
        }
      }
    }
    // the triangle's centroid and edge midpoints are pushed out of the finger capsules; the push is shared by the corners
    // in proportion to their barycentric weights (a point constraint on the triangle)
    const TQW = [1 / 3, 1 / 3, 0.5, 0.5, 0, 0.5, 0.5, 0];
    function collideTriCaps() {
      const mg = P.capMargin;
      for (let k = 0; k < ntc; k++) {
        const c = tcC[k],
          t = tcT[k],
          C = 7 * c;
        if (!(capS[C + 6] > 0.001)) continue;
        // mode 3: only the digits that are not holding the cloth (a holding digit's volume is shrunk by the settle: it is
        // meant to be in the cloth, between the layers)
        if (P.triCaps === 3 && capShr[c] < 0.9 * capS[C + 6]) continue;
        const ia = T[3 * t],
          ib = T[3 * t + 1],
          ic = T[3 * t + 2];
        // only where the grip places nothing (a held triangle is where the hand expects it)
        if (P.triCaps !== 2 ? held[ia] >= 0.5 && held[ib] >= 0.5 && held[ic] >= 0.5 : held[ia] > 0.05 || held[ib] > 0.05 || held[ic] > 0.05) {
          if (P.triCaps === 1 && capShr[c] > 0.001) {
            /* fall through with the shrunk radius */
          } else continue;
        }
        const allHeld = held[ia] >= 0.5 && held[ib] >= 0.5 && held[ic] >= 0.5;
        const rr = allHeld ? capShr[c] + mg : capS[C + 6] + mg;
        if (!rr) continue;
        const ax = capS[C],
          ay = capS[C + 1],
          az = capS[C + 2],
          bx = capS[C + 3] - ax,
          by = capS[C + 4] - ay,
          bz = capS[C + 5] - az,
          bb = bx * bx + by * by + bz * bz;
        const a = 3 * ia,
          b = 3 * ib,
          cc = 3 * ic;
        for (let q = 0; q < 4; q++) {
          const wa = TQW[2 * q],
            wb = TQW[2 * q + 1],
            wc = 1 - wa - wb;
          const px = x[a] * wa + x[b] * wb + x[cc] * wc,
            py = x[a + 1] * wa + x[b + 1] * wb + x[cc + 1] * wc,
            pz = x[a + 2] * wa + x[b + 2] * wb + x[cc + 2] * wc;
          const qx = px - ax,
            qy = py - ay,
            qz = pz - az;
          let u = bb > 1e-12 ? (qx * bx + qy * by + qz * bz) / bb : 0;
          u = u < 0 ? 0 : u > 1 ? 1 : u;
          let dx = qx - bx * u,
            dy = qy - by * u,
            dz = qz - bz * u;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 >= rr * rr) continue;
          const d = Math.sqrt(d2);
          if (d < 1e-9) {
            dx = nrm[a];
            dy = nrm[a + 1];
            dz = nrm[a + 2];
          } else {
            dx /= d;
            dy /= d;
            dz /= d;
          }
          const ma = w[ia],
            mb = w[ib],
            mc = w[ic],
            den = wa * wa * ma + wb * wb * mb + wc * wc * mc;
          if (!(den > 0)) continue;
          const lam = (rr - d) / den;
          x[a] += dx * lam * wa * ma;
          x[a + 1] += dy * lam * wa * ma;
          x[a + 2] += dz * lam * wa * ma;
          x[b] += dx * lam * wb * mb;
          x[b + 1] += dy * lam * wb * mb;
          x[b + 2] += dz * lam * wb * mb;
          x[cc] += dx * lam * wc * mc;
          x[cc + 1] += dy * lam * wc * mc;
          x[cc + 2] += dz * lam * wc * mc;
          stats.triCapHits++;
        }
      }
    }
    function collide(s, selfAgain) {
      const h = 1 / 60 / P.substeps;
      const mg = P.capMargin;
      for (let c = 0; c < nc; c++) {
        const C = 7 * c,
          r = capS[C + 6] + mg,
          rS = capShr[c] > 0.001 ? capShr[c] + mg : 0;
        if (!(capS[C + 6] > 0.001)) continue;
        const ax = capS[C],
          ay = capS[C + 1],
          az = capS[C + 2],
          bx = capS[C + 3] - ax,
          by = capS[C + 4] - ay,
          bz = capS[C + 5] - az,
          bb = bx * bx + by * by + bz * bz;
        // the capsule's motion during this substep (for friction): end minus start of the substep
        const s0 = s - 1 / P.substeps;
        const dax = (cap1[C] - cap0[C]) / P.substeps,
          day = (cap1[C + 1] - cap0[C + 1]) / P.substeps,
          daz = (cap1[C + 2] - cap0[C + 2]) / P.substeps,
          dbx = (cap1[C + 3] - cap0[C + 3]) / P.substeps,
          dby = (cap1[C + 4] - cap0[C + 4]) / P.substeps,
          dbz = (cap1[C + 5] - cap0[C + 5]) / P.substeps;
        void s0;
        const x0b = Math.min(ax, ax + bx) - r,
          x1b = Math.max(ax, ax + bx) + r,
          y0b = Math.min(ay, ay + by) - r,
          y1b = Math.max(ay, ay + by) + r,
          z0b = Math.min(az, az + bz) - r,
          z1b = Math.max(az, az + bz) + r;
        for (let i = 0; i < n; i++) {
          const o = 3 * i,
            px = x[o],
            py = x[o + 1],
            pz = x[o + 2];
          if (px < x0b || px > x1b || py < y0b || py > y1b || pz < z0b || pz > z1b) continue;
          // a held point is placed by the grip: only the settle's shrunk volume keeps it out of the holding fingers
          const rr = held[i] >= 0.5 ? rS : r;
          if (!rr) continue;
          const qx = px - ax,
            qy = py - ay,
            qz = pz - az;
          let u = bb > 1e-12 ? (qx * bx + qy * by + qz * bz) / bb : 0;
          u = u < 0 ? 0 : u > 1 ? 1 : u;
          let dx = qx - bx * u,
            dy = qy - by * u,
            dz = qz - bz * u;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 >= rr * rr) continue;
          const d = Math.sqrt(d2);
          if (d < 1e-9) {
            dx = nrm[o];
            dy = nrm[o + 1];
            dz = nrm[o + 2];
          } else {
            dx /= d;
            dy /= d;
            dz /= d;
          }
          const pen = rr - d;
          x[o] += dx * pen;
          x[o + 1] += dy * pen;
          x[o + 2] += dz * pen;
          stats.capHits++;
          // friction: the cloth point moves with the skin unless it slides (Coulomb, position level)
          const mx = dax + (dbx - dax) * u,
            my = day + (dby - day) * u,
            mz = daz + (dbz - daz) * u;
          const rx = x[o] - xp[o] - mx,
            ry = x[o + 1] - xp[o + 1] - my,
            rz = x[o + 2] - xp[o + 2] - mz;
          const rn = rx * dx + ry * dy + rz * dz,
            tx = rx - rn * dx,
            ty = ry - rn * dy,
            tz = rz - rn * dz,
            tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
          if (tl > 1e-12) {
            const f = Math.min(1, (P.muCap * pen) / tl);
            x[o] -= tx * f;
            x[o + 1] -= ty * f;
            x[o + 2] -= tz * f;
          }
        }
      }
      if (P.triCaps) collideTriCaps();
      // lap (height field in host space), trunk column, floor
      const E = env;
      for (let i = 0; i < n; i++) {
        const o = 3 * i;
        if (x[o + 1] < 0.0005) x[o + 1] = 0.0005;
        if (E.lap) {
          const hx = x[o] * E.MX,
            hz = x[o + 2] - E.HZ;
          const fx = (hx - E.lapX0) / E.lapD,
            fz = (hz - E.lapZ0) / E.lapD;
          if (fx >= 0 && fz >= 0 && fx < E.lapNX - 1 && fz < E.lapNZ - 1) {
            const ix = Math.floor(fx),
              iz = Math.floor(fz),
              ax = fx - ix,
              az = fz - iz,
              L = E.lap,
              W = E.lapNX;
            const y = (L[iz * W + ix] * (1 - ax) + L[iz * W + ix + 1] * ax) * (1 - az) + (L[(iz + 1) * W + ix] * (1 - ax) + L[(iz + 1) * W + ix + 1] * ax) * az;
            const top = y + 0.003; // the kimono's surface over the lap line
            if (y > 0 && x[o + 1] < top) {
              const pen = top - x[o + 1];
              x[o + 1] = top;
              const tx = x[o] - xp[o],
                tz = x[o + 2] - xp[o + 2],
                tl = Math.sqrt(tx * tx + tz * tz);
              if (tl > 1e-12) {
                const f = Math.min(1, (P.muLap * pen) / tl);
                x[o] -= tx * f;
                x[o + 2] -= tz * f;
              }
            }
          }
        }
        // trunk (host space ellipse column about the hip, turned with the torso)
        const hx = x[o] * E.MX - E.hip[0],
          hy = x[o + 1] - E.hip[1],
          hz = x[o + 2] - E.HZ - E.hip[2];
        // rotate by the inverse torso quaternion
        const qx = -E.tq[0],
          qy = -E.tq[1],
          qz = -E.tq[2],
          qw = E.tq[3];
        const ix_ = qw * hx + qy * hz - qz * hy,
          iy_ = qw * hy + qz * hx - qx * hz,
          iz_ = qw * hz + qx * hy - qy * hx,
          iw_ = -qx * hx - qy * hy - qz * hz;
        const lx = ix_ * qw + iw_ * -qx + iy_ * -qz - iz_ * -qy,
          ly = iy_ * qw + iw_ * -qy + iz_ * -qx - ix_ * -qz,
          lz = iz_ * qw + iw_ * -qz + ix_ * -qy - iy_ * -qx;
        const TR = E.trunk,
          ra = TR.a + 0.004,
          rb = TR.b + 0.004;
        if (ly > TR.y0 && ly < TR.y1) {
          const kk = Math.sqrt((lx * lx) / (ra * ra) + (lz * lz) / (rb * rb));
          if (kk < 1 && kk > 1e-6) {
            // scale out to the ellipse along the ray from the axis, in the torso frame, then back
            const sx = lx / kk - lx,
              sz = lz / kk - lz;
            // local push (sx, 0, sz) -> host by the torso quaternion
            const vx = sx,
              vy = 0,
              vz = sz,
              Qx = E.tq[0],
              Qy = E.tq[1],
              Qz = E.tq[2],
              Qw = E.tq[3];
            const jx = Qw * vx + Qy * vz - Qz * vy,
              jy = Qw * vy + Qz * vx - Qx * vz,
              jz = Qw * vz + Qx * vy - Qy * vx,
              jw = -Qx * vx - Qy * vy - Qz * vz;
            const wx = jx * Qw + jw * -Qx + jy * -Qz - jz * -Qy,
              wy = jy * Qw + jw * -Qy + jz * -Qx - jx * -Qz,
              wz = jz * Qw + jw * -Qz + jx * -Qy - jy * -Qx;
            x[o] += wx * E.MX;
            x[o + 1] += wy;
            x[o + 2] += wz;
          }
        }
      }
      if (selfAgain) solveSelf(h);
      // velocities of this substep (positions are final for it), capped relative to the target's own motion: a light corner
      // at the end of a chain must not whip faster than a real silk corner does in air
      const vc = P.vCap;
      for (let i = 0; i < n; i++) {
        const o = 3 * i;
        let vx = (x[o] - xp[o]) / h,
          vy = (x[o + 1] - xp[o + 1]) / h,
          vz = (x[o + 2] - xp[o + 2]) / h;
        const rx = vx - tv[o],
          ry = vy - tv[o + 1],
          rz = vz - tv[o + 2],
          rl = Math.sqrt(rx * rx + ry * ry + rz * rz);
        if (rl > vc) {
          const f = 1 - vc / rl;
          vx -= rx * f;
          vy -= ry * f;
          vz -= rz * f;
          x[o] = xp[o] + vx * h;
          x[o + 1] = xp[o + 1] + vy * h;
          x[o + 2] = xp[o + 2] + vz * h;
        }
        vel[o] = vx;
        vel[o + 1] = vy;
        vel[o + 2] = vz;
      }
    }
    const bPress = new Float64Array(nb),
      bAlpha = new Float64Array(nb);
    function setRest(restEnd, press) {
      bRest.set(bRest1);
      bRest1.set(restEnd);
      if (press) bPress.set(press);
      for (let k = 0; k < nb; k++) bAlpha[k] = 1 / ((P.bendB + bPress[k] * P.creaseB) * bK[k]);
    }
    function setRestBoth(r) {
      bRest.set(r);
      bRest1.set(r);
      for (let k = 0; k < nb; k++) bAlpha[k] = 1 / ((P.bendB + bPress[k] * P.creaseB) * bK[k]);
    }
    // snapshot / restore (checkpoints): position + velocity + the rest angles carried between frames
    function snapshot() {
      const s = new Float64Array(6 * n + nb);
      s.set(x, 0);
      s.set(vel, 3 * n);
      s.set(bRest1, 6 * n);
      return s;
    }
    function restore(s) {
      x.set(s.subarray(0, 3 * n));
      vel.set(s.subarray(3 * n, 6 * n));
      bRest1.set(s.subarray(6 * n, 6 * n + nb));
    }
    return { P, M, n, nt, T, nb, bI, stackN, held, bCrease, mass, area, x, vel, nrm, stats, setTargetFrame, sync, setHolds, setCapsules, setGuidance, setEnv, setRest, setRestBoth, restAngles, frame, snapshot, restore, normals, edges: { ns, sA, sB, sL } };
  }
  return { create, buildMesh, DEF, D, SAIL, CLAMP };
})();
if (typeof module !== 'undefined') module.exports = FukusaCloth;
