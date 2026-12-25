// ---------- fukusa cloth layer: baked cloth physics, played back on top of the fold chain ----------
// The fold chain of 41-fukusa.js gives the cloth its authored shape. This layer adds a little of what real silk does on top
// of it, between the lift and the finished pad of the first folding: the end that reaches past the left palm droops, by up to
// 3 cm. The hanging triangle hardly moves (under 1 cm): it hangs taut, and its layers leave each other little room. Nothing
// is simulated in the page. A guided cloth simulation is run ahead of time on the real hand movements of the lesson
// (tools/cloth/: `node tools/cloth/record.js` then `node tools/cloth/bake.js`), and what it adds to the fold chain is stored
// in src/data/fukusa-cloth.json.
//
// What is stored is a smooth displacement of the SPACE around the cloth, in the cloth's own frame: a small lattice of nodes
// (the track's `grid`), a few dozen spatial modes over those nodes and one coefficient per mode and 1/60 s. Every vertex of
// the fold chain is moved by the displacement at its own place, so layers that lie on each other move as one and can never
// pass through each other, whatever the mesh is.
//
// The layer is a pure function of the step time, with no state carried between frames: it is the same however a moment is
// reached (playing, seeking, pose pictures, Master's view). Outside the track's window, or when the layer is off, clothBase
// returns the fold chain's own array and the page behaves exactly as it does without this file.
//
// Off switches: Settings → "Cloth physics", the address (#cloth=off), __sado.cloth(false), and a missing, damaged or stale
// track (the fingerprint of the fold chain and the hand plans is checked when the page loads). It never switches itself off
// later: the same moment would then show another cloth on Repeat.
const CLOTH = (function () {
  const KEY = 'sado.clothPhysics';
  const st = { user: true, url: true, why: '', calls: 0, ms: 0, lastMs: 0 };
  // ---- the fingerprint: the cloth's shape and pose, and both hands' plans, at 24 moments of the window ----
  // (0.1 mm steps; the baked track only fits the choreography it was made from. The second folding's clock is not part of
  // it: the track does not reach that far.)
  const PROBE = [[-0.135, -0.15], [0.135, 0.15], [0.135, -0.15], [-0.135, 0.15], [0, 0], [0.105, 0.15], [0.135, 0], [-0.07, -0.02], [0.06, 0.09], [0.02, -0.11], [-0.1, 0.1], [0.1, -0.05]];
  function fingerprint(t0, t1) {
    const out = [],
      put = (k, ...xs) => {
        for (const x of xs) out.push(Math.round(x * k) || 0);
      },
      putV = (k, v) => put(k, v.x, v.y, v.z);
    // the probe leaves the fold state as it found it
    const ang = Float64Array.from(FST.ang),
      keep = [FST.wrapHalf, FST.wrapTail, FST.drape],
      kp = [Float64Array.from(KP.pl), Float64Array.from(KP.pr), Float64Array.from(KP.o)],
      dq = DF.q.clone(),
      dp = DF.o.clone(),
      aq = FUK_AUTH.q.clone(),
      ap = FUK_AUTH.p.clone();
    const v = new THREE.Vector3(),
      q = new THREE.Quaternion(),
      P = makePlan();
    for (let k = 0; k < 24; k++) {
      const t = t0 + ((t1 - t0) * (k + 0.5)) / 24;
      fukusaFoldState(STEPS[2], t, false);
      prepareFolds();
      foldD(FUK_LEFT_CLAMP[0], FUK_LEFT_CLAMP[1], KP.pl);
      foldD(FUK_RIGHT_PINCH[0], FUK_RIGHT_PINCH[1], KP.pr);
      foldD(0, 0, KP.o);
      fukusaFrame(t);
      q.copy(DF.q).multiply(Q_DP);
      dWorld(FUK_PC, v);
      putV(1e4, v);
      put(1e4, q.x, q.y, q.z, q.w);
      FUK_AUTH.q.copy(q);
      FUK_AUTH.p.copy(v);
      for (const m of PROBE) {
        foldSilkPoint(m[0], m[1], v);
        putV(1e4, v);
      }
      // where each hand is, how it is turned and how its fingers lie
      for (const plan of [planLeft, planRight]) {
        plan(P, t, -1, -1);
        put(1e3, P.w, P.anchor, P.tau);
        putV(1e4, P.target);
        putV(1e4, P.aim);
        putV(1e3, P.F);
        putV(1e3, P.N);
        put(1e4, P.pinch == null ? -1 : P.pinch, P.gd);
        put(1e3, ...P.fingers, P.thumb, ...P.ex);
      }
    }
    FST.ang.set(ang);
    FST.wrapHalf = keep[0];
    FST.wrapTail = keep[1];
    FST.drape = keep[2];
    prepareFolds();
    KP.pl.set(kp[0]);
    KP.pr.set(kp[1]);
    KP.o.set(kp[2]);
    DF.q.copy(dq);
    DF.o.copy(dp);
    FUK_AUTH.q.copy(aq);
    FUK_AUTH.p.copy(ap);
    return out;
  }
  // where a fingerprint differs from the track's (null: it fits). One step of slack: the last digit may round either way.
  function fingerprintDiff(a, b) {
    if (!a || !b || a.length !== b.length) return 'length';
    for (let i = 0; i < a.length; i++) if (!(Math.abs(a[i] - b[i]) <= 1)) return 'entry ' + i + ': ' + a[i] + ' against ' + b[i];
    return null;
  }
  // ---- the track ----
  function bytes(b64) {
    if (typeof atob === 'function') {
      const s = atob(b64),
        u = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
      return u;
    }
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  // the track, or the reason there is none. Whatever the file holds, the page goes on: with the plain fold chain at worst.
  function decode(text) {
    try {
      return read(text);
    } catch (e) {
      return { track: null, why: 'damaged track (' + (e && e.message) + ')' };
    }
  }
  function read(text) {
    const J = typeof text === 'string' ? JSON.parse(text) : text;
    if (!J || J.version !== 1 || !J.grid) return { track: null, why: 'no track' };
    const need = (ok, what) => {
        if (!ok) throw new Error(what);
      },
      num = Number.isFinite,
      G = J.grid,
      ny = G.y.length,
      nodes = new Uint16Array(bytes(J.nodes).buffer),
      K = nodes.length,
      M = J.modes,
      NF = J.frames;
    need(num(J.t0) && num(J.fps) && J.fps > 0 && num(NF) && NF >= 2, 'time');
    need([G.x0, G.z0, G.hx, G.hz, ...G.y].every(num) && G.hx > 0 && G.hz > 0 && G.nx >= 2 && G.nz >= 2 && ny >= 2 && G.y.every((y, i) => !i || y > G.y[i - 1]), 'grid');
    need(K > 0 && nodes.every((n) => n < G.nx * G.nz * ny), 'nodes');
    need(J.scale.length === M && J.scale.every(num), 'scale');
    const b8 = new Int8Array(bytes(J.basis).buffer),
      c16 = new Int16Array(bytes(J.coef).buffer);
    need(b8.length === M * K * 3 && c16.length === NF * M, 'length');
    const basis = new Float32Array(b8.length),
      coef = new Float32Array(c16.length);
    for (let i = 0; i < b8.length; i++) basis[i] = b8[i] / 127;
    for (let f = 0; f < NF; f++) for (let k = 0; k < M; k++) coef[f * M + k] = c16[f * M + k] * J.scale[k];
    const T = { t0: J.t0, fps: J.fps, t1: J.t0 + (NF - 1) / J.fps, NF, M, K, nx: G.nx, nz: G.nz, ny, x0: G.x0, z0: G.z0, ix: 1 / G.hx, iz: 1 / G.hz, y: Float32Array.from(G.y), nodes, basis, coef, c: new Float32Array(M), field: new Float32Array(G.nx * G.nz * ny * 3), out: null, bytes: typeof text === 'string' ? text.length : 0 };
    const d = fingerprintDiff(fingerprint(T.t0, T.t1), J.fingerprint);
    if (d) return { track: null, why: 're-bake: the folding is not the one this track was made from (' + d + ')' };
    return { track: T, why: '' };
  }
  // the displacement field of the lattice at time t (frames are blended linearly)
  function fieldAt(T, t) {
    const f = Math.min(T.NF - 1.000001, Math.max(0, (t - T.t0) * T.fps)),
      i0 = Math.floor(f),
      a = f - i0,
      M = T.M,
      C = T.coef,
      c = T.c;
    for (let k = 0; k < M; k++) c[k] = C[i0 * M + k] * (1 - a) + C[(i0 + 1) * M + k] * a;
    const K3 = T.K * 3,
      B = T.basis,
      F = T.field,
      nodes = T.nodes;
    for (let j = 0; j < T.K; j++) {
      const o = 3 * nodes[j];
      F[o] = F[o + 1] = F[o + 2] = 0;
    }
    for (let k = 0; k < M; k++) {
      const ck = c[k],
        b0 = k * K3;
      if (ck === 0) continue;
      for (let j = 0; j < T.K; j++) {
        const o = 3 * nodes[j],
          b = b0 + 3 * j;
        F[o] += ck * B[b];
        F[o + 1] += ck * B[b + 1];
        F[o + 2] += ck * B[b + 2];
      }
    }
  }
  // target (mesh-local positions) -> out = target + the field at every position (trilinear between the lattice nodes)
  function displace(T, src, out, n) {
    const F = T.field,
      nx = T.nx,
      nz = T.nz,
      Y = T.y,
      top = T.ny - 2,
      sz = 3 * nx,
      sy = 3 * nx * nz,
      mx = nx - 1.0001,
      mz = nz - 1.0001,
      x0 = T.x0,
      z0 = T.z0,
      rx = T.ix,
      rz = T.iz;
    for (let i = 0, o = 0; i < n; i++, o += 3) {
      const x = src[o],
        y = src[o + 1],
        z = src[o + 2];
      let gx = (x - x0) * rx,
        gz = (z - z0) * rz;
      gx = gx < 0 ? 0 : gx > mx ? mx : gx;
      gz = gz < 0 ? 0 : gz > mz ? mz : gz;
      const ix = gx | 0,
        iz = gz | 0,
        fx = gx - ix,
        fz = gz - iz;
      let iy = 0;
      while (iy < top && y >= Y[iy + 1]) iy++;
      let fy = (y - Y[iy]) / (Y[iy + 1] - Y[iy]);
      fy = fy < 0 ? 0 : fy > 1 ? 1 : fy;
      const gy = 1 - fy,
        w00 = (1 - fx) * (1 - fz),
        w10 = fx * (1 - fz),
        w01 = (1 - fx) * fz,
        w11 = fx * fz;
      // the cell's four columns of nodes, below (a, b) and above (c, d); written out per component: this loop is the
      // layer's whole cost in the page
      const a = 3 * (ix + nx * (iz + nz * iy)),
        b = a + sz,
        c = a + sy,
        d = c + sz;
      out[o] = x + gy * (w00 * F[a] + w10 * F[a + 3] + w01 * F[b] + w11 * F[b + 3]) + fy * (w00 * F[c] + w10 * F[c + 3] + w01 * F[d] + w11 * F[d + 3]);
      out[o + 1] = y + gy * (w00 * F[a + 1] + w10 * F[a + 4] + w01 * F[b + 1] + w11 * F[b + 4]) + fy * (w00 * F[c + 1] + w10 * F[c + 4] + w01 * F[d + 1] + w11 * F[d + 4]);
      out[o + 2] = z + gy * (w00 * F[a + 2] + w10 * F[a + 5] + w01 * F[b + 2] + w11 * F[b + 5]) + fy * (w00 * F[c + 2] + w10 * F[c + 5] + w01 * F[d + 2] + w11 * F[d + 5]);
    }
    return out;
  }
  const loaded = decode(/*@TEXT:src/data/fukusa-cloth.json@*/ || 'null');
  const T = loaded.track;
  st.why = loaded.why;
  if (st.why && typeof console !== 'undefined') console.warn('cloth physics off: ' + st.why);
  // ---- switches ----
  try {
    if (typeof localStorage !== 'undefined' && localStorage.getItem(KEY) === 'off') st.user = false;
  } catch (e) {}
  if (typeof location !== 'undefined' && (/(?:^|[#&])cloth=(?:off|0)\b/.test(location.hash || '') || /[?&]cloth=(?:off|0)\b/.test(location.search || ''))) st.url = false;
  const active = () => !!T && st.user && st.url;
  const now = () => (typeof performance !== 'undefined' ? performance.now() : 0);
  // the cloth's base shape for the settle: the fold chain's array itself, or this layer's own buffer inside the window
  function base(target, t) {
    if (!active() || !(t > T.t0 && t < T.t1)) return target;
    const t0 = now();
    if (!T.out || T.out.length !== target.length) T.out = new Float32Array(target.length);
    fieldAt(T, t);
    displace(T, target, T.out, target.length / 3);
    const ms = now() - t0;
    st.calls++;
    st.ms += ms;
    st.lastMs = ms;
    return T.out;
  }
  function set(on, remember) {
    const was = active();
    st.user = !!on;
    if (remember) {
      try {
        localStorage.setItem(KEY, on ? 'on' : 'off');
      } catch (e) {}
    }
    if (button) paint();
    if (active() !== was) redraw();
    return active();
  }
  // the pictures already drawn of the folding show the cloth from before the switch: draw them again
  function redraw() {
    if (typeof poseUI !== 'undefined' && step === 2) posesRedraw();
    // the gesture stills and the Key gestures cards (56-closeups.js and 59-closeup-panel.js, in a build that has them)
    if (typeof CU !== 'undefined') {
      for (const k of [...CU.stills.keys()]) if (k.includes('|2|')) CU.stills.delete(k);
      CU.stillOn = null;
      CU.renderKey = '';
      if (closeupPanel) closeupPanel.invalidate();
    }
  }
  // ---- Settings: one button beside "Motion" ----
  let button = null;
  function paint() {
    const on = active();
    button.setAttribute('aria-pressed', String(on));
    button.textContent = 'Cloth physics: ' + (on ? 'on' : 'off');
    button.disabled = !T || !st.url;
  }
  if (typeof document !== 'undefined' && document.getElementById && document.getElementById('motionBtn')) {
    button = document.createElement('button');
    button.className = 'tbtn';
    button.id = 'clothBtn';
    button.title = 'On: the silk cloth sags and droops as it is folded (pre-computed cloth physics). Off: the plain folded shape.';
    button.addEventListener('click', () => set(!active(), true));
    document.getElementById('motionBtn').after(button);
    paint();
  }
  // ---- tools: window.__sado.cloth (added once 90-main has made __sado) ----
  function tool(on) {
    if (on != null) set(on, false);
    return active();
  }
  tool.stats = () => ({
    on: active(),
    track: !!T,
    why: st.why,
    setting: st.user,
    address: st.url,
    window: T ? [T.t0, T.t1] : null,
    msPerFrame: st.calls ? st.ms / st.calls : 0,
    lastMs: st.lastMs,
    calls: st.calls,
    substeps: 0, // nothing is integrated in the page (the bake ran 24 substeps per 1/60 s)
    checkpoints: 0, // none needed: the layer is a pure function of time
    frames: T ? T.NF : 0,
    modes: T ? T.M : 0,
    nodes: T ? T.K : 0,
    bytes: T ? T.bytes : 0,
  });
  tool.fingerprint = () => (T ? fingerprint(T.t0, T.t1) : null);
  tool.base = (t) => base(fukusaTarget, t); // the layer's shape of the current fold state at time t (mesh-local)
  // what tools/cloth/record.js reads while it plays the lesson: the fold state, the hand plans and the settle's inputs
  tool.internals = () => ({ FST, PLAN, PREV, FUK_SETTLE, FUK_MESH, fukusaBelt, handContact, handling: fukusaHandling, lower: fukusaLowerObi, MX: typeof MX === 'undefined' ? -1 : MX, HOST_Z: typeof HOST_Z === 'undefined' ? -0.17 : HOST_Z });
  if (typeof window !== 'undefined')
    Promise.resolve().then(() => {
      if (window.__sado) window.__sado.cloth = tool;
    });
  return { base, set, active, tool, fingerprint, fingerprintDiff, decode, fieldAt, displace };
})();
function clothBase(target, t) {
  return CLOTH.base(target, t);
}
