// ---------- the guest's body (step 9, "Your turn") ----------
// The learner is the guest here, so the guest has a body: a second skeleton (makeRig, 20-rig) with the teachers' own builders for
// kimono, sleeves and jointed hands (22-body-parts). An unnamed person in a plain grey-blue kimono, the same for both teachers.
// The hands and what moves them are in 25-guest-hands; that file's header lists what the guest part (70, 71, 60) can call.
//
// Guest space: origin on the tatami at the guest's seat, facing the host: +x is the guest's LEFT, +y up, +z towards the host,
// in metres. It is the space of GUEST_RIG. Between it and the stage (O.bowl.position, the choreography) only z changes:
//     stage = [x, y, GUEST_Z - z]        guest = [x, y, GUEST_Z - z]
// (the stage is mirrored in x, so the guest's left is the stage's +x). The knees end at about guest z 0.46, stage z 1.09.
//
// The body is made the first time the guest part opens and is in the scene only while that part is open (GUEST.enter / leave),
// so it costs nothing in steps 1 to 8 and no pose picture, still, flipbook or replay of the host can show it.
//
// First person: the camera of the guest part stands at the guest's eyes (GUEST_EYE). While a camera is that near, the head and
// the trunk fade out for it (fadeFor), and whatever sleeve comes closer to the lens than a hand's breadth dissolves; the lap,
// the sleeves and the hands stay, as one sees oneself. From anywhere else the guest is a whole person.
const GUEST_Z = 1.55; // stage z of the guest's seat: the knees end just behind the place where the fan waits
const GUEST_EYE = [0, 0.9, GUEST_Z - 0.17]; // stage: the guest's eyes, sitting upright (a little in front of the face)
const GUEST_RIG = makeRig();
const s2g = (p, out) => out.set(p.x, p.y, GUEST_Z - p.z); // a stage point in guest space, and back
const g2s = s2g;

function makeGuestBody() {
  const root = new THREE.Group();
  root.position.z = GUEST_Z;
  root.rotation.y = Math.PI; // facing the host
  const body = makeBodyParts(root, GUEST_RIG),
    { V, ball } = body;
  const srgb = (hex) => new THREE.Color(hex).convertSRGBToLinear();
  const std = (hex, rough, extra) => new THREE.MeshStandardMaterial(Object.assign({ color: srgb(hex), roughness: rough }, extra || {}));
  const two = { side: THREE.DoubleSide };
  // The sleeves: cloth that comes too near the lens dissolves in a fine grain instead of filling the picture; and the light on
  // them is softer than on a hard shape, or the two halves of a bent arm, seen from above, look like patches of two cloths
  const sleeveCloth = (m) => {
    m.onBeforeCompile = (sh) => {
      sh.fragmentShader = sh.fragmentShader
        .replace(
          '#include <clipping_planes_fragment>',
          '#include <clipping_planes_fragment>\n\tif ( smoothstep( 0.13, 0.27, length( vViewPosition ) ) < fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) ) ) discard;',
        )
        .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n\tnormal = normalize( normal + 0.8 * ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz );');
    };
    m.customProgramCacheKey = () => 'guest-sleeve';
    return m;
  };
  const KIMONO = '#66758c',
    SKIN = '#e2bd9f';
  const MAT = {
    kimono: std(KIMONO, 0.95, two), // the trunk (fades with the head)
    collar: std('#56647a', 0.95, two),
    haneri: std('#f1eee6', 1, two),
    obi: std('#3e424c', 0.85, two),
    neck: std(SKIN, 0.75, two),
    skin: std(SKIN, 0.75, two),
    sleeve: sleeveCloth(std(KIMONO, 0.95, two)),
    cuff: sleeveCloth(std('#f1eee6', 1, two)),
    lap: std(KIMONO, 0.95, two),
    tabi: std('#f1eee6', 1),
    nail: std('#f0cfbf', 0.4),
    face: std('#ffffff', 0.8),
    ear: std('#d8ae90', 0.8),
    hair: std('#ffffff', 0.6, two),
  };
  MAT.throat = MAT.neck;

  // ---- the kimono body, worn left over right, with a plain narrow obi ----
  const trunkG = new THREE.Group();
  root.add(trunkG);
  body.trunk(trunkG, MAT, (band) => band(0.1, 0.225, 0.007, MAT.obi, 3));

  // ---- arms, sleeves and hands ----
  const arms = body.arms({ outer: MAT.sleeve, cuff: MAT.cuff, hand: MAT.skin, plain: MAT.skin, nail: MAT.nail, drop: 0.78, round: true, floorAt });
  // a sleeve gathers up over the things that lie in front of the guest instead of passing through them (as the teachers' do)
  const boxes = ['bowl', 'chasen', 'kaishi', 'kuromoji', 'sensu', 'kashiki'].map((name) => ({ name, b: new THREE.Box3() }));
  function readBoxes() {
    for (const { name, b } of boxes) {
      if (!O[name] || !O[name].visible) {
        b.makeEmpty();
        continue;
      }
      b.setFromObject(O[name]); // world: x is minus the stage's, z the stage's
      const x0 = -b.max.x,
        z0 = GUEST_Z - b.max.z;
      b.max.x = -b.min.x;
      b.max.z = GUEST_Z - b.min.z;
      b.min.x = x0;
      b.min.z = z0;
    }
  }
  function floorAt(x, z, armY, reach) {
    let f = 0;
    for (const { b } of boxes) {
      if (b.isEmpty() || b.min.y > armY) continue;
      const dx = Math.max(b.min.x - x, 0, x - b.max.x),
        dz = Math.max(b.min.z - z, 0, z - b.max.z);
      if (dx * dx + dz * dz < reach * reach) f = Math.max(f, b.max.y + 0.01);
    }
    return f;
  }
  // ---- the lap and the feet; knees a little apart ----
  const legs = body.legs({ cloth: MAT.lap, seat: MAT.lap, foot: { 1: MAT.tabi, '-1': MAT.tabi }, kneeGap: 0.015 });

  // ---- the head: a plain, calm face with closed eyes, and short dark hair ----
  const headG = new THREE.Group();
  headG.scale.setScalar(1.06); // like the teachers' heads
  root.add(headG);
  {
    const H = 0.205,
      TOP = BODY.headCentre + H / 2,
      Z0 = 0.012;
    // half width of the head at t, 0 = crown ... 1 = under the chin
    const WIDE = [[0.05, 0.036], [0.1, 0.0495], [0.18, 0.062], [0.28, 0.0705], [0.4, 0.0745], [0.52, 0.074], [0.62, 0.0712], [0.72, 0.0655], [0.82, 0.0555], [0.9, 0.043], [0.96, 0.03], [1, 0.012]];
    // a smooth curve through the points of a table (no overshoot)
    const curve = (T, t) => {
      let i = 0;
      while (i < T.length - 2 && T[i + 1][0] < t) i++;
      const slope = (k) => (k <= 0 || k >= T.length - 1 ? 0 : (T[k + 1][1] - T[k - 1][1]) / (T[k + 1][0] - T[k - 1][0])),
        [t0, a] = T[i],
        [t1, b] = T[i + 1],
        h = t1 - t0,
        u = Math.max(0, Math.min(1, (t - t0) / h)),
        v = u * u * (3 - 2 * u);
      return a + (b - a) * v + h * u * (1 - u) * (slope(i) * (1 - u) - slope(i + 1) * u);
    };
    const wide = (t) => (t < 0.05 ? WIDE[0][1] * Math.sqrt(Math.max(0, t) / 0.05) : curve(WIDE, t)); // round over the crown
    const bump = (d, w) => Math.exp(-(d * d) / (w * w));
    // a point of the head: a = angle from the front (+ = the guest's left), t = down from the crown, off = outside the skin
    const surf = (a, t, off, out) => {
      const w = wide(t) + off * Math.sqrt(Math.min(1, t / 0.1)),
        sn = Math.sin(a),
        cs = Math.cos(a);
      const x = w * sn * (1 - 0.05 * bump(t - 0.3, 0.16) * bump(Math.abs(a) - 1.1, 0.5)); // the temples
      let z;
      if (cs >= 0) {
        z = w * cs * 1.14;
        if (off < 0.004) {
          // brow, nose, lips and chin, for the view from the side
          z += 0.0135 * bump(x, 0.0085 + 0.01 * Math.max(0, t - 0.42)) * bump(t - 0.6, 0.075) * (t < 0.6 ? 1 : 0.75);
          z += 0.006 * bump(x, 0.007) * bump(t - 0.5, 0.07);
          z += 0.004 * bump(x, 0.017) * bump(t - 0.765, 0.035);
          z += 0.006 * bump(x, 0.02) * bump(t - 0.93, 0.05);
          z -= 0.0035 * bump(Math.abs(x) - 0.031, 0.014) * bump(t - 0.485, 0.05); // the eye sockets
        }
      } else z = w * cs * (1.36 - 0.42 * Math.max(0, Math.min(1, (t - 0.45) / 0.5))); // the skull reaches back, the nape comes in
      return out.set(x, TOP - H * t + off * Math.sqrt(Math.max(0, 1 - t / 0.1)), Z0 + z);
    };
    // a patch of the head between two edges of t (functions of a)
    const patch = (na, nt, from, to, off, uvOf) => {
      const pos = [],
        uv = [],
        idx = [],
        p = V();
      for (let i = 0; i <= nt; i++)
        for (let j = 0; j <= na; j++) {
          const a = -Math.PI + (2 * Math.PI * j) / na,
            k = Math.pow(i / nt, 1.5), // rows close together at the crown, where the head curves most
            t = from(a) + (to(a) - from(a)) * k;
          surf(a, t, off(a, k), p);
          pos.push(p.x, p.y, p.z);
          uv.push(...uvOf(a, k, p));
          if (i < nt && j < na) {
            const q = i * (na + 1) + j;
            idx.push(q, q + na + 1, q + 1, q + 1, q + na + 1, q + na + 2);
          }
        }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setIndex(idx);
      g.computeVertexNormals();
      // the seam at the back repeats its vertices: share their normals
      const n = g.attributes.normal;
      for (let i = 0; i <= nt; i++) {
        const q = i * (na + 1),
          r = q + na,
          s = V(n.getX(q) + n.getX(r), n.getY(q) + n.getY(r), n.getZ(q) + n.getZ(r)).normalize();
        n.setXYZ(q, s.x, s.y, s.z);
        n.setXYZ(r, s.x, s.y, s.z);
      }
      return g;
    };
    const texture = (w, h, draw) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      draw(c.getContext('2d'), w, h);
      const t = new THREE.CanvasTexture(c);
      t.encoding = THREE.sRGBEncoding;
      t.anisotropy = 4;
      return t;
    };
    // the face is drawn straight on: u across 18 cm, v from the chin to the crown; the sides and the back take plain skin
    const FACE_W = 0.18;
    MAT.face.map = texture(512, 584, (g, w, h) => {
      const X = (m) => w / 2 + (m / FACE_W) * w,
        Y = (t) => t * h;
      g.fillStyle = SKIN;
      g.fillRect(0, 0, w, h);
      const soft = (x, t, r, sq, color) => {
        g.save();
        g.translate(X(x), Y(t));
        g.scale(1, sq);
        const R = (r / FACE_W) * w,
          d = g.createRadialGradient(0, 0, 0, 0, 0, R);
        d.addColorStop(0, color);
        d.addColorStop(1, color.replace(/[\d.]+\)$/, '0)'));
        g.fillStyle = d;
        g.fillRect(-R, -R, 2 * R, 2 * R);
        g.restore();
      };
      for (const s of [1, -1]) {
        soft(s * 0.034, 0.485, 0.022, 0.7, 'rgba(176,122,96,0.30)'); // the lids lie in a little shade
        soft(s * 0.04, 0.655, 0.026, 0.8, 'rgba(214,140,118,0.28)'); // cheeks
        soft(s * 0.0105, 0.655, 0.008, 0.7, 'rgba(150,95,72,0.35)'); // beside the nose
        // the closed eye: one long calm curve, heavier in the middle, with a faint crease above it
        g.lineCap = 'round';
        g.strokeStyle = '#4a3730';
        g.lineWidth = 4.6;
        g.beginPath();
        g.moveTo(X(s * 0.0185), Y(0.503));
        g.quadraticCurveTo(X(s * 0.034), Y(0.531), X(s * 0.0495), Y(0.497));
        g.stroke();
        g.strokeStyle = 'rgba(120,80,64,0.45)';
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(X(s * 0.02), Y(0.476));
        g.quadraticCurveTo(X(s * 0.034), Y(0.458), X(s * 0.05), Y(0.478));
        g.stroke();
        // the brow
        g.strokeStyle = 'rgba(58,44,38,0.8)';
        g.lineWidth = 6.5;
        g.beginPath();
        g.moveTo(X(s * 0.0185), Y(0.408));
        g.quadraticCurveTo(X(s * 0.035), Y(0.383), X(s * 0.053), Y(0.409));
        g.stroke();
      }
      soft(0, 0.7, 0.012, 0.35, 'rgba(150,95,72,0.4)'); // under the nose
      // the mouth: closed, the corners a very little up
      g.fillStyle = 'rgba(190,112,100,0.62)';
      g.beginPath();
      g.moveTo(X(-0.0205), Y(0.768));
      g.quadraticCurveTo(X(-0.006), Y(0.748), X(0), Y(0.754));
      g.quadraticCurveTo(X(0.006), Y(0.748), X(0.0205), Y(0.768));
      g.quadraticCurveTo(X(0), Y(0.808), X(-0.0205), Y(0.768));
      g.fill();
      g.strokeStyle = 'rgba(120,62,54,0.85)';
      g.lineWidth = 2.6;
      g.beginPath();
      g.moveTo(X(-0.0215), Y(0.7665));
      g.quadraticCurveTo(X(0), Y(0.779), X(0.0215), Y(0.7665));
      g.stroke();
      soft(0, 0.835, 0.012, 0.35, 'rgba(150,95,72,0.28)'); // under the lip
    });
    const zero = () => 0,
      one = () => 1;
    const head = mesh(
      patch(56, 44, zero, one, zero, (a, k, p) => [Math.cos(a) > -0.05 ? 0.5 + p.x / FACE_W : Math.sin(a) >= 0 ? 0.99 : 0.01, 1 - k]),
      MAT.face,
    );
    headG.add(head);
    for (const s of [1, -1]) {
      const e = ball(0.019, MAT.ear, headG, 0.4, 1.25, 0.75);
      surf(s * 1.68, 0.53, 0.002, e.position);
      e.rotation.set(-0.12, s * 0.35, 0);
    }
    // hair: a shell a little outside the head, from the crown down to a hairline: a soft side parting over the forehead, in
    // front of the ears a short sideburn, round behind them, and low at the nape
    const EDGE = [[0, 0.215], [0.35, 0.2], [0.7, 0.235], [0.95, 0.31], [1.15, 0.46], [1.32, 0.545], [1.42, 0.5], [1.52, 0.44], [1.8, 0.44], [1.95, 0.56], [2.15, 0.72], [2.5, 0.83], [2.85, 0.865], [3.15, 0.87]];
    const edge = (a) => curve(EDGE, Math.abs(a)) - 0.026 * Math.sin(Math.max(-1, Math.min(1, a / 0.75)) * 1.6) * bump(a, 0.75);
    const smooth = (u) => u * u * (3 - 2 * u);
    MAT.hair.map = texture(512, 128, (g, w, h) => {
      g.fillStyle = '#2b2624';
      g.fillRect(0, 0, w, h);
      for (let i = 0; i < 260; i++) {
        g.strokeStyle = ['#4a403b', '#171413', '#3a322e'][i % 3];
        g.globalAlpha = 0.16 + ((i * 37) % 10) / 30;
        g.lineWidth = 0.7 + ((i * 13) % 5) / 4;
        const x = (i * 97) % w;
        g.beginPath();
        g.moveTo(x, 0);
        g.lineTo(x + ((i * 7) % 9) - 4, h);
        g.stroke();
      }
    });
    MAT.hair.map.wrapS = THREE.RepeatWrapping;
    // fuller at the crown and the back, close at the edges, which turn in to the skin
    const full = (a, k) => 0.0012 + smooth(Math.min(1, (1 - k) / (0.16 + 0.4 * bump(a, 1.1)))) * (0.0085 + 0.0035 * smooth(Math.min(1, Math.abs(a) / 2.2)) + 0.0012 * Math.sin(a * 9 + k * 3) * (1 - k * 0.4));
    headG.add(mesh(patch(72, 26, zero, edge, full, (a, k) => [a / Math.PI, 1 - k]), MAT.hair));
  }

  // ---- fading for a camera at the guest's eyes ----
  const fades = [MAT.kimono, MAT.collar, MAT.haneri, MAT.obi, MAT.neck, MAT.face, MAT.ear, MAT.hair];
  let shown = 1;
  function fade(k) {
    if (k === shown) return;
    shown = k;
    for (const m of fades) {
      m.transparent = k < 1;
      m.opacity = k;
      m.colorWrite = m.depthWrite = k > 0; // still in the scene for the sun: the shadow on the lap stays
    }
  }
  const eye = V(),
    at = V(),
    line = new THREE.Line3(),
    UPRIGHT = V(0, BODY.headPivot[1] + GUEST_RIG.S.hip.y + 0.07, BODY.headPivot[2] + GUEST_RIG.S.hip.z + 0.03); // the head of a guest who sits straight
  // how much of the head and the trunk the camera sees: nothing near the eyes, everything from arm's length (null: everything)
  function fadeFor(camera) {
    if (!camera) return fade(1);
    camera.getWorldPosition(at);
    root.worldToLocal(at);
    eye.set(0, 0.07, 0.03).applyQuaternion(headG.quaternion).add(headG.position);
    line.start.copy(eye);
    line.end.copy(UPRIGHT);
    line.closestPointToPoint(at, true, eye); // a guest who leans forwards does not fill the view of a camera that stayed behind
    const u = Math.max(0, Math.min(1, (at.distanceTo(eye) - 0.27) / 0.2));
    fade(u * u * (3 - 2 * u));
  }

  function update(S) {
    trunkG.position.copy(S.hip);
    trunkG.quaternion.copy(S.torsoQ);
    headG.position.set(...BODY.headPivot).applyQuaternion(S.torsoQ).add(S.hip);
    headG.quaternion.copy(S.torsoQ).multiply(S.headQ);
    readBoxes();
    arms.place(S.arms[1]);
    arms.place(S.arms[-1]);
    legs.place(S);
  }
  return { root, trunkG, headG, ARM: arms.ARM, update, fadeFor, lapTop: legs.topAt, shown: () => shown, MAT };
}
