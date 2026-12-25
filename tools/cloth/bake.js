// Bake the fukusa's cloth physics: run the guided cloth simulation (solver.js) on the hand movements recorded from the
// built page (record.js), turn what it adds to the fold chain into a smooth displacement field, compress it, check it
// against the gates, and write src/data/fukusa-cloth.json (played back by src/js/42-cloth.js).
//   node tools/cloth/record.js shizue && node tools/cloth/record.js ifu     (needs a built page and Playwright)
//   node tools/cloth/bake.js [--work dir] [--out file] [--rec prefix] [--modes 32] [--quick] [--no-write] [--set key=value]
// The result is deterministic: the same recordings give the same file, byte for byte.
'use strict';
const fs = require('fs'),
  path = require('path');
const SOLVER = require('./solver.js');
const L = require('./lib.js');
const { THREE, HAND, HREC, smooth } = L;
const args = process.argv.slice(2);
const opt = (k, d) => {
  const i = args.indexOf('--' + k);
  return i < 0 ? d : args[i + 1];
};
const flag = (k) => args.includes('--' + k);
const set = {};
for (let i = 0; i < args.length; i++)
  if (args[i] === '--set') {
    const [k, v] = args[i + 1].split('=');
    set[k] = isNaN(+v) ? v : +v;
  }
const WORK = path.resolve(opt('work', path.join(__dirname, 'work')));
const OUT = path.resolve(opt('out', path.join(L.root, 'src/data/fukusa-cloth.json')));
const PREFIX = opt('rec', 'rec');
const QUICK = flag('quick');
const log = (...a) => console.log(...a);

// ---- configuration ----
const CFG = Object.assign(
  {
    // simulation (the judged configuration)
    substeps: 24, // per 1/60 s: with the prototype's 6 the cloth stretched like rubber below the grip (the bake has time)
    simFrom: 12.5,
    simTo: 26.8,
    fWeak: 2.5, // Hz: guidance while the cloth hangs (below about 2 Hz the hanging triangle collapses into a curtain)
    handG: 0.9, // near any part of a hand the cloth follows the fold chain: the hand plans were authored against it
    handR: 0.035,
    landPull: 1, // whole-cloth pull to the fold chain where layers are stacked
    land: '19.55,26.55', // (pulls at 23.55 and 24.75 as well made the folded cloth flatten and droop again: pumping)
    holdOffset: 0,
    // The right hand shapes the cloth only where it holds or touches it. From 20.5 s the loose end hangs below the left
    // palm, and the right hand passes close above it twice: as it brings B down, and as the index draws 一. A hand above a
    // hanging corner does not lift it, so there the right hand counts for nothing. (from s, to s) of each change:
    level: '21.85,23.08,23.5,23.68', // the end comes level for B just as fast as the palm sinks to it (it stays where it is in the room; from 22.25 it climbed by 11 mm), and is let go with B
    touch: '24.05,24.92', // the index slides from the pad onto the end to hook it: the strip of cloth it slides over comes up to it (only the strip: the corner beyond keeps hanging)
    touchR: 0.016, // the half width of that strip
    pass: '23.85,24.05', // the right hand has left the cloth ...
    curl: '24.9,25.2', // ... until the index has hooked the end and folds it under ...
    curlLead: 0.25, // ... which reaches the crease this much sooner than the corner
    late: 0.7, // the pull toward the fold chain grows exponentially with the guidance: it only comes in for the last part of a change
    lateFold: 0.45, // (the same for the end's own fold, at the corner)
    droops: '20.4,23.1,23.7,25.3', // the loose end hangs (from, to) twice: a gate that asks for less of it gets less all along, so the end never bobs
    hang2: 0.9, // the second time it hangs a little less: the index finds the end nearly level (its plan is fixed), so the less it hangs the less it has to come up
    // the window of the layer
    t0: 12.9,
    rise: 13.3,
    fall: 25.9,
    t1: 26.55,
    // post-processing
    maskIn: 0.005, // no displacement within 5 mm of a hand ...
    maskOut: 0.035, // ... rising to the full displacement at 35 mm
    capKnee: 0.03, // soft cap of the displacement: free up to 3 cm, never more than 4 cm
    cap: 0.04,
    // the lattice (mesh-local metres)
    hx: 0.025,
    hz: 0.025,
    yLevels: [-0.21, -0.08, 0, 0.08, 0.21],
    muStrain: 0.3, // weight of the cloth's edge lengths in the fit (a strain of 3 % costs as much as 16 mm of misfit)
    fitRounds: 2,
    holdWeight: 150, // points the hand mask keeps at zero count this many times more in the fit
    lamSmooth: 0.0015, // smoothness of the lattice field (per edge, against a total data weight of 1). 0.004 flattened the
    // drooping corner by a third; 0.0008 gave 2 mm more of it but a field of steepness 0.85 and less in the hanging cloth
    lamZero: 2e-5, // pulls nodes no cloth is near toward zero
    timeSmooth: 4, // passes of a 5-tap binomial filter over time (4 passes: about 33 ms)
    modes: 56,
    strainSlack: 0.0003, // m: slack of the strain gate on the tiny edges beside a crease (as in tools/fukusa-test.js)
    maxSteep: 0.85, // the field's steepest change between neighbouring nodes (1 would let it fold space over); about 0.7 here
  },
  set
);
if (opt('modes')) CFG.modes = +opt('modes');

// ---- inputs ----
const TEACHERS = ['shizue', 'ifu'];
const REC = {};
for (const t of TEACHERS) REC[t] = L.loadRecording(WORK, t, PREFIX);
const R0 = REC.shizue;
const { F } = L.chainContext(null);
const fa = R0.fOf(CFG.simFrom),
  fb = R0.fOf(CFG.simTo),
  NS = fb - fa + 1;
// do the two teachers' hands and cloth agree in the window? (they share the rig's hands: one track serves both)
{
  let worst = 0;
  for (let fi = fa; fi <= fb; fi++) {
    const a = REC.shizue.row(fi),
      b = REC.ifu.row(fi);
    for (let k = 1; k < 22; k++) worst = Math.max(worst, Math.abs(a[k] - b[k]));
    for (let si = 0; si < 2; si++) for (let k = 0; k < 84; k++) worst = Math.max(worst, Math.abs(a[HAND + si * HREC + k] - b[HAND + si * HREC + k]));
  }
  log(`inputs: ${NS} frames ${CFG.simFrom}–${CFG.simTo} s; the two teachers differ by at most ${(worst * 1000).toFixed(3)} mm`);
  if (worst > 1e-4) {
    console.error('the teachers\' inputs differ by more than 0.1 mm in the window: this bake stores one track for both');
    process.exit(1);
  }
}

// The right hand's part from 20.5 s on (see `level`, `pass` and `curl` in the configuration): how level the A half (u < 0) is
// made for B, and how much a hand close by counts at all. late > 0 starts a change later, by that share of its span.
const span = (x) => String(x).split(',').map(Number),
  LEVEL = span(CFG.level),
  PASS = span(CFG.pass),
  CURL = span(CFG.curl),
  TOUCH = span(CFG.touch),
  DROOPS = span(CFG.droops);
const ramp = (t, a, b, late) => smooth((t - b) / ((b - a) * (1 - (late || 0))) + 1);
// while the loose end hangs for the first (d = 0) or second time (d = 2)
const hanging = (d, t) => smooth((t - DROOPS[d]) / 0.3 + 1) * (1 - smooth((t - DROOPS[d + 1]) / 0.3));
// (B itself, held by its pinch, only sags by a few millimetres beside it: it comes level in the last 0.3 s before it lands)
const levelled = (t, u) => (u < 0 ? ramp(t, LEVEL[0], LEVEL[1]) : ramp(t, 23.05, 23.35)) - ramp(t, LEVEL[2], LEVEL[3]);
const curled = (t, u, late) => {
  const lead = CFG.curlLead * (1 - smooth((Math.abs(u) - 0.06) / 0.08));
  return ramp(t, CURL[0] - lead, CURL[1] - lead, late);
};
const rightHand = (t, u, late) => {
  const w = 1 - ramp(t, PASS[0], PASS[1]) + curled(t, u, late);
  // the A half: nothing from the moment it leaves the hanging cloth until B arrives
  return u < 0 ? Math.min(w, 1 - ramp(t, 20.5, 20.8) + ramp(t, LEVEL[0], LEVEL[1], late)) : w;
};

// The strip under the index: from the end of the stroke 一 to the place where the index hooks the end. strip(M)(T, i) is the
// distance of vertex i from it, for the positions T of a cloth mesh M.
const strip = (M) => {
  const at = ([x, z]) => {
    let b = 0;
    for (let i = 1; i < M.n; i++) if (Math.hypot(M.mx[i] - x, M.mz[i] - z) < Math.hypot(M.mx[b] - x, M.mz[b] - z)) b = i;
    return 3 * b;
  };
  const a = at(F.FUK_STROKE_1),
    b = at(F.FUK_CURL_Q);
  return (T, i) => {
    let ab = 0,
      ap = 0,
      d = 0;
    for (let c = 0; c < 3; c++) (ab += (T[b + c] - T[a + c]) ** 2), (ap += (T[b + c] - T[a + c]) * (T[3 * i + c] - T[a + c]));
    const s = Math.max(0, Math.min(1, ap / ab));
    for (let c = 0; c < 3; c++) d += (T[3 * i + c] - T[a + c] - s * (T[b + c] - T[a + c])) ** 2;
    return Math.sqrt(d);
  };
};

// ---- 1. the simulation ----
function simulate(R) {
  const sp = { fWeak: CFG.fWeak, triCaps: 3, substeps: CFG.substeps };
  for (const k in SOLVER.DEF) if (k in set && !(k in sp)) sp[k] = set[k];
  const cloth = SOLVER.create(sp);
  const n = cloth.n,
    M = cloth.M;
  log(`simulation: ${n} vertices, ${cloth.nt} triangles, ${cloth.P.substeps} substeps, ${(cloth.P.mass * 1000).toFixed(0)} g`);
  // fold-chain targets of every frame: mesh-local (LT) and stage (TG)
  const LT = new Float32Array(NS * 3 * n),
    TG = new Float64Array(NS * 3 * n);
  for (let k = 0; k < NS; k++) {
    const D = R.row(fa + k),
      lt = LT.subarray(k * 3 * n, (k + 1) * 3 * n);
    L.localTarget(F, D, M.mx, M.mz, lt);
    L.toStage(D, lt, TG.subarray(k * 3 * n, (k + 1) * 3 * n));
  }
  const tgt = (k) => TG.subarray(k * 3 * n, (k + 1) * 3 * n);
  const sm = smooth,
    fe = (t, a, b) => sm((t - a) / (b - a));
  // whole-cloth pulls to the fold chain: only at the sub-stage ends where layers are stacked
  const LAND = String(CFG.land).split(',').map(Number),
    RIN = 0.6,
    ROUT = 0.3;
  const gTime = (t) => {
    let g = 0;
    for (const T of LAND) {
      if (t <= T && t > T - RIN) g = Math.max(g, CFG.landPull * sm((t - (T - RIN)) / RIN));
      else if (t > T && t < T + ROUT) g = Math.max(g, CFG.landPull * (1 - sm((t - T) / ROUT)));
    }
    return g;
  };
  // which side of each fold moves (material membership)
  const MEMBER = [(u, v) => v < 0, (u, v) => Math.abs(v) > SOLVER.SAIL, (u, v) => u > 0, (u, v) => u < -SOLVER.D / 2, (u, v) => u < -0.15, (u, v) => u > -0.075, (u, v) => Math.abs(v) > SOLVER.CLAMP];
  const mem = MEMBER.map((f) => Float64Array.from({ length: n }, (_, i) => (f(M.u[i], M.v[i]) ? 1 : 0)));
  const FWEAK = cloth.P.fWeak,
    FSTRONG = cloth.P.fStrong,
    CONTACT_G = 0.8,
    FOLD_G = 0.65,
    CONTACT_R = 0.04;
  const gfreq = new Float64Array(n),
    gI = new Float64Array(n),
    gR = new Float64Array(n), // the right hand's share, per vertex
    under = strip(M),
    capB = new Float64Array(24 * 7),
    capL = capB.subarray(0, 84),
    capR = capB.subarray(84);
  function guidance(k) {
    const fi = fa + k,
      t = R.tOf(fi),
      D = R.row(fi),
      T = tgt(k);
    gI.fill(gTime(t));
    // a fold being made: the hand is folding that side of the cloth
    const Dp = R.row(fi - 6),
      Dn = R.row(fi + 6);
    for (let f = 1; f < 7; f++) {
      const rate = (Math.abs(Dn[12 + f]) - Math.abs(Dp[12 + f])) / (12 / 60);
      if (rate <= 0.05) continue;
      const act = FOLD_G * sm(rate / 1.0);
      // (the end is curled under only once the index has it, the corner last)
      for (let i = 0; i < n; i++) if (mem[f][i]) gI[i] = Math.max(gI[i], f === 3 ? act * curled(t, M.u[i], CFG.lateFold * sm((Math.abs(M.u[i]) - 0.1) / 0.05)) : act);
    }
    // (the pull grows exponentially with the guidance, so the right hand's comes in late)
    for (let i = 0; i < n; i++) gR[i] = rightHand(t, M.u[i], CFG.late);
    // near the planned hand contacts
    for (let si = 0; si < 2; si++) {
      const o = HAND + si * HREC;
      for (let pi = 0; pi < 2; pi++) {
        const q = o + 84 + 12 * pi,
          w = D[q],
          kind = D[q + 2],
          bs = D[o + 108],
          wb = pi === 0 ? (D[o + 115] ? bs : 0) : D[o + 115] && bs < 1 ? 1 - bs : 0,
          ww = w * wb;
        if (!(ww > 0) || kind === 0) continue;
        const cx = D[q + 3] + D[8],
          cy = D[q + 4] + D[9],
          cz = D[q + 5] + D[10],
          r = kind === 6 ? 0.09 : CONTACT_R;
        for (let i = 0; i < n; i++) {
          const d = Math.sqrt((T[3 * i] - cx) ** 2 + (T[3 * i + 1] - cy) ** 2 + (T[3 * i + 2] - cz) ** 2);
          if (d < r) gI[i] = Math.max(gI[i], (si ? gR[i] : 1) * CONTACT_G * ww * (1 - sm(d / r)));
        }
      }
    }
    // the strip the index slides over
    const touch = ramp(t, TOUCH[0], TOUCH[1], CFG.lateFold) * (1 - ramp(t, 26.3, 26.55));
    if (touch > 0) for (let i = 0; i < n; i++) gI[i] = Math.max(gI[i], CONTACT_G * touch * (1 - sm(under(T, i) / CFG.touchR)));
    // near ANY part of a hand
    R.caps(fi, true, capB);
    for (let i = 0; i < n; i++) {
      for (let si = 0; si < 2; si++) {
        const d = L.capDistance(si ? capR : capL, 12, T[3 * i], T[3 * i + 1], T[3 * i + 2]);
        if (d < CFG.handR) gI[i] = Math.max(gI[i], (si ? gR[i] : 1) * CFG.handG * (1 - sm(Math.max(0, d) / CFG.handR)));
      }
    }
    for (let i = 0; i < n; i++) gfreq[i] = FWEAK * Math.pow(FSTRONG / FWEAK, gI[i]);
  }
  // holds from the hand plans: the pinched / clamped / thumb-held cloth follows the real contact point
  const HOLD_R = { 1: 0.02, 2: 0.018, 3: 0.025, 6: 0.09 },
    offStat = { sum: 0, n: 0, max: 0 };
  function holds(k) {
    const fi = fa + k,
      tt = R.tOf(fi),
      D = R.row(fi),
      out = [];
    for (let si = 0; si < 2; si++) {
      const o = HAND + si * HREC,
        act = D[o + 115] > 0,
        bs = D[o + 108];
      for (let pi = 0; pi < 2; pi++) {
        const q = o + 84 + 12 * pi,
          wb = pi === 0 ? (act ? bs : 0) : act && bs < 1 ? 1 - bs : 0,
          kind = D[q + 2],
          w = D[q],
          anchor = D[q + 1];
        if (!(wb > 0) || !(w > 0) || !HOLD_R[kind]) continue;
        let a = kind === 2 ? fe(tt, 12.45, 12.7) * (1 - fe(tt, 23.25, 23.5)) : Math.min(1, anchor); // the right pinch holds B until the half fold is down
        a *= wb * Math.min(1, w * 1.5);
        if (!(a > 0.001)) continue;
        const c = [D[q + 3] + D[8], D[q + 4] + D[9], D[q + 5] + D[10]];
        // holdOffset 1 would move the held cloth to the REAL finger (it can be centimetres from the planned contact, and two
        // hands then stretch the cloth between them); 0 holds it where the fold chain has it, as the page draws it
        let off = [D[q + 9] - D[q + 6] - D[8], D[q + 10] - D[q + 7] - D[9], D[q + 11] - D[q + 8] - D[10]];
        const ol = Math.hypot(...off);
        if (ol > 0.03) off = off.map((x) => (x * 0.03) / ol);
        off = off.map((x) => x * CFG.holdOffset);
        offStat.sum += ol;
        offStat.n++;
        offStat.max = Math.max(offStat.max, ol);
        out.push({ c, r: HOLD_R[kind], a, off0: off, off1: off });
      }
    }
    return out;
  }
  cloth.setEnv({ lap: Float64Array.from(R.meta.lapGrid), lapNX: 121, lapNZ: 131, lapX0: -0.3, lapZ0: -0.15, lapD: 0.005, MX: -1, HZ: -0.17 });
  const rest = new Float64Array(cloth.nb),
    press = new Float64Array(cloth.nb),
    BIT = [1, 2, 4, 8, 16, 32, 64];
  function restFor(k) {
    cloth.restAngles(tgt(k), rest);
    const D = R.row(fa + k);
    for (let b = 0; b < cloth.nb; b++) {
      const m = cloth.bCrease[b];
      let p = 0;
      if (m) for (let f = 0; f < 7; f++) if (m & BIT[f] && Math.abs(D[12 + f]) > 1e-6) p = Math.max(p, sm(Math.abs(rest[b]) / 1.5));
      press[b] = p;
    }
  }
  // run: start on the fold chain; no hand capsules in the solver (the page's own push-out is the hand collision)
  const X = new Float32Array(NS * 3 * n); // displacement from the fold chain, mesh-local
  cloth.sync(tgt(0), tgt(1));
  restFor(0);
  cloth.setRestBoth(rest);
  const noCaps = new Float64Array(24 * 7),
    d3 = new Float64Array(3 * n);
  const t0 = performance.now();
  for (let k = 1; k < NS; k++) {
    const D = R.row(fa + k);
    cloth.setTargetFrame(tgt(k - 1), tgt(k));
    guidance(k);
    cloth.setGuidance(gfreq);
    cloth.setHolds(holds(k));
    cloth.setCapsules(noCaps, noCaps, 0, null);
    cloth.setEnv({ hip: Float64Array.from(D.subarray(24, 27)), tq: Float64Array.from(D.subarray(27, 31)) });
    restFor(k);
    cloth.setRest(rest, press);
    cloth.frame();
    const T = tgt(k);
    for (let i = 0; i < 3 * n; i++) d3[i] = cloth.x[i] - T[i];
    L.rotate(D, d3, X.subarray(k * 3 * n, (k + 1) * 3 * n), true);
  }
  log(`simulation: ${((performance.now() - t0) / (NS - 1)).toFixed(2)} ms per frame; real fingers against planned contacts at the holds: mean ${((offStat.sum / Math.max(1, offStat.n)) * 1000).toFixed(1)} mm, worst ${(offStat.max * 1000).toFixed(1)} mm`);
  return { cloth, n, M, LT, TG, X, holds };
}

// ---- 2. post-processing of the simulated displacement, at the simulation's vertices ----
// hand mask (nothing within 5 mm of a hand, everything beyond 35 mm) and the soft cap; the envelope comes after the fit
function maskAndCap(S, R) {
  const n = S.n,
    U = S.M.u,
    capB = new Float64Array(24 * 7),
    capL = capB.subarray(0, 84),
    capR = capB.subarray(84),
    under = strip(S.M),
    W = new Float32Array(NS * n); // the mask itself, kept as the fit's extra weight
  let capped = 0,
    biggest = 0;
  for (let k = 0; k < NS; k++) {
    R.caps(fa + k, true, capB);
    const H = S.holds(k),
      t = R.tOf(fa + k);
    const T = S.TG.subarray(k * 3 * n, (k + 1) * 3 * n),
      X = S.X.subarray(k * 3 * n, (k + 1) * 3 * n),
      touch = ramp(t, TOUCH[0], TOUCH[1]) * (1 - ramp(t, 26.3, 26.55));
    for (let i = 0; i < n; i++) {
      let m = 1 - levelled(t, U[i]);
      if (touch > 0) m = Math.min(m, 1 - touch * (1 - smooth((under(T, i) - CFG.maskIn) / (CFG.touchR - CFG.maskIn))));
      for (let si = 0; si < 2; si++) {
        const d = L.capDistance(si ? capR : capL, 12, T[3 * i], T[3 * i + 1], T[3 * i + 2]);
        m = Math.min(m, 1 - (si ? rightHand(t, U[i]) : 1) * (1 - smooth((d - CFG.maskIn) / (CFG.maskOut - CFG.maskIn))));
      }
      // the held points themselves (a planned contact can lie a few millimetres off the finger's surface)
      for (const h of H) m = Math.min(m, 1 - h.a * (1 - smooth((Math.hypot(T[3 * i] - h.c[0], T[3 * i + 1] - h.c[1], T[3 * i + 2] - h.c[2]) - CFG.maskIn) / (CFG.maskOut - CFG.maskIn))));
      W[k * n + i] = m;
      const o = 3 * i,
        l = Math.hypot(X[o], X[o + 1], X[o + 2]);
      biggest = Math.max(biggest, l);
      let s = m;
      if (l > CFG.capKnee) {
        const span = CFG.cap - CFG.capKnee;
        s *= (CFG.capKnee + span * Math.tanh((l - CFG.capKnee) / span)) / l;
        capped++;
      }
      X[o] *= s;
      X[o + 1] *= s;
      X[o + 2] *= s;
    }
  }
  log(`post: largest simulated displacement ${(biggest * 100).toFixed(2)} cm; soft cap touched ${capped} vertex-frames`);
  return W;
}

// ---- 3. the lattice fit: a smooth displacement of the space around the cloth, in the cloth's own frame ----
function makeGrid(S) {
  let x0 = 9,
    x1 = -9,
    z0 = 9,
    z1 = -9,
    y0 = 9,
    y1 = -9;
  for (let i = 0; i < S.LT.length; i += 3) {
    x0 = Math.min(x0, S.LT[i]);
    x1 = Math.max(x1, S.LT[i]);
    y0 = Math.min(y0, S.LT[i + 1]);
    y1 = Math.max(y1, S.LT[i + 1]);
    z0 = Math.min(z0, S.LT[i + 2]);
    z1 = Math.max(z1, S.LT[i + 2]);
  }
  log(`fold chain in the window (mesh-local, cm): x ${(x0 * 100).toFixed(1)}..${(x1 * 100).toFixed(1)}, y ${(y0 * 100).toFixed(1)}..${(y1 * 100).toFixed(1)}, z ${(z0 * 100).toFixed(1)}..${(z1 * 100).toFixed(1)}`);
  const pad = 0.004;
  const nx = Math.ceil((x1 - x0 + 2 * pad) / CFG.hx) + 1,
    nz = Math.ceil((z1 - z0 + 2 * pad) / CFG.hz) + 1;
  // centred on the cloth's extent, rounded to 0.1 mm so the stored numbers are short
  const gx0 = Math.round(((x0 + x1) / 2 - ((nx - 1) * CFG.hx) / 2) * 1e4) / 1e4,
    gz0 = Math.round(((z0 + z1) / 2 - ((nz - 1) * CFG.hz) / 2) * 1e4) / 1e4;
  if (y0 < CFG.yLevels[0] || y1 > CFG.yLevels[CFG.yLevels.length - 1]) log('note: the fold chain leaves the lattice in y; the field is held constant beyond it');
  return { x0: gx0, hx: CFG.hx, nx, z0: gz0, hz: CFG.hz, nz, y: CFG.yLevels.slice() };
}
// the 8 nodes and weights of a point (same arithmetic as 42-cloth.js's displace)
function cellOf(G, x, y, z, idx, wgt) {
  const nx = G.nx,
    nz = G.nz,
    ny = G.y.length;
  let gx = (x - G.x0) / G.hx,
    gz = (z - G.z0) / G.hz;
  gx = gx < 0 ? 0 : gx > nx - 1.0001 ? nx - 1.0001 : gx;
  gz = gz < 0 ? 0 : gz > nz - 1.0001 ? nz - 1.0001 : gz;
  const ix = Math.floor(gx),
    iz = Math.floor(gz),
    fx = gx - ix,
    fz = gz - iz;
  let iy = 0;
  while (iy < ny - 2 && y >= G.y[iy + 1]) iy++;
  let fy = (y - G.y[iy]) / (G.y[iy + 1] - G.y[iy]);
  fy = fy < 0 ? 0 : fy > 1 ? 1 : fy;
  const p = ix + nx * (iz + nz * iy),
    sy = nx * nz;
  idx[0] = p;
  idx[1] = p + 1;
  idx[2] = p + nx;
  idx[3] = p + nx + 1;
  idx[4] = p + sy;
  idx[5] = p + sy + 1;
  idx[6] = p + sy + nx;
  idx[7] = p + sy + nx + 1;
  wgt[0] = (1 - fx) * (1 - fz) * (1 - fy);
  wgt[1] = fx * (1 - fz) * (1 - fy);
  wgt[2] = (1 - fx) * fz * (1 - fy);
  wgt[3] = fx * fz * (1 - fy);
  wgt[4] = (1 - fx) * (1 - fz) * fy;
  wgt[5] = fx * (1 - fz) * fy;
  wgt[6] = (1 - fx) * fz * fy;
  wgt[7] = fx * fz * fy;
}
function fitLattice(S, G, W, amp, stiff, prev, only) {
  // Per frame, find the node displacements N that minimise
  //   Σ w |field(p_i) − d_i|²                       the simulated displacement d at every simulation vertex p
  // + μ Σ ((|edge displaced| − |edge|) / |edge|)²   no edge of the cloth changes its length (strain)
  // + λs Σ |N_m − N_n|² + λ0 Σ |N_n|²              a smooth field; nodes no cloth is near go to zero
  // The strain term is what keeps the result a cloth: where layers that share a place in space moved differently in the
  // simulation (a flap lagging behind the layer it lifts off), a plain least-squares field would stretch both.
  // It is not linear, so each frame takes two Gauss–Newton rounds from the previous frame's field, each solved by
  // conjugate gradients over all three components at once.
  // amp[half][k] scales the simulated displacement of frame k, for the A half (1) and the B half (0) of the cloth (the window's envelope, and the gates' attenuation: scaling the
  // target and fitting again keeps the cloth's lengths, which scaling a fitted field would not: half a rotation is a
  // shrinking); stiff[k] scales μ. With `prev` and `only`, just the frames marked in `only` are solved again.
  const n = S.n,
    nx = G.nx,
    nz = G.nz,
    ny = G.y.length,
    NN = nx * nz * ny,
    U = NN * 3;
  const EA = [],
    EB = [],
    EW = [];
  for (let iy = 0; iy < ny; iy++)
    for (let iz = 0; iz < nz; iz++)
      for (let ix = 0; ix < nx; ix++) {
        const p = ix + nx * (iz + nz * iy);
        if (ix + 1 < nx) EA.push(p), EB.push(p + 1), EW.push(1);
        if (iz + 1 < nz) EA.push(p), EB.push(p + nx), EW.push(1);
        if (iy + 1 < ny) EA.push(p), EB.push(p + nx * nz), EW.push((CFG.hx / (G.y[iy + 1] - G.y[iy])) ** 2);
      }
  const ne = EA.length;
  const mass = S.cloth.mass,
    mtot = mass.reduce((a, b) => a + b, 0);
  // the cloth's edges (the simulation's stretch constraints: mesh edges and the second diagonal of every cell)
  const SE = S.cloth.edges,
    ns = SE.ns,
    ampOf = Uint8Array.from(S.M.u, (u) => (u < 0 ? 1 : 0)),
    sA = SE.sA,
    sB = SE.sB;
  const N = prev ? prev.N : new Float32Array(NS * U),
    touched = prev ? prev.touched : new Float64Array(NN);
  const idx = new Int32Array(n * 8),
    wgt = new Float64Array(n * 8),
    wv = new Float64Array(n),
    i8 = new Int32Array(8),
    w8 = new Float64Array(8);
  const x = new Float64Array(U),
    r = new Float64Array(U),
    p = new Float64Array(U),
    Ap = new Float64Array(U),
    b = new Float64Array(U),
    diag = new Float64Array(U),
    z = new Float64Array(U),
    ui = new Float64Array(3 * n), // the field at the vertices
    gi = new Float64Array(3 * n), // forces on the vertices
    en = new Float64Array(3 * ns), // unit direction of each displaced edge
    ek = new Float64Array(ns), // weight of each edge's strain
    ec = new Float64Array(ns); // what the edge's displacement difference along en should be
  const interp = (v) => {
    for (let i = 0; i < n; i++) {
      let s0 = 0,
        s1 = 0,
        s2 = 0;
      for (let q = 0; q < 8; q++) {
        const o = 3 * idx[8 * i + q],
          w = wgt[8 * i + q];
        s0 += w * v[o];
        s1 += w * v[o + 1];
        s2 += w * v[o + 2];
      }
      ui[3 * i] = s0;
      ui[3 * i + 1] = s1;
      ui[3 * i + 2] = s2;
    }
  };
  const scatter = (out) => {
    for (let i = 0; i < n; i++) {
      const g0 = gi[3 * i],
        g1 = gi[3 * i + 1],
        g2 = gi[3 * i + 2];
      for (let q = 0; q < 8; q++) {
        const o = 3 * idx[8 * i + q],
          w = wgt[8 * i + q];
        out[o] += w * g0;
        out[o + 1] += w * g1;
        out[o + 2] += w * g2;
      }
    }
  };
  const mul = (v, out) => {
    interp(v);
    for (let i = 0; i < 3 * n; i++) gi[i] = wv[(i / 3) | 0] * ui[i];
    for (let e = 0; e < ns; e++) {
      const a = 3 * sA[e],
        c = 3 * sB[e],
        o = 3 * e;
      const s = ek[e] * (en[o] * (ui[a] - ui[c]) + en[o + 1] * (ui[a + 1] - ui[c + 1]) + en[o + 2] * (ui[a + 2] - ui[c + 2]));
      gi[a] += s * en[o];
      gi[a + 1] += s * en[o + 1];
      gi[a + 2] += s * en[o + 2];
      gi[c] -= s * en[o];
      gi[c + 1] -= s * en[o + 1];
      gi[c + 2] -= s * en[o + 2];
    }
    for (let j = 0; j < U; j++) out[j] = CFG.lamZero * v[j];
    scatter(out);
    for (let e = 0; e < ne; e++) {
      const A = 3 * EA[e],
        B = 3 * EB[e],
        k = CFG.lamSmooth * EW[e];
      for (let c = 0; c < 3; c++) {
        const d = k * (v[A + c] - v[B + c]);
        out[A + c] += d;
        out[B + c] -= d;
      }
    }
  };
  const secMax = {},
    secSum = {},
    secStrain = {};
  let iters = 0,
    resid = 0,
    rcount = 0,
    rmax = 0;
  const t0 = performance.now();
  let solved = 0;
  for (let k = 0; k < NS; k++) {
    if (only && !only[k]) continue;
    solved++;
    const LT = S.LT.subarray(k * 3 * n, (k + 1) * 3 * n),
      X = S.X.subarray(k * 3 * n, (k + 1) * 3 * n);
    diag.fill(CFG.lamZero);
    for (let i = 0; i < n; i++) {
      cellOf(G, LT[3 * i], LT[3 * i + 1], LT[3 * i + 2], i8, w8);
      // points the hand mask holds at zero count more: the fit must honour the holds; and so does a half of the cloth that
      // a gate has quietened more than the other, or the other half's movement would leak into it
      wv[i] = (mass[i] / mtot) * (1 + CFG.holdWeight * (1 - (W[k * n + i] * amp[ampOf[i]][k]) / Math.max(amp[0][k], amp[1][k], 1e-9)));
      for (let q = 0; q < 8; q++) {
        idx[8 * i + q] = i8[q];
        wgt[8 * i + q] = w8[q];
        for (let c = 0; c < 3; c++) diag[3 * i8[q] + c] += wv[i] * w8[q] * w8[q];
        if (w8[q] > 0.02) touched[i8[q]] = 1;
      }
    }
    for (let e = 0; e < ne; e++)
      for (let c = 0; c < 3; c++) {
        diag[3 * EA[e] + c] += CFG.lamSmooth * EW[e];
        diag[3 * EB[e] + c] += CFG.lamSmooth * EW[e];
      }
    // edge weights: an edge counts with the mass of its ends; edges the fold chain has bent round a crease are left out
    for (let e = 0; e < ns; e++) {
      const a = 3 * sA[e],
        c = 3 * sB[e];
      const l0 = Math.hypot(LT[a] - LT[c], LT[a + 1] - LT[c + 1], LT[a + 2] - LT[c + 2]);
      ek[e] = l0 > 0.6 * SE.sL[e] ? (CFG.muStrain * stiff[k] * (mass[sA[e]] + mass[sB[e]])) / (2 * mtot) / (l0 * l0) : 0;
      // a rough share of the strain term on the diagonal (it only preconditions)
      for (let q = 0; q < 8; q++)
        for (let cc = 0; cc < 3; cc++) {
          diag[3 * idx[8 * sA[e] + q] + cc] += (ek[e] * wgt[8 * sA[e] + q] ** 2) / 3;
          diag[3 * idx[8 * sB[e] + q] + cc] += (ek[e] * wgt[8 * sB[e] + q] ** 2) / 3;
        }
    }
    if (prev) x.set(N.subarray(k * U, (k + 1) * U));
    else if (k > 0) x.set(N.subarray((k - 1) * U, k * U));
    else x.fill(0);
    if (!(amp[0][k] > 0 || amp[1][k] > 0)) {
      N.fill(0, k * U, (k + 1) * U);
      continue;
    }
    for (let round = 0; round < CFG.fitRounds; round++) {
      // linearise the edge lengths about the current field
      interp(x);
      for (let e = 0; e < ns; e++) {
        const a = 3 * sA[e],
          c = 3 * sB[e],
          o = 3 * e;
        const ex = LT[a] - LT[c],
          ey = LT[a + 1] - LT[c + 1],
          ez = LT[a + 2] - LT[c + 2],
          l0 = Math.hypot(ex, ey, ez);
        const dx = ex + ui[a] - ui[c],
          dy = ey + ui[a + 1] - ui[c + 1],
          dz = ez + ui[a + 2] - ui[c + 2],
          l1 = Math.hypot(dx, dy, dz) || 1;
        en[o] = dx / l1;
        en[o + 1] = dy / l1;
        en[o + 2] = dz / l1;
        ec[e] = l0 - (en[o] * ex + en[o + 1] * ey + en[o + 2] * ez);
      }
      // right-hand side
      for (let i = 0; i < 3 * n; i++) gi[i] = wv[(i / 3) | 0] * X[i] * amp[ampOf[(i / 3) | 0]][k];
      for (let e = 0; e < ns; e++) {
        const a = 3 * sA[e],
          c = 3 * sB[e],
          o = 3 * e,
          s = ek[e] * ec[e];
        for (let cc = 0; cc < 3; cc++) {
          gi[a + cc] += s * en[o + cc];
          gi[c + cc] -= s * en[o + cc];
        }
      }
      b.fill(0);
      scatter(b);
      mul(x, Ap);
      let rz = 0,
        bb = 0;
      for (let j = 0; j < U; j++) {
        r[j] = b[j] - Ap[j];
        z[j] = r[j] / diag[j];
        p[j] = z[j];
        rz += r[j] * z[j];
        bb += b[j] * b[j];
      }
      const tol = 1e-12 * Math.max(bb, 1e-18);
      for (let it = 0; it < 300; it++) {
        let rr = 0;
        for (let j = 0; j < U; j++) rr += r[j] * r[j];
        if (rr <= tol) break;
        mul(p, Ap);
        let pAp = 0;
        for (let j = 0; j < U; j++) pAp += p[j] * Ap[j];
        const al = rz / pAp;
        let rz2 = 0;
        for (let j = 0; j < U; j++) {
          x[j] += al * p[j];
          r[j] -= al * Ap[j];
          z[j] = r[j] / diag[j];
          rz2 += r[j] * z[j];
        }
        const be = rz2 / rz;
        rz = rz2;
        for (let j = 0; j < U; j++) p[j] = z[j] + be * p[j];
        iters++;
      }
    }
    N.set(x, k * U);
    // what the field leaves out of the simulation, at the simulation's vertices
    interp(x);
    const sec = Math.floor(R0.tOf(fa + k));
    for (let e = 0; e < ns; e++) {
      if (!ek[e]) continue;
      const a = 3 * sA[e],
        c = 3 * sB[e];
      const l0 = Math.hypot(LT[a] - LT[c], LT[a + 1] - LT[c + 1], LT[a + 2] - LT[c + 2]),
        l1 = Math.hypot(LT[a] + ui[a] - LT[c] - ui[c], LT[a + 1] + ui[a + 1] - LT[c + 1] - ui[c + 1], LT[a + 2] + ui[a + 2] - LT[c + 2] - ui[c + 2]);
      if (Math.abs(l1 - l0) > CFG.strainSlack) secStrain[sec] = Math.max(secStrain[sec] || 0, Math.abs(l1 - l0) / l0);
    }
    for (let i = 0; i < n; i++) {
      const g = amp[ampOf[i]][k],
        e = Math.hypot(ui[3 * i] - X[3 * i] * g, ui[3 * i + 1] - X[3 * i + 1] * g, ui[3 * i + 2] - X[3 * i + 2] * g);
      resid += e;
      rcount++;
      rmax = Math.max(rmax, e);
      if (!(e <= (secMax[sec] || 0))) secMax[sec] = e;
      secSum[sec] = (secSum[sec] || 0) + e / n / 60;
    }
  }
  if (only) {
    log(`fit: ${solved} frames solved again, ${((performance.now() - t0) / 1000).toFixed(1)} s; worst strain of the simulation's edges per second, %: ` + Object.keys(secStrain).map((s) => `${s}:${(secStrain[s] * 100).toFixed(1)}`).join(' '));
    return { N, NN, touched };
  }
  log('fit residual per second, mean / worst mm: ' + Object.keys(secMax).map((s) => `${s}: ${(secSum[s] * 1000).toFixed(2)}/${(secMax[s] * 1000).toFixed(1)}`).join('  '));
  log('fit: worst strain of the simulation\'s edges under the fitted field, per second, %: ' + Object.keys(secMax).map((s) => `${s}:${((secStrain[s] || 0) * 100).toFixed(1)}`).join(' '));
  log(`fit: ${nx} × ${nz} × ${ny} nodes, ${(iters / (CFG.fitRounds * NS)).toFixed(0)} CG steps per solve, ${((performance.now() - t0) / 1000).toFixed(1)} s; what the lattice leaves out of the simulation: mean ${((resid / rcount) * 1000).toFixed(2)} mm, worst ${(rmax * 1000).toFixed(1)} mm`);
  return { N, NN, touched };
}
// zero-phase smoothing over time, then the window's envelope (0 up to t0, 1 from `rise` to `fall`, exactly 0 at t1)
function shapeInTime(Fit, R) {
  const { N, NN } = Fit,
    K = NN * 3;
  const out = new Float32Array(N.length),
    a = new Float32Array(NS),
    c = new Float32Array(NS);
  for (let j = 0; j < K; j++) {
    for (let k = 0; k < NS; k++) a[k] = N[k * K + j];
    for (let pass = 0; pass < CFG.timeSmooth; pass++) {
      for (let k = 0; k < NS; k++) {
        const g = (q) => a[q < 0 ? 0 : q >= NS ? NS - 1 : q];
        c[k] = (g(k - 2) + 4 * g(k - 1) + 6 * a[k] + 4 * g(k + 1) + g(k + 2)) / 16;
      }
      a.set(c);
    }
    for (let k = 0; k < NS; k++) out[k * K + j] = a[k];
  }
  // the fit's targets already carry the window's envelope; this one only makes the two ends exactly zero
  const env = new Float64Array(NS);
  for (let k = 0; k < NS; k++) {
    const t = R.tOf(fa + k);
    env[k] = t <= CFG.t0 || t >= CFG.t1 ? 0 : Math.min(smooth((t - CFG.t0) / 0.15), smooth((CFG.t1 - t) / 0.15));
  }
  return { env, N: out };
}
// the window's envelope: 0 up to t0, 1 from `rise` to `fall`, 0 at t1
function envelope(R) {
  const env = new Float64Array(NS);
  for (let k = 0; k < NS; k++) {
    const t = R.tOf(fa + k);
    env[k] = t <= CFG.t0 || t >= CFG.t1 ? 0 : t < CFG.rise ? smooth((t - CFG.t0) / (CFG.rise - CFG.t0)) : t <= CFG.fall ? 1 : 1 - smooth((t - CFG.fall) / (CFG.t1 - CFG.fall));
  }
  return env;
}

// ---- 4. compression: spatial modes (principal components over the window) and one coefficient per mode and frame ----
function compress(Fit, Shaped, R) {
  const { NN, touched } = Fit,
    N = Shaped.N,
    env = Shaped.env;
  const k0 = R.fOf(CFG.t0) - fa,
    k1 = R.fOf(CFG.t1) - fa,
    NF = k1 - k0 + 1;
  const nodes = [];
  for (let j = 0; j < NN; j++) if (touched[j]) nodes.push(j);
  const K = nodes.length,
    K3 = K * 3;
  // data matrix: frames × (active nodes × 3), with the envelope and the gates' gain
  const A = new Float64Array(NF * K3);
  for (let f = 0; f < NF; f++) {
    const s = env[k0 + f],
      o = (k0 + f) * NN * 3;
    for (let j = 0; j < K; j++) for (let c = 0; c < 3; c++) A[f * K3 + 3 * j + c] = s * N[o + 3 * nodes[j] + c];
  }
  // Gram matrix over frames, then subspace iteration for its leading eigenvectors (fixed seed: the bake is reproducible)
  const Gm = new Float64Array(NF * NF);
  for (let i = 0; i < NF; i++)
    for (let j = i; j < NF; j++) {
      let s = 0;
      for (let q = 0; q < K3; q++) s += A[i * K3 + q] * A[j * K3 + q];
      Gm[i * NF + j] = Gm[j * NF + i] = s;
    }
  const Mm = CFG.modes,
    m = Math.min(NF, Mm + 12);
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296 - 0.5);
  let Q = new Float64Array(NF * m).map(rnd);
  const orth = (Q) => {
    for (let a = 0; a < m; a++) {
      for (let pass = 0; pass < 2; pass++)
        for (let b = 0; b < a; b++) {
          let d = 0;
          for (let i = 0; i < NF; i++) d += Q[i * m + a] * Q[i * m + b];
          for (let i = 0; i < NF; i++) Q[i * m + a] -= d * Q[i * m + b];
        }
      let l = 0;
      for (let i = 0; i < NF; i++) l += Q[i * m + a] ** 2;
      l = Math.sqrt(l) || 1;
      for (let i = 0; i < NF; i++) Q[i * m + a] /= l;
    }
  };
  const GQ = (Q) => {
    const Y = new Float64Array(NF * m);
    for (let i = 0; i < NF; i++)
      for (let j = 0; j < NF; j++) {
        const g = Gm[i * NF + j];
        if (g === 0) continue;
        for (let a = 0; a < m; a++) Y[i * m + a] += g * Q[j * m + a];
      }
    return Y;
  };
  orth(Q);
  for (let it = 0; it < 24; it++) {
    Q = GQ(Q);
    orth(Q);
  }
  // Rayleigh–Ritz: the small matrix Qᵀ G Q by Jacobi rotations
  const Y = GQ(Q),
    Sm = new Float64Array(m * m),
    V = new Float64Array(m * m);
  for (let a = 0; a < m; a++)
    for (let b = 0; b < m; b++) {
      let s = 0;
      for (let i = 0; i < NF; i++) s += Q[i * m + a] * Y[i * m + b];
      Sm[a * m + b] = s;
    }
  for (let a = 0; a < m; a++) V[a * m + a] = 1;
  for (let sweep = 0; sweep < 30; sweep++)
    for (let pI = 0; pI < m; pI++)
      for (let qI = pI + 1; qI < m; qI++) {
        const apq = Sm[pI * m + qI];
        if (Math.abs(apq) < 1e-300) continue;
        const th = (Sm[qI * m + qI] - Sm[pI * m + pI]) / (2 * apq),
          tt = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1)),
          cs = 1 / Math.sqrt(tt * tt + 1),
          sn = tt * cs;
        for (let k = 0; k < m; k++) {
          const a1 = Sm[k * m + pI],
            a2 = Sm[k * m + qI];
          Sm[k * m + pI] = cs * a1 - sn * a2;
          Sm[k * m + qI] = sn * a1 + cs * a2;
        }
        for (let k = 0; k < m; k++) {
          const a1 = Sm[pI * m + k],
            a2 = Sm[qI * m + k];
          Sm[pI * m + k] = cs * a1 - sn * a2;
          Sm[qI * m + k] = sn * a1 + cs * a2;
        }
        for (let k = 0; k < m; k++) {
          const a1 = V[k * m + pI],
            a2 = V[k * m + qI];
          V[k * m + pI] = cs * a1 - sn * a2;
          V[k * m + qI] = sn * a1 + cs * a2;
        }
      }
  const order = Array.from({ length: m }, (_, a) => a).sort((a, b) => Sm[b * m + b] - Sm[a * m + a]);
  // spatial modes B_k = Aᵀ u_k (u_k: eigenvector over frames), scaled to a largest entry of 1 and stored as int8
  const b8 = new Int8Array(Mm * K3),
    Bq = new Float64Array(Mm * K3);
  for (let kk = 0; kk < Mm; kk++) {
    const a = order[kk],
      u = new Float64Array(NF);
    for (let i = 0; i < NF; i++) for (let b = 0; b < m; b++) u[i] += Q[i * m + b] * V[b * m + a];
    const B = new Float64Array(K3);
    for (let i = 0; i < NF; i++) {
      const ui = u[i];
      if (ui === 0) continue;
      for (let q = 0; q < K3; q++) B[q] += ui * A[i * K3 + q];
    }
    let mxv = 0;
    for (let q = 0; q < K3; q++) mxv = Math.max(mxv, Math.abs(B[q]));
    for (let q = 0; q < K3; q++) {
      b8[kk * K3 + q] = Math.round((B[q] / (mxv || 1)) * 127);
      Bq[kk * K3 + q] = b8[kk * K3 + q] / 127;
    }
  }
  // coefficients: least squares onto the quantised modes (so the rounding of the modes is absorbed)
  const BtB = new Float64Array(Mm * Mm);
  for (let a = 0; a < Mm; a++)
    for (let b = a; b < Mm; b++) {
      let s = 0;
      for (let q = 0; q < K3; q++) s += Bq[a * K3 + q] * Bq[b * K3 + q];
      BtB[a * Mm + b] = BtB[b * Mm + a] = s;
    }
  // Cholesky of BtB (+ a whisker on the diagonal)
  const Lc = new Float64Array(Mm * Mm);
  for (let i = 0; i < Mm; i++)
    for (let j = 0; j <= i; j++) {
      let s = BtB[i * Mm + j] + (i === j ? 1e-12 : 0);
      for (let k = 0; k < j; k++) s -= Lc[i * Mm + k] * Lc[j * Mm + k];
      Lc[i * Mm + j] = i === j ? Math.sqrt(Math.max(s, 1e-30)) : s / Lc[j * Mm + j];
    }
  const Cf = new Float64Array(NF * Mm),
    rhs = new Float64Array(Mm);
  for (let f = 0; f < NF; f++) {
    for (let a = 0; a < Mm; a++) {
      let s = 0;
      for (let q = 0; q < K3; q++) s += Bq[a * K3 + q] * A[f * K3 + q];
      rhs[a] = s;
    }
    for (let i = 0; i < Mm; i++) {
      let s = rhs[i];
      for (let k = 0; k < i; k++) s -= Lc[i * Mm + k] * rhs[k];
      rhs[i] = s / Lc[i * Mm + i];
    }
    for (let i = Mm - 1; i >= 0; i--) {
      let s = rhs[i];
      for (let k = i + 1; k < Mm; k++) s -= Lc[k * Mm + i] * rhs[k];
      rhs[i] = s / Lc[i * Mm + i];
    }
    for (let a = 0; a < Mm; a++) Cf[f * Mm + a] = rhs[a];
  }
  // the ends of the track are exactly zero
  for (let a = 0; a < Mm; a++) Cf[a] = Cf[(NF - 1) * Mm + a] = 0;
  const scale = [],
    c16 = new Int16Array(NF * Mm);
  for (let a = 0; a < Mm; a++) {
    let mxv = 0;
    for (let f = 0; f < NF; f++) mxv = Math.max(mxv, Math.abs(Cf[f * Mm + a]));
    const s = +((mxv || 1e-9) / 32767).toPrecision(8);
    scale.push(s);
    for (let f = 0; f < NF; f++) c16[f * Mm + a] = Math.max(-32767, Math.min(32767, Math.round(Cf[f * Mm + a] / s)));
  }
  // error of the stored track against the field it was made from (at the nodes)
  let es = 0,
    em = 0,
    cnt = 0;
  for (let f = 0; f < NF; f++)
    for (let j = 0; j < K; j++) {
      let e2 = 0;
      for (let c = 0; c < 3; c++) {
        let s = 0;
        for (let a = 0; a < Mm; a++) s += c16[f * Mm + a] * scale[a] * Bq[a * K3 + 3 * j + c];
        e2 += (s - A[f * K3 + 3 * j + c]) ** 2;
      }
      const e = Math.sqrt(e2);
      es += e;
      cnt++;
      em = Math.max(em, e);
    }
  const b64 = (ta) => Buffer.from(ta.buffer, ta.byteOffset, ta.byteLength).toString('base64');
  return { NF, K, nodes: b64(Uint16Array.from(nodes)), basis: b64(b8), coef: b64(c16), scale, err: { meanMm: (es / cnt) * 1000, worstMm: em * 1000 } };
}

// ---- 5. the gates, on the track as the page will play it, on the page's own render mesh, with each teacher's hands ----
function gates(track, R, every) {
  const C = F.CLOTH,
    dec = C.decode(track);
  if (!dec.track) return { fail: ['the page does not accept the track: ' + dec.why], frames: [] };
  const T = dec.track,
    M = F.FUK_MESH,
    n = M.n,
    I = M.index;
  const edges = L.meshEdges(I),
    skip = L.creaseTriangles(M.mx, M.mz, I, 0.012);
  const LT = new Float32Array(3 * n),
    LP = new Float32Array(3 * n),
    ST = new Float64Array(3 * n),
    SP = new Float64Array(3 * n),
    prevT = new Float64Array(3 * n),
    prevP = new Float64Array(3 * n),
    dS = new Float64Array(3 * n),
    prevD = new Float64Array(3 * n),
    dL = new Float64Array(3 * n),
    capB = new Float64Array(24 * 7),
    INDEX_TIP = capB.subarray(13 * 7, 14 * 7); // the right index's last joint
  const k0 = R.fOf(T.t0),
    k1 = R.fOf(T.t1);
  const out = { fail: [], rows: [], worst: { move: 0, moveChain: 0, dD: 0, strain: 0, pen: 0, hold: 0, touch: 0, disp: 0 }, mean: [], rays: 0, raysBad: 0, crossChain: 0, crossLayer: 0 };
  const fail = (m) => {
    if (out.fail.length < 40) out.fail.push(m);
    out.nfail = (out.nfail || 0) + 1;
  };
  const failAt = new Set();
  const kinds = {},
    strained = new Set(),
    otherwise = new Set(),
    need = new Map(); // per failing frame and half (B, A): the share of the displacement that would pass (the attenuation's aim)
  const halfOf = (i) => (F.fukU(M.mx[i], M.mz[i]) < 0 ? 1 : 0);
  // half: the half of the cloth that failed (0 B, 1 A; 2 or nothing: both)
  const bad = (fi, m, kind, share, half) => {
    failAt.add(fi);
    if (kind === 'strain') strained.add(fi);
    else otherwise.add(fi);
    const v = Math.max(0.25, Math.min(0.95, share === undefined ? 0.6 : 0.9 * share)),
      o = need.get(fi) || [1, 1];
    for (let h = 0; h < 2; h++) if (half !== 1 - h) o[h] = Math.min(o[h], v);
    need.set(fi, o);
    const sec = Math.floor(R.tOf(fi));
    (kinds[kind] = kinds[kind] || {})[sec] = (kinds[kind][sec] || 0) + 1;
    fail(`${R.tOf(fi).toFixed(3)} s: ${m}`);
  };
  // material points that are held: A's clamp, B's pinch, the thumb's centre
  const locate = (mx, mz) => {
    let best = null;
    for (let t = 0; t < I.length; t += 3) {
      const a = I[t],
        b = I[t + 1],
        c = I[t + 2];
      const x1 = M.mx[b] - M.mx[a],
        z1 = M.mz[b] - M.mz[a],
        x2 = M.mx[c] - M.mx[a],
        z2 = M.mz[c] - M.mz[a],
        px = mx - M.mx[a],
        pz = mz - M.mz[a],
        den = x1 * z2 - x2 * z1;
      const l1 = (px * z2 - x2 * pz) / den,
        l2 = (x1 * pz - px * z1) / den,
        l0 = 1 - l1 - l2,
        w = Math.min(l0, l1, l2);
      if (!best || w > best.w) best = { w, ids: [a, b, c], l: [l0, l1, l2] };
    }
    return best;
  };
  const CORNER = locate(...F.FUK_A).ids.reduce((a, b) => (Math.hypot(M.mx[a] - F.FUK_A[0], M.mz[a] - F.FUK_A[1]) < Math.hypot(M.mx[b] - F.FUK_A[0], M.mz[b] - F.FUK_A[1]) ? a : b)),
    corner = [];
  const HOLD = { 1: locate(...F.FUK_LEFT_CLAMP), 2: locate(...F.FUK_RIGHT_PINCH), 3: locate(0, 0) };
  for (let fi = k0 - 2; fi <= k1 + 2; fi++) {
    const D = R.row(fi),
      t = R.tOf(fi);
    L.localTarget(F, D, M.mx, M.mz, LT);
    // exactly what the page does: inside the window the layer's buffer, outside it the fold chain itself
    let moved = false;
    if (t > T.t0 && t < T.t1) {
      C.fieldAt(T, t);
      C.displace(T, LT, LP, n);
      moved = true;
    } else LP.set(LT);
    L.toStage(D, LT, ST);
    L.toStage(D, LP, SP);
    for (let i = 0; i < 3 * n; i++) dL[i] = LP[i] - LT[i];
    L.rotate(D, dL, dS, false);
    let move = 0,
      moveT = 0,
      dD = 0,
      big = 0,
      mean = 0;
    for (let i = 0; i < 3 * n; i += 3) {
      const l = Math.hypot(dL[i], dL[i + 1], dL[i + 2]);
      big = Math.max(big, l);
      mean += l;
      if (fi > k0 - 2) {
        move = Math.max(move, Math.hypot(SP[i] - prevP[i], SP[i + 1] - prevP[i + 1], SP[i + 2] - prevP[i + 2]));
        moveT = Math.max(moveT, Math.hypot(ST[i] - prevT[i], ST[i + 1] - prevT[i + 1], ST[i + 2] - prevT[i + 2]));
        dD = Math.max(dD, Math.hypot(dS[i] - prevD[i], dS[i + 1] - prevD[i + 1], dS[i + 2] - prevD[i + 2]));
      }
    }
    mean /= n;
    prevT.set(ST);
    prevP.set(SP);
    prevD.set(dS);
    out.mean.push([t, mean]);
    corner.push([t, ST[3 * CORNER + 1], SP[3 * CORNER + 1]]);
    const row = { t, move, moveT, dD, big, mean };
    out.worst.disp = Math.max(out.worst.disp, big);
    if (move > out.worst.move) (out.worst.move = move), (out.worst.moveAt = t);
    out.worst.moveChain = Math.max(out.worst.moveChain, moveT);
    if (dD > out.worst.dD) (out.worst.dD = dD), (out.worst.dDAt = t);
    // continuity: the layer may not make the cloth jump (the fold chain's own fastest move is allowed)
    if (move > Math.max(0.015, moveT + 0.001)) bad(fi, `the cloth moves ${(move * 100).toFixed(2)} cm in one frame (fold chain ${(moveT * 100).toFixed(2)})`, 'move');
    if (dD > 0.006) bad(fi, `the displacement changes by ${(dD * 1000).toFixed(1)} mm in one frame`, 'change', 0.006 / dD);
    if (big > CFG.cap + 0.001) bad(fi, `displacement ${(big * 100).toFixed(2)} cm over the cap`, 'cap', CFG.cap / big);
    if (!moved && big > 0) bad(fi, 'displacement outside the window', 'outside');
    if (moved) {
      // strain: every render edge within 3 % of its length in the fold chain (0.15 mm slack on the tiny edges)
      let st = 0,
        stE = null;
      for (const [a, b] of edges) {
        const l0 = Math.hypot(LT[3 * a] - LT[3 * b], LT[3 * a + 1] - LT[3 * b + 1], LT[3 * a + 2] - LT[3 * b + 2]),
          l1 = Math.hypot(LP[3 * a] - LP[3 * b], LP[3 * a + 1] - LP[3 * b + 1], LP[3 * a + 2] - LP[3 * b + 2]);
        const e = Math.abs(l1 - l0);
        if (e > CFG.strainSlack && e / l0 > st) (st = e / l0), (stE = [a, b, l0, l1]);
      }
      row.strain = st;
      if (st > out.worst.strain) (out.worst.strain = st), (out.worst.strainAt = t);
      if (st > 0.03) bad(fi, `an edge is strained by ${(st * 100).toFixed(1)} % (${(stE[2] * 1000).toFixed(2)} → ${(stE[3] * 1000).toFixed(2)} mm, material ${M.mx[stE[0]].toFixed(3)},${M.mz[stE[0]].toFixed(3)} – ${M.mx[stE[1]].toFixed(3)},${M.mz[stE[1]].toFixed(3)}, displaced ${(Math.hypot(dL[3 * stE[0]], dL[3 * stE[0] + 1], dL[3 * stE[0] + 2]) * 1000).toFixed(1)} mm)`, 'strain', 0.03 / st, halfOf(stE[0]) === halfOf(stE[1]) ? halfOf(stE[0]) : 2);
      // hands: no deeper into the (non-holding) hand volumes than the fold chain itself, plus 0.5 mm
      R.caps(fi, false, capB);
      let penT = 0,
        penP = 0;
      for (let i = 0; i < 3 * n; i += 3) {
        const dP = L.capDistance(capB, 24, SP[i], SP[i + 1], SP[i + 2]);
        if (dP < 0.012) {
          penP = Math.max(penP, -dP);
          penT = Math.max(penT, -L.capDistance(capB, 24, ST[i], ST[i + 1], ST[i + 2]));
        }
      }
      row.pen = penP - penT;
      out.worst.pen = Math.max(out.worst.pen, penP - penT);
      if (penP > penT + 0.0005) bad(fi, `${((penP - penT) * 1000).toFixed(2)} mm deeper into a hand than the fold chain`, 'hands', 0.0005 / (penP - penT));
      // the index lies on the cloth from the stroke 一 until it has folded the end under: the layer may not draw the cloth
      // away from its tip
      if (t > 24.05 && t < 26.3) {
        R.caps(fi, true, capB);
        let nT = 9,
          nP = 9;
        for (let i = 0; i < 3 * n; i += 3) {
          nT = Math.min(nT, L.capDistance(INDEX_TIP, 1, ST[i], ST[i + 1], ST[i + 2]));
          nP = Math.min(nP, L.capDistance(INDEX_TIP, 1, SP[i], SP[i + 1], SP[i + 2]));
        }
        if (nP - nT > out.worst.touch) (out.worst.touch = nP - nT), (out.worst.touchAt = t);
        if (nP - nT > 0.0025) bad(fi, `the cloth is ${((nP - nT) * 1000).toFixed(1)} mm further from the index than the fold chain`, 'touch', 0.0025 / (nP - nT));
      }
      // holds: the held points stay on the fingers
      for (let si = 0; si < 2; si++) {
        const o = HAND + si * HREC;
        if (!(D[o + 115] > 0) || D[o + 108] < 1) continue;
        const kind = D[o + 84 + 2],
          H = HOLD[kind];
        if (!H || !(D[o + 84] > 0.9) || !(D[o + 85] > 0.9)) continue;
        if (kind === 3 && si !== 0) continue;
        let hx = 0,
          hy = 0,
          hz = 0;
        for (let q = 0; q < 3; q++) {
          hx += H.l[q] * dL[3 * H.ids[q]];
          hy += H.l[q] * dL[3 * H.ids[q] + 1];
          hz += H.l[q] * dL[3 * H.ids[q] + 2];
        }
        const h = Math.hypot(hx, hy, hz);
        if (h > out.worst.hold) (out.worst.hold = h), (out.worst.holdAt = t), (out.worst.holdKind = kind);
        if (h > 0.0015) bad(fi, `a held point (${['', 'left clamp', 'right pinch', 'thumb centre'][kind]}) leaves its finger by ${(h * 1000).toFixed(2)} mm`, 'holds', 0.0015 / h);
      }
      // layers, every `every` frames: order along rays, and triangle pairs that cut through each other
      if ((fi - k0) % every === 0) {
        const lo = L.layerOrder(LT, LP, I, M.mx, M.mz, D.subarray(12, 19));
        out.rays += lo.rays;
        out.raysBad += lo.bad;
        if (lo.bad) bad(fi, `${lo.bad} of ${lo.rays} rays have crossed layers`, 'rays');
        const pairs = [],
          cT = L.crossingPairs(LT, I, skip),
          cP = L.crossingPairs(LP, I, skip, pairs);
        out.crossChain += cT;
        out.crossLayer += cP;
        row.cross = [cT, cP];
        if (cP > cT) {
          const side = new Set(pairs.flatMap(([a, b]) => [halfOf(I[3 * a]), halfOf(I[3 * b])]));
          bad(fi, `${cP} crossing triangle pairs away from creases (fold chain: ${cT}), up to ${(Math.max(...pairs.map((p) => p[2])) * 1000).toFixed(2)} mm deep, ${side.size > 1 ? 'both halves' : side.has(1) ? 'A half' : 'B half'}`, 'pairs', cP - cT > 2 ? undefined : 0.9, side.size > 1 ? 2 : [...side][0]);
        }
      }
    }
    out.rows.push(row);
  }
  // pumping: the mean displacement may not dip and come back around a landing
  const meanAt = (a, b, f) => {
    const v = out.mean.filter((m) => m[0] >= a && m[0] <= b).map((m) => m[1]);
    return v.length ? f(...v) : 0;
  };
  out.pump = [];
  for (const T0 of [16.35, 21.35, 23.55, 24.75]) {
    const pre = meanAt(T0 - 0.7, T0 - 0.35, Math.max),
      post = meanAt(T0 + 0.35, T0 + 0.7, Math.max),
      mid = meanAt(T0 - 0.3, T0 + 0.3, Math.min),
      dip = Math.min(pre, post) - mid;
    out.pump.push([T0, +(pre * 1000).toFixed(2), +(mid * 1000).toFixed(2), +(post * 1000).toFixed(2)]);
    if (dip > 0.001 && mid < 0.6 * Math.min(pre, post)) fail(`${T0} s: the cloth dips to the fold chain and comes back (mean displacement ${(pre * 1000).toFixed(1)} → ${(mid * 1000).toFixed(1)} → ${(post * 1000).toFixed(1)} mm)`);
  }
  // the hanging end: its corner neither bobs nor lifts itself
  out.end = L.hangingEnd(corner);
  if (out.end.dip > 0.002) fail(`${out.end.dipAt.toFixed(2)} s: the droop of the loose end shrinks and grows again by ${(out.end.dip * 1000).toFixed(1)} mm`);
  if (out.end.rise > 0.005) fail(`${out.end.riseAt.toFixed(2)} s: the loose end lifts itself by ${(out.end.rise * 1000).toFixed(1)} mm in 0.1 s`);
  for (const c of out.end.climbs) if (c.climb > c.limit) fail(`${c.at.toFixed(2)} s: the loose end has climbed by ${(c.climb * 1000).toFixed(1)} mm by itself (limit ${c.limit * 1000})`);
  out.failAt = failAt;
  out.need = need;
  out.strained = strained;
  out.otherwise = otherwise;
  out.bigSec = {};
  for (const r of out.rows) out.bigSec[Math.floor(r.t)] = Math.max(out.bigSec[Math.floor(r.t)] || 0, r.big);
  out.kinds = kinds;
  // the worst strain of each second (the layer's own: against the edge's length in the fold chain)
  out.strainSec = {};
  out.meanSec = {};
  for (const r of out.rows) out.meanSec[Math.floor(r.t)] = (out.meanSec[Math.floor(r.t)] || 0) + r.mean / 60;
  for (const r of out.rows) if (r.strain !== undefined) out.strainSec[Math.floor(r.t)] = Math.max(out.strainSec[Math.floor(r.t)] || 0, r.strain);
  return out;
}

// the gradient of the field: the map x -> x + D(x) must stay one-to-one (then layers cannot pass through each other)
function steepness(Fit, Sm, G) {
  const N = Sm.N,
    env = Sm.env,
    NN = Fit.NN,
    nx = G.nx,
    nz = G.nz,
    ny = G.y.length;
  let g = 0,
    gAt = '';
  const perSec = {};
  for (let k = 0; k < NS; k++) {
    const o = k * NN * 3;
    let gk = 0;
    for (let iy = 0; iy < ny; iy++)
      for (let iz = 0; iz < nz; iz++)
        for (let ix = 0; ix < nx; ix++) {
          const p = ix + nx * (iz + nz * iy);
          if (!Fit.touched[p]) continue;
          const d = (q, h, nm) => {
            if (!Fit.touched[q]) return;
            const v = (env[k] * Math.hypot(N[o + 3 * p] - N[o + 3 * q], N[o + 3 * p + 1] - N[o + 3 * q + 1], N[o + 3 * p + 2] - N[o + 3 * q + 2])) / h;
            if (v > gk) gk = v;
            if (v > g) (g = v), (gAt = `${R0.tOf(fa + k).toFixed(2)} s, node ${ix},${iz},${iy} ${nm}`);
          };
          if (ix + 1 < nx) d(p + 1, G.hx, 'x');
          if (iz + 1 < nz) d(p + nx, G.hz, 'z');
          if (iy + 1 < ny) d(p + nx * nz, G.y[iy + 1] - G.y[iy], 'y');
        }
    const sec = Math.floor(R0.tOf(fa + k));
    perSec[sec] = Math.max(perSec[sec] || 0, gk);
  }
  log(`field: steepest change between neighbouring nodes ${g.toFixed(3)} at ${gAt} (1 would fold space over); per second: ${Object.entries(perSec).map(([a, b]) => a + ':' + b.toFixed(2)).join(' ')}`);
  return g;
}

// ---- main ----
function main() {
  const S = simulate(R0);
  const W = maskAndCap(S, R0);
  const G = makeGrid(S);
  const envT = envelope(R0),
    gain = [new Float64Array(NS).fill(1), new Float64Array(NS).fill(1)], // the gates' attenuation of the simulated displacement, per half of the cloth (B, A) and frame
    stiff = new Float64Array(NS).fill(1), // and their stiffening of the fit against strain
    amp = [envT.slice(), envT.slice()];
  for (let k = 0; k < NS; k++)
    for (let h = 0; h < 2; h++) {
      gain[h][k] = 1 - (1 - CFG.hang2) * hanging(2, R0.tOf(fa + k));
      amp[h][k] *= gain[h][k];
    }
  let Fit = fitLattice(S, G, W, amp, stiff, null, null);
  const every = QUICK ? 30 : 6;
  let track = null,
    res = null,
    steep = 0;
  const ROUNDS = +opt('rounds', 8),
    streak = new Map(); // per failing frame: the rounds it has failed in a row
  for (let attempt = 0; attempt < ROUNDS; attempt++) {
    const Sm = shapeInTime(Fit, R0);
    steep = steepness(Fit, Sm, G);
    if (steep > CFG.maxSteep) {
      console.error('the displacement field is too steep to be safely one-to-one');
      process.exit(1);
    }
    const Cm = compress(Fit, Sm, R0);
    track = {
      version: 1,
      note: 'Baked cloth physics of the fukusa (first folding). Made by tools/cloth/bake.js from tools/cloth/record.js recordings; played back by src/js/42-cloth.js. Do not edit by hand.',
      t0: CFG.t0,
      fps: 60,
      frames: Cm.NF,
      grid: G,
      modes: CFG.modes,
      nodes: Cm.nodes,
      basis: Cm.basis,
      coef: Cm.coef,
      scale: Cm.scale,
      fingerprint: F.CLOTH.fingerprint(CFG.t0, CFG.t0 + (Cm.NF - 1) / 60),
      config: CFG,
      stats: { simVertices: S.n, nodes: Cm.K, storeErrorMeanMm: +Cm.err.meanMm.toFixed(4), storeErrorWorstMm: +Cm.err.worstMm.toFixed(3), steepest: +steep.toFixed(3) },
    };
    log(`track: ${Cm.NF} frames, ${Cm.K} active nodes, ${CFG.modes} modes; stored against fitted field: mean ${Cm.err.meanMm.toFixed(3)} mm, worst ${Cm.err.worstMm.toFixed(2)} mm; ${(JSON.stringify(track).length / 1024).toFixed(0)} KB`);
    res = {};
    let nfail = 0;
    const needAt = new Map(),
      strained = new Set(),
      otherwise = new Set(); // frames that fail a gate other than strain
    for (const t of TEACHERS) {
      res[t] = gates(track, REC[t], every);
      nfail += res[t].nfail || 0;
      for (const [fi, v] of res[t].need) needAt.set(fi, needAt.has(fi) ? v.map((x, h) => Math.min(x, needAt.get(fi)[h])) : v);
      for (const fi of res[t].strained) strained.add(fi);
      for (const fi of res[t].otherwise) otherwise.add(fi);
      const w = res[t].worst;
      log(`gates ${t}: ${res[t].nfail || 0} failures | largest displacement ${(w.disp * 100).toFixed(2)} cm | fastest move ${(w.move * 100).toFixed(2)} cm per frame at ${(w.moveAt || 0).toFixed(2)} s (fold chain alone ${(w.moveChain * 100).toFixed(2)}) | displacement change ${(w.dD * 1000).toFixed(2)} mm per frame at ${(w.dDAt || 0).toFixed(2)} s | strain ${(w.strain * 100).toFixed(2)} % at ${(w.strainAt || 0).toFixed(2)} s | deeper into hands ${(w.pen * 1000).toFixed(2)} mm | held points ${(w.hold * 1000).toFixed(2)} mm | off the index ${(w.touch * 1000).toFixed(1)} mm (at ${(w.touchAt || 0).toFixed(2)} s) | rays with crossed layers ${res[t].raysBad} of ${res[t].rays} | crossing triangle pairs ${res[t].crossLayer} (fold chain ${res[t].crossChain}) | pumping ${JSON.stringify(res[t].pump)} | loose end bobs ${(res[t].end.dip * 1000).toFixed(1)} mm (at ${res[t].end.dipAt.toFixed(2)} s), lifts itself ${(res[t].end.rise * 1000).toFixed(1)} mm in 0.1 s (at ${res[t].end.riseAt.toFixed(2)} s) and ${res[t].end.climbs.map((c) => `${(c.climb * 1000).toFixed(1)} mm (at ${c.at.toFixed(2)} s)`).join(' and ')} in all`);
      log(`   failing frames per second, by gate: ${Object.entries(res[t].kinds).map(([k, v]) => k + ' {' + Object.entries(v).map(([a, b]) => a + ':' + b).join(' ') + '}').join('  ') || 'none'}`);
      log(`   worst strain per second, %: ${Object.entries(res[t].strainSec).map(([a, b]) => a + ':' + (b * 100).toFixed(1)).join(' ')}`);
      log(`   mean displacement per second, mm: ${Object.entries(res[t].meanSec).map(([a, b]) => a + ':' + (b * 1000).toFixed(1)).join(' ')}`);
      log(`   largest displacement per second, mm: ${Object.entries(res[t].bigSec).map(([a, b]) => a + ':' + (b * 1000).toFixed(0)).join(' ')}`);
      for (const m of res[t].fail.slice(0, 12)) log('   FAIL ' + m);
      // the teachers' inputs are the same in the window: the second is only gated once the first passes
      if (flag('one') || nfail) break;
    }
    if (!nfail) break;
    if (attempt === ROUNDS - 1 || !needAt.size) {
      console.error(needAt.size ? 'the gates still fail after local attenuation' : 'a gate fails that local attenuation cannot mend');
      if (!flag('force')) process.exit(1);
      break;
    }
    // Attenuate the simulated displacement around the failing frames, by as much as each failure asks for (smoothly,
    // ±0.4 s), stiffen the fit against strain where an edge was strained, and fit those frames again. A frame that has
    // failed four rounds in a row is zeroed. While the two halves of the cloth are apart (the half fold, from 21.6 s until
    // B lands) only the half that failed is attenuated; and a hanging end is attenuated over its whole hang (`droops`), so
    // that a gate's correction never shows as a movement. An edge that is only strained gets two rounds of stiffening first.
    for (const fi of [...streak.keys()]) if (!needAt.has(fi)) streak.delete(fi);
    for (const fi of needAt.keys()) streak.set(fi, (streak.get(fi) || 0) + 1);
    const only = new Uint8Array(NS);
    let low = 1;
    for (let k = 0; k < NS; k++) {
      const g = [1, 1];
      let s2 = 1;
      for (const [fi, v] of needAt) {
        const near = 1 - smooth((Math.abs(fa + k - fi) / 60 - 0.1) / 0.3),
          tf = R0.tOf(fi),
          apart = tf > 21.6 && tf < LEVEL[1],
          first = attempt < 2 && strained.has(fi) && !otherwise.has(fi);
        if (strained.has(fi)) s2 = Math.max(s2, 1 + near);
        if (first) continue;
        for (let h = 0; h < 2; h++) {
          let f = streak.get(fi) >= 4 ? 0 : apart ? v[h] : Math.min(v[0], v[1]),
            w = near;
          for (let d = 0; d < 4; d += 2)
            if ((h === 1 || d === 2) && f < 1 && tf > DROOPS[d] && tf < DROOPS[d + 1]) {
              // (in small steps: this is the layer's main effect)
              f = Math.max(f, 0.85);
              w = Math.max(w, hanging(d, R0.tOf(fa + k)));
            }
          g[h] = Math.min(g[h], 1 - w * (1 - f));
        }
      }
      if (g[0] < 0.9995 || g[1] < 0.9995 || s2 > 1.0005) only[k] = 1;
      stiff[k] *= s2;
      for (let h = 0; h < 2; h++) {
        gain[h][k] *= g[h];
        amp[h][k] = envT[k] * gain[h][k];
        low = Math.min(low, gain[h][k]);
      }
    }
    log(`attenuating around ${needAt.size} failing frames (round ${attempt + 1}); lowest gain now ${low.toFixed(2)}, stiffest fit ×${Math.max(...stiff).toFixed(0)}`);
    Fit = fitLattice(S, G, W, amp, stiff, Fit, only);
  }
  {
    // where the displacement was attenuated, as spans of time, for the A half and the B half
    const spans = {};
    for (const [h, name] of [[1, 'A'], [0, 'B']]) {
      const S1 = (spans[name] = []);
      let from = -1,
        low = 1;
      for (let k = 0; k <= NS; k++) {
        const g = k < NS ? gain[h][k] : 1;
        if (g < 0.999) {
          if (from < 0) from = k;
          low = Math.min(low, g);
        } else if (from >= 0) {
          S1.push([+R0.tOf(fa + from).toFixed(2), +R0.tOf(fa + k - 1).toFixed(2), +low.toFixed(2)]);
          from = -1;
          low = 1;
        }
      }
    }
    track.stats.attenuated = spans;
    log('attenuated spans [from s, to s, lowest gain], per half: ' + JSON.stringify(spans));
  }
  track.stats.gain = +Math.min(...gain[0], ...gain[1]).toFixed(3);
  const text = JSON.stringify(track);
  if (!flag('no-write')) {
    fs.writeFileSync(OUT, text + '\n');
    log(`wrote ${path.relative(L.root, OUT)} (${(text.length / 1024).toFixed(1)} KB)`);
  }
  fs.writeFileSync(path.join(WORK, 'bake-report.json'), JSON.stringify({ cfg: CFG, stats: track.stats, gates: Object.fromEntries(TEACHERS.filter((t) => res[t]).map((t) => [t, { fail: res[t].fail, nfail: res[t].nfail || 0, worst: res[t].worst, pump: res[t].pump, rays: res[t].rays, raysBad: res[t].raysBad, crossChain: res[t].crossChain, crossLayer: res[t].crossLayer, rows: res[t].rows }])) }));
  return { S, track };
}
module.exports = { CFG, simulate, maskAndCap, makeGrid, fitLattice, shapeInTime, envelope, compress, gates, REC, F, fa, fb, NS };
if (require.main === module) main();
