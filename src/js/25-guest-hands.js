// ---------- the guest's hands: poses, grips on things, and a small timeline ----------
// How to give the guest part a gesture. Everything here is one object, GUEST (tools: __sado.guest).
//
//   GUEST.play([ key, key, ... ], done)     moves hands, body and things; returns the running move
//     key = { t,                            seconds from the start; each key's movement begins at the key before it (or `over`
//                                           seconds before t)
//             L, R,                         where that hand is at t: a pose (below); it stays there until its next key
//             arc,                          the hands (or the thing) rise this many metres on the way
//             o: { bowl: { pos, rot } },    a thing of O at t (stage metres, Euler angles as in O.*.rotation)
//             lean: [pitch, turn, tilt],    the trunk (radians; pitch + = forwards, 1.0 = a formal bow). What the hands need to
//                                           reach is added by itself
//             look: [x, y, z],              what the eyes turn to (stage), 'host' or null (follow the hands)
//             take: { R: 'bowl' },          from t on that thing goes where that hand goes, held exactly as it is at that moment
//             drop: ['R'],                  from t on it stays where it is
//             do() {} }                     called when t is reached
//     A new play() first finishes the one before it (at once), so that hands and things stay together. Hands that rest where
//     they are keep to their pose, also on a thing that something else is moving.
//   move.finish() / GUEST.finish()          the end at once: every key's o, take, drop and do(), then done()
//   GUEST.set(L, R)                         both hands there now; GUEST.rest(seconds) back to the lap
//
//   A pose is one of
//     'lap'                                 at rest: the right hand over the left in the lap; 'thigh': each on its own thigh
//     { on: 'bowl', grip: 'side' }          a grip on a thing of O. The hand stays on it wherever the thing goes, whoever moves it
//                                           (a key's `o`, a tween of 70-guest, movePick, the pointer)
//         bowl:     palm     the left palm under the foot            side     beside it, fingers round the wall, thumb at the near side
//                   rim      thumb and finger on the rim nearest the guest (at: [x, z] = another place on the rim, bowl frame)
//         chasen:   whisk    from above, thumb against two fingers; standing on the tatami or turned over in the bowl alike
//         kuromoji: pick     near its end, thumb and forefinger, like a small knife
//         sensu:    fan      from above, thumb nearest the guest     kaishi:  paper  thumb on top, fingers under its near edge
//     { put: 'palms' | 'tips', at: [x, z] } the palm, or only the fingertips, on the tatami (stage x, z). The height is found so
//                                           that the skin just touches
//     { pinch: gap, at: [x, y, z], tip, pad } thumb and forefinger closed on a place (stage), `gap` metres apart. tip: the way the
//                                           forefinger points, pad: from the forefinger to the thumb
//     { at: [x, y, z], fwd, back, touch }   free: `touch` ('palm', 'tips', 'pinch' or a point of the hand) is at `at`; fwd = the way
//                                           the fingers point, back = the way the back of the hand faces
//     Any pose takes fingers (0 straight ... 1 fist; or four numbers from the forefinger on), thumb (0 beside the palm ... 1
//     across it), tuck (0 ... 1: the thumb straight along the forefinger, for a flat hand), and turn (radians about the vertical, + = the fingers further inwards).
//     Directions are the guest's own and are written for either hand: [outwards, up, forwards].
//
//   GUEST.contact('R', 'bowl')              how the hand touches: signed distances in metres from the skin of palm, tips and thumb
//                                           to the thing, 'floor', 'lap' or 'hand' (the other hand); least < 0 = it goes in
//   GUEST.check()                           the whole guest: hands in the lap, the tatami, the bowl's clay or each other; arms in
//                                           the lap or the trunk; error = how far a hand is from where its pose wants it
//   GUEST.reach([x, y, z])                  the lean (radians) needed to touch that stage point, and what is missing even then
//   GUEST.eyes(cap)                         where the eyes are now (stage), leaning with the body up to `cap` radians (0.35): further
//                                           forwards they would look straight down. The views of 70-guest look from here
//   GUEST.grips                             the table of grips, for tuning one while looking at it
const GUEST = (() => {
  const V = (x, y, z) => new THREE.Vector3(x, y, z),
    Q = () => new THREE.Quaternion(),
    DOWN = -1;
  const lerp = (a, b, u) => a + (b - a) * u,
    clamp01 = (u) => Math.max(0, Math.min(1, u)),
    glide = (u) => ((u = clamp01(u)), u * u * u * (u * (6 * u - 15) + 10)); // no jerk where a movement starts or ends
  const SKIN_PALM = 0.0109; // the palm's skin below the wrist's middle line (22-body-parts, palmGeo)
  let body = null, // the drawn guest (24-guest-body), made on first use
    on = false,
    clock = 0,
    move = null,
    snap = true;
  const carried = {}; // name of a thing -> { side, p, q }: its place in that hand's frame
  const still = window.matchMedia ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

  // ---- a resolved hand: where the wrist is and how the hand stands (guest space) ----
  const newHand = () => ({ w: V(), q: Q(), local: V(0, -SKIN_PALM, 0.055), fingers: [0.2, 0.2, 0.2, 0.2], thumb: 0.2, pinch: 0.01, pinchW: 0, tuck: 0 });
  const copyHand = (a, b) => {
    a.w.copy(b.w);
    a.q.copy(b.q);
    a.local.copy(b.local);
    for (let i = 0; i < 4; i++) a.fingers[i] = b.fingers[i];
    a.thumb = b.thumb;
    a.pinch = b.pinch;
    a.pinchW = b.pinchW;
    a.tuck = b.tuck;
    return a;
  };
  const m4 = new THREE.Matrix4(),
    X = V(),
    F = V(),
    N = V(),
    tA = V(),
    tB = V(),
    tC = V(),
    qA = Q(),
    qB = Q();
  function frame(f, n, q) {
    F.copy(f).normalize();
    N.copy(n).addScaledVector(F, -n.dot(F)).normalize();
    X.crossVectors(N, F);
    return q.setFromRotationMatrix(m4.makeBasis(X, N, F));
  }
  // the bend of the forefinger's end bone from the hand's own direction (handPoints, 20-rig)
  const bend = (c) => 0.1 + c * 1.2 + 0.12 + c * 1.35;

  // the skin of a hand as small balls: four fingers and the thumb along their bones, the palm as a flat grid
  const HP = GUEST_RIG.makeHandPoints(),
    PALM = [];
  for (const x of [-0.024, -0.008, 0.008, 0.024]) for (const z of [0.012, 0.036, 0.06, 0.084]) PALM.push([x * (0.75 + z * 2.6), -0.0015 + 0.02 * z, z, 0.0098 - 0.03 * z]);
  const BALLS = 4 * 7 + 6 + PALM.length;
  const newSkin = () => Array.from({ length: BALLS }, () => ({ p: V(), r: 0, part: '' }));
  function skinOf(a, out) {
    // a: { side, wrist, fwd, up, fingers, thumb, pinch, pinchW } as handPoints takes it
    GUEST_RIG.handPoints(a, HP);
    let n = 0;
    const put = (A, B, u, r, part) => {
      const b = out[n++];
      b.p.lerpVectors(A, B, u);
      b.r = r;
      b.part = part;
    };
    for (let i = 0; i < 4; i++) {
      const r = HP.rad[i];
      for (const u of [0, 0.33, 0.67]) put(HP.base[i], HP.mid[i], u, r * 0.96, 'finger' + i);
      for (const u of [0, 0.33, 0.67]) put(HP.mid[i], HP.tip[i], u, r * 0.9, 'finger' + i);
      put(HP.tip[i], HP.tip[i], 0, HP.tipR[i], 'tip' + i);
    }
    for (const u of [0.15, 0.55]) put(HP.thumbBase, HP.thumbMid, u, 0.0088, 'thumb');
    for (const u of [0, 0.4, 0.8]) put(HP.thumbMid, HP.thumbTip, u, 0.0078, 'thumb');
    put(HP.thumbTip, HP.thumbTip, 0, BODY.thumb[2], 'thumbTip');
    for (const [x, y, z, r] of PALM) {
      const b = out[n++];
      b.p.copy(a.wrist).addScaledVector(HP.X, x).addScaledVector(a.up, y).addScaledVector(a.fwd, z);
      b.r = r;
      b.part = 'palm';
    }
    return out;
  }
  const virtual = { side: 1, wrist: V(), fwd: V(), up: V(), curl: 0, fingers: null, thumb: 0, pinch: 0, pinchW: 0, tuck: 0 };
  const asArm = (h, side) => {
    virtual.side = side;
    virtual.wrist.copy(h.w);
    virtual.fwd.set(0, 0, 1).applyQuaternion(h.q);
    virtual.up.set(0, 1, 0).applyQuaternion(h.q);
    virtual.fingers = h.fingers;
    virtual.thumb = h.thumb;
    virtual.pinch = h.pinch;
    virtual.pinchW = h.pinchW;
    virtual.tuck = h.tuck;
    return virtual;
  };
  const skinA = newSkin(),
    skinB = newSkin();

  // ---- grips on things. In the thing's own frame: at(s, pose); s = +1 left hand, -1 right hand. level: the thing may turn about
  // its axis under the hand (a bowl), only its tilt is followed ----
  const RIM = 0.0632;
  const GRIPS = {
    bowl: {
      palm: { at: (s) => [s * 0.0024, 0.0026, 0.0039], touch: [0, -SKIN_PALM, 0.062], fwd: [-0.708, 0.023, 0.706], back: [-0.01, DOWN, 0.006], fingers: [0.24, 0.24, 0.24, 0.24], thumb: 0.07, level: true },
      side: { at: (s) => [s * 0.0605, 0.0543, -0.0022], touch: 'palm', fwd: [-0.317, 0.084, 0.945], back: [0.737, -0.097, 0.669], fingers: [0.464, 0.368, 0.364, 0.294], pinch: 0.0978, level: true },
      rim: { at: (s, p) => (p.at ? [p.at[0], 0.0718, p.at[1]] : [s * 0.0084, 0.0718, 0.0617]), touch: 'pinch', pinch: 0.001, tip: [-0.524, -0.817, -0.239], pad: [-0.254, -0.175, -0.951], fingers: [0.631, 0.503, 0.657, 0.561], level: true },
    },
    chasen: { whisk: { at: (s) => [s * -0.0066, 0.0307, 0.0047], touch: 'pinch', pinch: 0.0082, tip: [0.008, -0.975, -0.222], pad: [-0.481, -0.331, -0.812], fingers: [0.459, 0.518, 0.473, 0.368], level: true, upright: true } },
    kuromoji: { pick: { at: (s) => [s * -0.0014, -0.0008, 0.0291], touch: 'pinch', pinch: 0.0011, tip: [-0.163, -0.043, 0.986], pad: [-0.872, -0.49, 0.003], fingers: [0.087, 0.19, 0.292, 0.391], along: true } },
    sensu: { fan: { at: (s) => [s * 0.05, 0.0062, -0.0005], touch: 'pinch', pinch: 0.0236, tip: [0.096, -0.982, -0.164], pad: [-0.384, -0.362, -0.849], fingers: [0.515, 0.474, 0.527, 0.429], level: true } },
    kaishi: { paper: { at: (s) => [s * 0.0578, 0.0003, 0.0309], touch: 'pinch', pinch: 0.0021, tip: [-0.441, 0.223, 0.87], pad: [0.263, 0.96, -0.098], fingers: [0.104, 0.082, 0.054, 0.045], level: true } },
  };
  // free poses with a name
  const PUT = {
    palms: { fwd: [-0.34, -0.08, 0.94], back: [0, 1, 0.08], fingers: [-0.1, -0.1, -0.1, -0.1], tuck: 1 }, // flat, turned a little in
    tips: { fwd: [-0.2, -0.78, 0.6], back: [0, 0.62, 0.78], fingers: [0.07, 0.06, 0.06, 0.09], thumb: 0.12 }, // the light bow
  };
  const LAP = {
    // the left hand lies in the lap, the right one on it
    lap: [
      { x: 0.012, z: 0.245, fwd: [-0.9, 0, 0.42], fingers: [0.1, 0.1, 0.12, 0.16], tuck: 1 },
      { x: 0.006, z: 0.23, fwd: [-0.88, 0, 0.46], fingers: [0.14, 0.12, 0.13, 0.17], tuck: 1 },
    ],
    thigh: [
      { x: 0.098, z: 0.26, fwd: [-0.36, 0, 0.93], fingers: [0.1, 0.09, 0.1, 0.14], tuck: 0.8 },
      { x: 0.098, z: 0.26, fwd: [-0.36, 0, 0.93], fingers: [0.1, 0.09, 0.1, 0.14], tuck: 0.8 },
    ],
  };
  const four = (f, d) => (f == null ? d : typeof f === 'number' ? [f, f, f, f] : f);
  const own = (v, s, out) => out.set(v[0] * s, v[1], v[2]); // [outwards, up, forwards] -> guest space

  // shape and contact point of a pose, in the hand's own frame (X across, up out of the back, forwards)
  function shape(p, g, side, h) {
    const f = four(p.fingers, g.fingers || [0.2, 0.2, 0.2, 0.2]);
    for (let i = 0; i < 4; i++) h.fingers[i] = f[i];
    h.thumb = p.thumb != null ? p.thumb : g.thumb != null ? g.thumb : 0.25;
    h.tuck = p.tuck != null ? p.tuck : p.thumb != null ? 0 : g.tuck || 0;
    const pinch = p.pinch != null ? p.pinch : g.pinch;
    h.pinchW = pinch == null ? 0 : 1;
    if (pinch != null) h.pinch = pinch;
    const touch = p.touch || g.touch || 'palm';
    if (Array.isArray(touch)) return h.local.fromArray(touch);
    if (touch === 'palm') return h.local.set(0, -SKIN_PALM, 0.055);
    h.w.set(0, 0, 0);
    h.q.set(0, 0, 0, 1);
    GUEST_RIG.handPoints(asArm(h, side), HP);
    if (touch === 'pinch') return h.local.copy(HP.pinchMid);
    return h.local.copy(HP.tip[0]).add(HP.tip[1]).add(HP.tip[2]).multiplyScalar(1 / 3); // tips
  }
  // the hand's frame from the two directions of a pose
  function stand(p, g, side, h) {
    const tip = p.tip || g.tip;
    if (tip && !p.fwd) {
      // given: the way the forefinger's end bone points (d) and the way from its pad to the thumb (e)
      own(tip, side, tB).normalize();
      own(p.pad || g.pad, side, tC).addScaledVector(tB, -tC.dot(tB)).normalize();
      const c = bend(h.fingers[0]);
      tA.copy(tB).multiplyScalar(Math.cos(c)).addScaledVector(tC, -Math.sin(c)); // fwd
      tB.multiplyScalar(-Math.sin(c)).addScaledVector(tC, -Math.cos(c)); // back
      frame(tA, tB, h.q);
    } else frame(own(p.fwd || g.fwd, side, tA), own(p.back || g.back, side, tB), h.q);
    if (p.turn) h.q.premultiply(qB.setFromAxisAngle(tA.set(0, 1, 0), -side * p.turn));
  }
  const objP = V(),
    objQ = Q(),
    eul = new THREE.Euler();
  // a thing's place in guest space (the stage is this space's mirror image in z, so a turn about x or y changes its sign)
  function readThing(o, level) {
    s2g(o.position, objP);
    if (level) objQ.setFromEuler(eul.set(o.rotation.x, 0, o.rotation.z, 'XYZ'));
    else objQ.copy(o.quaternion);
    objQ.set(-objQ.x, -objQ.y, objQ.z, objQ.w);
  }
  const lapCache = {};
  function resolve(p, side, h) {
    if (p.w) return copyHand(h, p); // already resolved: a hand as it was at some moment
    if (typeof p === 'string') return copyHand(h, lapCache[p + side] || layInLap(p, side));
    if (p.on) {
      const g = GRIPS[p.on][p.grip],
        o = O[p.on];
      shape(p, g, side, h);
      stand(p, g, side, h);
      readThing(o, g.level);
      const at = g.at(side, p);
      tC.set(at[0], at[1], -at[2]);
      if (g.along) {
        // the hand lies along the thing: "forwards" is from the grip to its tip
        tA.set(0, 0, 1).applyQuaternion(objQ);
        qA.setFromUnitVectors(tB.set(0, 0, 1), tA);
        h.q.premultiply(qA);
      } else if (!g.upright) h.q.premultiply(objQ); // (a whisk turns over in a hand that stays upright)
      tC.applyQuaternion(objQ).add(objP);
      h.w.copy(tA.copy(h.local).applyQuaternion(h.q)).negate().add(tC);
      return h;
    }
    if (p.put) {
      const g = PUT[p.put];
      shape(p, Object.assign({ touch: p.put === 'tips' ? 'tips' : 'palm' }, g), side, h);
      stand(p, g, side, h);
      tC.set(p.at[0], 0, GUEST_Z - p.at[1]);
      h.w.copy(tA.copy(h.local).applyQuaternion(h.q)).negate().add(tC);
      layDown(h, side, () => 0);
      return h;
    }
    const at = typeof p.at === 'function' ? p.at() : p.at;
    shape(p, { touch: p.pinch != null ? 'pinch' : 'palm', fingers: p.pinch != null ? [0.4, 0.46, 0.56, 0.66] : null }, side, h);
    stand(p, { fwd: [-0.2, -0.1, 1], back: [0, 1, 0], pad: [0, 0, -1] }, side, h);
    tC.set(at[0], at[1], GUEST_Z - at[2]);
    h.w.copy(tA.copy(h.local).applyQuaternion(h.q)).negate().add(tC);
    return h;
  }
  // lower or lift a hand until its skin just touches the surface heightAt(x, z)
  function layDown(h, side, heightAt) {
    let gap = Infinity;
    for (const b of skinOf(asArm(h, side), skinA)) gap = Math.min(gap, b.p.y - b.r - heightAt(b.p.x, b.p.z));
    h.w.y -= gap;
  }
  // the two hands in the lap: worked out once (the lap does not move while the guest sits)
  function layInLap(name, side) {
    let under = null;
    for (const s of [1, -1]) {
      const p = LAP[name][s > 0 ? 0 : 1],
        h = newHand();
      shape(p, { touch: 'palm' }, s, h);
      // along the slope of the lap at that place
      const e = 0.03,
        y = (x, z) => body.lapTop(x, z),
        sx = (y(p.x * s + e, p.z) - y(p.x * s - e, p.z)) / (2 * e),
        sz = (y(p.x * s, p.z + e) - y(p.x * s, p.z - e)) / (2 * e);
      tB.set(-sx, 1, -sz).normalize();
      own(p.fwd, s, tA).addScaledVector(tB, -own(p.fwd, s, tC).dot(tB));
      frame(tA, tB, h.q);
      tC.set(p.x * s, y(p.x * s, p.z), p.z);
      h.w.copy(tA.copy(h.local).applyQuaternion(h.q)).negate().add(tC);
      layDown(h, s, (x, z) => {
        let top = y(x, z);
        if (under)
          for (const b of under) {
            const d2 = b.r * b.r - (b.p.x - x) * (b.p.x - x) - (b.p.z - z) * (b.p.z - z);
            if (d2 > 0) top = Math.max(top, b.p.y + Math.sqrt(d2));
          }
        return top;
      });
      if (name === 'lap' && !under) under = skinOf(asArm(h, s), newSkin());
      lapCache[name + s] = h;
    }
    return lapCache[name + side];
  }

  // ---- what each hand, the trunk and the eyes are doing: from one pose to the next ----
  const chan = {};
  for (const k of ['L', 'R']) chan[k] = { side: k === 'L' ? 1 : -1, from: 'lap', to: 'lap', t0: 0, t1: 0, arc: 0, now: newHand(), a: newHand(), b: newHand() };
  const trunk = { from: [0, 0, 0], to: [0, 0, 0], t0: 0, t1: 0, now: [0, 0, 0] };
  const gaze = { to: 'host', p: V(0, 0.75, 1.6) };
  function blend(c, time) {
    const u = c.t1 > c.t0 ? glide((time - c.t0) / (c.t1 - c.t0)) : 1;
    if (u >= 1) return resolve(c.to, c.side, c.now);
    const a = resolve(c.from, c.side, c.a);
    if (u <= 0) return copyHand(c.now, a);
    const b = resolve(c.to, c.side, c.b),
      h = c.now;
    h.w.lerpVectors(a.w, b.w, u);
    h.w.y += c.arc * Math.sin(Math.PI * u);
    h.q.copy(a.q).slerp(b.q, u);
    h.local.lerpVectors(a.local, b.local, u);
    for (let i = 0; i < 4; i++) h.fingers[i] = lerp(a.fingers[i], b.fingers[i], u);
    h.thumb = lerp(a.thumb, b.thumb, u);
    h.tuck = lerp(a.tuck, b.tuck, u);
    h.pinchW = lerp(a.pinchW, b.pinchW, u);
    h.pinch = !a.pinchW ? b.pinch : !b.pinchW ? a.pinch : lerp(a.pinch, b.pinch, u);
    return h;
  }

  // ---- the timeline ----
  function play(keys, done) {
    if (move) finish();
    const list = keys.slice().sort((a, b) => a.t - b.t),
      m = { keys: list, t: 0, i: 0, dur: list.length ? list[list.length - 1].t : 0, done, things: [], finish: () => move === m && finish() };
    move = m;
    begin(m);
    return m;
  }
  function settle(c, pose) {
    c.from = c.to = pose;
    c.t0 = c.t1 = 0;
    c.arc = 0;
  }
  // set the channels off towards key i (its movement starts at the key before it)
  function begin(m) {
    const key = m.keys[m.i];
    if (!key) return;
    const before = m.i ? m.keys[m.i - 1].t : 0,
      t0 = key.over != null ? Math.max(before, key.t - key.over) : before;
    for (const k of ['L', 'R'])
      if (key[k]) {
        const c = chan[k];
        c.from = c.to;
        c.to = key[k];
        c.t0 = t0;
        c.t1 = key.t;
        c.arc = key.arc || 0;
      }
    if (key.lean) {
      trunk.from = trunk.to.slice();
      trunk.to = key.lean.slice();
      trunk.t0 = t0;
      trunk.t1 = key.t;
    }
    if ('look' in key) gaze.to = key.look;
    m.things = Object.entries(key.o || {}).map(([name, to]) => ({ o: O[name], to, t0, t1: key.t, arc: key.arc || 0, pos: O[name].position.clone(), rot: O[name].rotation.clone() }));
  }
  function moveThings(m, time) {
    for (const w of m.things) {
      const u = w.t1 > w.t0 ? glide((time - w.t0) / (w.t1 - w.t0)) : 1;
      if (w.to.pos) {
        w.o.position.lerpVectors(w.pos, tA.fromArray(w.to.pos), u);
        w.o.position.y += w.arc * Math.sin(Math.PI * u);
      }
      if (w.to.rot) w.o.rotation.set(lerp(w.rot.x, w.to.rot[0], u), lerp(w.rot.y, w.to.rot[1], u), lerp(w.rot.z, w.to.rot[2], u));
    }
  }
  // key i has been reached
  function reached(m, atOnce) {
    const key = m.keys[m.i];
    moveThings(m, key.t);
    if (atOnce && (key.take || key.drop)) solve(0, key.t); // the hands have not been laid out for this moment yet
    for (const k of key.drop || []) release(k);
    for (const k in key.take || {}) carry(k, key.take[k]);
    m.i++;
    begin(m); // before do(), which may start another play()
    if (key.do) key.do();
  }
  function run(dt) {
    const m = move;
    if (!m) return;
    m.t += dt;
    while (move === m && m.i < m.keys.length && m.t >= m.keys[m.i].t) reached(m);
    if (move !== m) return;
    if (m.i >= m.keys.length) end(m);
    else moveThings(m, m.t);
  }
  function end(m) {
    for (const k of ['L', 'R']) settle(chan[k], chan[k].to);
    trunk.t1 = trunk.t0;
    move = null;
    if (m.done) m.done();
  }
  function finish() {
    const m = move;
    if (!m) return;
    while (move === m && m.i < m.keys.length) {
      m.t = m.keys[m.i].t;
      reached(m, true);
    }
    if (move === m) end(m);
    snap = true;
  }
  function set(L, R) {
    if (move) finish();
    if (L) settle(chan.L, L);
    if (R) settle(chan.R, R);
    snap = true;
  }

  // ---- a thing that goes where the hand goes ----
  const handQ = Q();
  function handFrame(k) {
    const a = GUEST_RIG.S.arms[chan[k].side];
    frame(a.fwd, a.up, handQ);
    return a.wrist;
  }
  function carry(k, name) {
    const w = handFrame(k),
      c = chan[k];
    readThing(O[name], false);
    qA.copy(handQ).invert();
    carried[name] = { k, p: objP.clone().sub(w).applyQuaternion(qA), q: qA.clone().multiply(objQ) };
    // a hand that was following the thing now leads it
    if (c.to && c.to.on === name) settle(c, copyHand(newHand(), c.now));
  }
  function release(k) {
    for (const name in carried) if (!k || carried[name].k === k) delete carried[name];
  }
  function bring(k, w, q) {
    for (const name in carried) {
      const c = carried[name];
      if (c.k !== k) continue;
      tA.copy(c.p).applyQuaternion(q).add(w);
      O[name].position.set(tA.x, tA.y, GUEST_Z - tA.z);
      qA.copy(q).multiply(c.q);
      O[name].quaternion.set(-qA.x, -qA.y, qA.z, qA.w);
    }
  }

  // ---- each frame ----
  const plan = () => ({ w: 1, F: V(), N: V(), fingers: [0, 0, 0, 0], gd: 0.08, thumb: 0, pinch: null, pinchW: 0, lat: false, level: 0, cLocal: V(), cGoal: V() });
  const inp = { legs: 0, torso: [0, 0, 0], L: { grip: V(), mode: 'down', clear: 0.004, fk: plan() }, R: { grip: V(), mode: 'down', clear: 0.004, fk: plan() }, focus: V(), dt: 0, snap: true };
  function solve(dt, time) {
    // hands that carry something first: the other hand may hold on to the same thing
    const leads = (k) => Object.values(carried).some((c) => c.k === k),
      order = leads('L') && !leads('R') ? ['L', 'R'] : ['R', 'L'];
    for (const k of order) {
      const h = blend(chan[k], time),
        I = inp[k],
        K = I.fk;
      bring(k, h.w, h.q);
      K.F.set(0, 0, 1).applyQuaternion(h.q);
      K.N.set(0, 1, 0).applyQuaternion(h.q);
      I.grip.copy(h.w).addScaledVector(K.F, K.gd);
      for (let i = 0; i < 4; i++) K.fingers[i] = h.fingers[i];
      K.thumb = h.thumb;
      K.tuck = h.tuck;
      K.pinch = h.pinchW > 0 ? h.pinch : null;
      K.pinchW = h.pinchW;
      K.cLocal.copy(h.local);
      K.cGoal.copy(h.local).applyQuaternion(h.q).add(h.w);
    }
    const u = trunk.t1 > trunk.t0 ? glide((time - trunk.t0) / (trunk.t1 - trunk.t0)) : 1;
    for (let i = 0; i < 3; i++) trunk.now[i] = lerp(trunk.from[i], trunk.to[i], u);
    inp.torso[0] = trunk.now[0];
    inp.torso[1] = trunk.now[1];
    inp.torso[2] = trunk.now[2];
    if (!still.matches) inp.torso[0] -= 0.006 * (0.5 - 0.5 * Math.cos((clock * Math.PI * 2) / 4.6)); // quiet breathing: the chest rises
    if (gaze.to === 'host') gaze.p.set(0, 0.62, GUEST_Z - 0.1);
    else if (gaze.to) gaze.p.set(gaze.to[0], gaze.to[1], GUEST_Z - gaze.to[2]);
    else gaze.p.copy(inp.L.grip).add(inp.R.grip).multiplyScalar(0.5);
    inp.focus.copy(gaze.p);
    inp.dt = dt;
    inp.snap = snap || dt === 0;
    GUEST_RIG.solve(inp);
    for (const k of order) if (leads(k)) bring(k, handFrame(k), handQ); // where the hand really came to
  }
  function update(dt) {
    if (!on) return;
    clock += dt;
    run(dt);
    solve(dt, move ? move.t : 0);
    snap = false;
    body.update(GUEST_RIG.S);
  }

  // ---- coming and going ----
  function reset() {
    move = null;
    release();
    for (const k of ['L', 'R']) settle(chan[k], 'lap');
    trunk.from = [0, 0, 0];
    trunk.to = [0, 0, 0];
    trunk.t0 = trunk.t1 = 0;
    gaze.to = 'host';
    clock = 0;
    snap = true;
  }
  function enter() {
    if (!body) {
      GUEST_RIG.solve({ legs: 0, torso: [0, 0, 0], L: { grip: V(0.1, 0.25, 0.27) }, R: { grip: V(-0.1, 0.25, 0.27) }, focus: null, snap: true });
      body = makeGuestBody();
      body.update(GUEST_RIG.S);
    }
    reset();
    if (!on) scene.add(body.root);
    on = true;
    O.cushion.visible = false; // a guest in the tea room sits on the tatami
    update(0);
  }
  function leave() {
    if (!on) return;
    reset();
    on = false;
    scene.remove(body.root);
    O.cushion.visible = true;
  }

  // ---- measuring (tests, and for judging a new pose) ----
  let profile = null;
  // signed distance from a point of the bowl's own frame to its clay: the lathe's outline is a closed shape in (radius, height)
  function clay(p) {
    if (!profile) profile = O.bowl.children[0].geometry.parameters.points.map((q) => [q.x, q.y]);
    const r = Math.hypot(p.x, p.z),
      y = p.y;
    let d = Infinity,
      inside = false;
    for (let i = 0; i < profile.length - 1; i++) {
      const [ax, ay] = profile[i],
        [bx, by] = profile[i + 1],
        dx = bx - ax,
        dy = by - ay,
        u = clamp01(((r - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1));
      d = Math.min(d, Math.hypot(r - ax - dx * u, y - ay - dy * u));
      if (ay > y !== by > y && r < ax + ((y - ay) * dx) / dy) inside = !inside;
    }
    return inside ? -d : d;
  }
  const box = (hx, hy, hz) => (p) => {
    const x = Math.abs(p.x) - hx,
      y = Math.abs(p.y) - hy,
      z = Math.abs(p.z) - hz;
    return Math.hypot(Math.max(x, 0), Math.max(y, 0), Math.max(z, 0)) + Math.min(Math.max(x, y, z), 0);
  };
  const SHAPES = {
    bowl: clay,
    chasen: (p) => Math.min(Math.max(Math.hypot(p.x, p.z) - 0.012, Math.abs(p.y - 0.028) - 0.0275), Math.max(Math.hypot(p.x, p.z) - 0.013 - Math.max(0, p.y - 0.055) * 0.26, Math.abs(p.y - 0.08) - 0.025)),
    kuromoji: box(0.0025, 0.0015, 0.055),
    sensu: box(0.085, 0.006, 0.011),
    kaishi: box(0.075, 0.003, 0.05),
  };
  const armOf = (k) => GUEST_RIG.S.arms[k === 'L' ? 1 : -1];
  function distances(k, thing, skin) {
    let d;
    if (thing === 'floor') d = (b) => b.p.y;
    else if (thing === 'lap') d = (b) => b.p.y - body.lapTop(b.p.x, b.p.z);
    else if (thing === 'hand') {
      const other = skinOf(armOf(k === 'L' ? 'R' : 'L'), skinB);
      d = (b) => other.reduce((m, q) => Math.min(m, b.p.distanceTo(q.p) - q.r), Infinity);
    } else {
      const f = SHAPES[thing];
      readThing(O[thing], false);
      qA.copy(objQ).invert();
      const P = objP.clone(),
        I = qA.clone();
      d = (b) => {
        tA.copy(b.p).sub(P).applyQuaternion(I);
        tA.z = -tA.z; // the thing's own frame
        return f(tA);
      };
    }
    return skin.map((b) => [b.part, d(b) - b.r]);
  }
  function contact(k, thing) {
    const list = distances(k, thing, skinOf(armOf(k), skinA)),
      least = (re) => list.reduce((m, [part, d]) => (re.test(part) ? Math.min(m, d) : m), Infinity);
    return { least: least(/./), palm: least(/palm/), fingers: [0, 1, 2, 3].map((i) => least(new RegExp('^(finger|tip)' + i))), tips: [0, 1, 2, 3].map((i) => least(new RegExp('^tip' + i))), thumb: least(/thumb/), thumbEnd: least(/thumbTip/) };
  }
  function check() {
    const out = { lean: GUEST_RIG.S.pitch || 0 };
    for (const k of ['L', 'R']) {
      const a = armOf(k),
        I = inp[k].fk;
      // how far the hand's contact point is from where its pose wants it
      frame(a.fwd, a.up, handQ);
      const error = tA.copy(I.cLocal).applyQuaternion(handQ).add(a.wrist).distanceTo(I.cGoal);
      let lap = Infinity,
        body_ = Infinity;
      for (let i = 0; i <= 8; i++) {
        tB.lerpVectors(a.elbow, a.wrist, i / 8);
        lap = Math.min(lap, tB.y - 0.03 - body.lapTop(tB.x, tB.z)); // the arm itself is about 3 cm thick each way
        body_ = Math.min(body_, -GUEST_RIG.trunkPush(tB, 0.03, tC));
      }
      const p = chan[k].now;
      out[k] = {
        error,
        turned: 2 * Math.acos(Math.min(1, Math.abs(handQ.dot(p.q)))), // the wrist could not bend as far as the pose wants (radians)
        lap: contact(k, 'lap').least,
        floor: contact(k, 'floor').least,
        bowl: contact(k, 'bowl').least,
        armLap: lap,
        armTrunk: body_,
        upper: a.shoulder.distanceTo(a.elbow),
        fore: a.elbow.distanceTo(a.wrist),
        wrist: a.wrist.toArray(),
        stretch: a.shoulder.distanceTo(a.wrist) / GUEST_RIG.REACH,
      };
    }
    out.hands = contact('R', 'hand').least;
    return out;
  }
  function reach(p) {
    const g = V(p[0], p[1] + 0.03, GUEST_Z - p[2]),
      s = V();
    for (let lean = 0; lean <= 1.001; lean += 0.05) {
      GUEST_RIG.torsoQuat(lean, 0, 0, qA);
      GUEST_RIG.shoulderAt(p[0] >= 0 ? 1 : -1, qA, s);
      const miss = s.distanceTo(g) - GUEST_RIG.REACH * 0.97 - 0.12; // with the hand's own length to the pinch
      if (miss <= 0) return { lean: +lean.toFixed(2), miss: 0 };
      if (lean > 0.99) return { lean: 1, miss };
    }
  }
  // GUEST_EYE moved along with the trunk (without the breath), up to a lean of `cap` radians
  const eyeP = V();
  function eyes(cap = 0.35) {
    const S = GUEST_RIG.S;
    if (!on) return GUEST_EYE;
    GUEST_RIG.torsoQuat(Math.min(cap, trunk.now[0] + S.lean.x), 0, 0, qA); // the head stays over the lap when a shoulder reaches out
    eyeP.set(GUEST_EYE[0], GUEST_EYE[1], GUEST_Z - GUEST_EYE[2]).sub(S.hip).applyQuaternion(qA).add(S.hip);
    return [eyeP.x, eyeP.y, GUEST_Z - eyeP.z];
  }
  return {
    enter,
    leave,
    update,
    play,
    finish,
    set,
    rest: (seconds = 0.8, done) => play([{ t: seconds, L: 'lap', R: 'lap', lean: [0, 0, 0], look: 'host' }], done),
    carry,
    release,
    contact,
    check,
    reach,
    eyes,
    fadeFor: (camera) => on && body.fadeFor(camera),
    get on() {
      return on;
    },
    get moving() {
      return !!move;
    },
    get body() {
      return body;
    },
    rig: GUEST_RIG,
    grips: GRIPS,
    skin: (k) => skinOf(armOf(k), newSkin()),
    pose: (k) => chan[k].now,
  };
})();
