// ---------- body parts drawn on a rig: shared by the teachers (23-avatar) and the guest (24-guest-body) ----------
// makeBodyParts(root, rig) gives the builders for one person. `rig` is that person's skeleton (20-rig), `root` the group at that
// person's seat: everything is placed in the rig's own space (origin at the seat, facing +z, left = +x).
//   Loft(rings, segments, material, uv)   a tube through elliptical rings, rebuilt whenever the rings move
//   cyl, ball, seg, segH                  unit cylinders and balls, and how to lay one from a point to another
//   onTrunk(phi, y, off, out)             a point on the kimono body (trunk frame: origin at the hips, y along the spine)
//   trunk(group, MAT, obi)                the kimono body with its collar; obi(band) adds what is worn round the waist
//   arms({...})                           upper arms, hanging sleeves and jointed hands: { ARM, place(arm) }
//   legs({...})                           the lower kimono over thighs and shins, seat and feet: { place(S), topAt(x, z) }
function makeBodyParts(root, rig) {
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  const UPV = V(0, 1, 0),
    ZV = V(0, 0, 1);
  const tA = V(),
    tB = V(),
    tC = V(),
    tD = V(),
    tE = V(),
    tF = V(),
    tX = V(),
    m4 = new THREE.Matrix4();

  // ---- a loft: a tube through elliptical rings, rebuilt whenever the rings move (lap, sleeves, trunk) ----
  function Loft(nRings, segs, mat, withUV) {
    const nv = nRings * segs + 2,
      pos = new Float32Array(nv * 3),
      idx = [];
    for (let i = 0; i < nRings - 1; i++)
      for (let j = 0; j < segs; j++) {
        const a = i * segs + j,
          b = i * segs + ((j + 1) % segs),
          c = a + segs,
          d = b + segs;
        idx.push(a, b, c, b, d, c);
      }
    const c0 = nRings * segs,
      c1 = c0 + 1;
    for (let j = 0; j < segs; j++) {
      idx.push(c0, (j + 1) % segs, j);
      idx.push(c1, (nRings - 1) * segs + j, (nRings - 1) * segs + ((j + 1) % segs));
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    if (withUV) {
      // u round the ring (0 = the first half-axis), v along the rings
      const uv = new Float32Array(nv * 2);
      for (let i = 0; i < nRings; i++) for (let j = 0; j < segs; j++) uv.set([j / segs, i / (nRings - 1)], (i * segs + j) * 2);
      uv.set([0.5, 0, 0.5, 1], nRings * segs * 2);
      geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    }
    geo.setIndex(idx);
    const m = mesh(geo, mat);
    m.frustumCulled = false;
    const cs = [],
      sn = [];
    for (let j = 0; j < segs; j++) {
      cs.push(Math.cos((j / segs) * Math.PI * 2));
      sn.push(Math.sin((j / segs) * Math.PI * 2));
    }
    return {
      mesh: m,
      // ring i: centre C, half-axes U and V (vectors)
      ring(i, cx, cy, cz, ux, uy, uz, vx, vy, vz) {
        let o = i * segs * 3;
        for (let j = 0; j < segs; j++) {
          pos[o++] = cx + cs[j] * ux + sn[j] * vx;
          pos[o++] = cy + cs[j] * uy + sn[j] * vy;
          pos[o++] = cz + cs[j] * uz + sn[j] * vz;
        }
        if (i === 0) pos.set([cx, cy, cz], c0 * 3);
        if (i === nRings - 1) pos.set([cx, cy, cz], c1 * 3);
      },
      caps(ax, ay, az, bx, by, bz) {
        pos.set([ax, ay, az], c0 * 3);
        pos.set([bx, by, bz], c1 * 3);
      },
      done() {
        geo.attributes.position.needsUpdate = true;
        geo.computeVertexNormals();
      },
    };
  }

  const cyl = (rTop, rBot, mat, parent) => {
    const c = mesh(new THREE.CylinderGeometry(rTop, rBot, 1, 16), mat);
    (parent || root).add(c);
    return c;
  };
  const ball = (r, mat, parent, sx, sy, sz) => {
    const c = mesh(new THREE.SphereGeometry(r, 18, 14), mat);
    if (sx) c.scale.set(sx, sy, sz);
    (parent || root).add(c);
    return c;
  };
  function seg(m, A, B) {
    // stretch a unit cylinder from A to B
    tA.subVectors(B, A);
    const len = Math.max(1e-4, tA.length());
    m.position.copy(A).addScaledVector(tA, 0.5);
    m.scale.set(1, len, 1);
    m.quaternion.setFromUnitVectors(UPV, tA.multiplyScalar(1 / len));
  }
  const hA = V(),
    hB = V(),
    hC = V();
  function segH(m, A, B, bk, sz) {
    // like seg, but turned about its axis so its local +z faces bk (the back of the hand); sz squashes it along z
    hA.subVectors(B, A);
    const len = Math.max(1e-4, hA.length());
    m.position.copy(A).addScaledVector(hA, 0.5);
    hA.multiplyScalar(1 / len);
    hB.copy(bk).addScaledVector(hA, -bk.dot(hA));
    if (hB.lengthSq() < 1e-8) hB.set(hA.y, -hA.x, 0).lengthSq() < 1e-8 && hB.set(0, hA.z, -hA.y);
    hB.normalize();
    hC.crossVectors(hA, hB);
    m4.makeBasis(hC, hA, hB);
    m.quaternion.setFromRotationMatrix(m4);
    m.scale.set(1, len, sz || 1);
  }

  // [height, half-width, half-depth, forward offset]
  const TRUNK_RINGS = [
    [-0.075, 0.15, 0.118, -0.004],
    [-0.02, 0.166, 0.13, 0],
    [0.06, 0.164, 0.128, 0],
    [0.11, 0.16, 0.123, 0.002],
    [0.26, 0.157, 0.119, 0.004],
    [0.34, 0.16, 0.114, 0.004],
    [0.395, 0.17, 0.104, 0],
    [0.43, 0.172, 0.092, -0.004], // shoulder line: the kimono falls from here over the arms
    [0.452, 0.128, 0.075, -0.01],
    [0.47, 0.084, 0.058, -0.018],
    [0.49, 0.066, 0.046, -0.03], // the slope up to the back of the neck
    [0.506, 0.05, 0.036, -0.036],
  ];
  function trunkAt(y) {
    // interpolated ring at height y
    const R = TRUNK_RINGS;
    let i = 0;
    while (i < R.length - 2 && R[i + 1][0] < y) i++;
    const a = R[i],
      b = R[i + 1],
      u = Math.max(0, Math.min(1, (y - a[0]) / (b[0] - a[0])));
    return [a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u, a[3] + (b[3] - a[3]) * u];
  }
  function onTrunk(phi, y, off, out) {
    // a point on the trunk surface at angle phi (0 = front, + toward her left) and height y, pushed out by `off`
    const r = trunkAt(y),
      nx = Math.sin(phi) / r[0],
      nz = Math.cos(phi) / r[1],
      n = Math.hypot(nx, nz);
    return out.set(r[0] * Math.sin(phi) + (nx / n) * off, y, r[2] + r[1] * Math.cos(phi) + (nz / n) * off);
  }

  // ---- trunk: kimono body, obi, collar (all fixed in the trunk frame) ----
  function trunk(trunkG, MAT, obi) {
    const L = Loft(TRUNK_RINGS.length, 40, MAT.kimono);
    TRUNK_RINGS.forEach((r, i) => L.ring(i, 0, r[0], r[3], r[1], 0, 0, 0, 0, r[2]));
    L.caps(0, -0.08, 0, 0, 0.51, -0.036);
    L.done();
    trunkG.add(L.mesh);
    const band = (y0, y1, grow, mat, n) => {
      const B = Loft(n || 3, 40, mat);
      for (let i = 0; i < (n || 3); i++) {
        const y = y0 + ((y1 - y0) * i) / ((n || 3) - 1),
          r = trunkAt(y);
        B.ring(i, 0, y, r[2], r[0] + grow, 0, 0, 0, 0, r[1] + grow);
      }
      B.caps(0, y0, 0, 0, y1, 0);
      B.done();
      trunkG.add(B.mesh);
    };
    obi(band);
    // Collar. Worn LEFT OVER RIGHT: the panel from her left shoulder lies on top and runs down to her right side
    // (seen from the front, the upper edge runs from the viewer's upper right to the lower left). The reverse is for the dead.
    // Each panel is a band on the chest: its inner edge follows `line` ([height, angle]: 0 = front centre, + = her left).
    const tang = (phi, y, out) => {
      const r = trunkAt(y);
      return out.set(r[0] * Math.cos(phi), 0, -r[1] * Math.sin(phi)).normalize(); // along the surface, toward her left
    };
    const band2 = (line, w0, w1, dir, off, mat) => {
      // quads between the inner edge (at w0 from the line) and the outer edge (at w1), measured toward `dir` (+1 her left)
      const pos = [],
        idx = [];
      line.forEach((q, i) => {
        onTrunk(q[1], q[0], off, tA);
        tang(q[1], q[0], tB);
        pos.push(tA.x + tB.x * w0 * dir, tA.y, tA.z + tB.z * w0 * dir, tA.x + tB.x * w1 * dir, tA.y, tA.z + tB.z * w1 * dir);
        if (i < line.length - 1) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
      });
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      trunkG.add(mesh(g, mat, { shadow: false }));
    };
    const fine = (pts, n) => {
      // resample a [height, angle] polyline so the bands hug the curved chest
      const out = [];
      for (let i = 0; i < pts.length - 1; i++) for (let j = 0; j < n; j++) out.push([pts[i][0] + ((pts[i + 1][0] - pts[i][0]) * j) / n, pts[i][1] + ((pts[i + 1][1] - pts[i][1]) * j) / n]);
      out.push(pts[pts.length - 1]);
      return out;
    };
    const lineTop = fine([[0.478, 1.5], [0.468, 1.05], [0.456, 0.72], [0.436, 0.42], [0.408, 0.13], [0.36, -0.12], [0.268, -0.4]], 4); // her left panel
    const lineUnder = fine([[0.478, -1.5], [0.468, -1.05], [0.456, -0.72], [0.436, -0.42], [0.416, -0.2], [0.396, -0.03]], 4); // her right panel, underneath
    band2(lineUnder, -0.012, 0, -1, 0.0015, MAT.haneri);
    band2(lineUnder, 0, 0.034, -1, 0.0025, MAT.collar);
    band2(lineTop, -0.012, 0, 1, 0.004, MAT.haneri);
    band2(lineTop, 0, 0.034, 1, 0.005, MAT.collar);
    // the throat: skin between the two collar edges
    {
      const pos = [],
        idx = [],
        ys = [0.476, 0.47, 0.464, 0.457, 0.449, 0.44, 0.43, 0.42, 0.41, 0.402],
        NC = 14;
      const at = (line, y) => {
        for (let i = 0; i < line.length - 1; i++) if (y <= line[i][0] && y >= line[i + 1][0]) return line[i][1] + ((line[i + 1][1] - line[i][1]) * (line[i][0] - y)) / (line[i][0] - line[i + 1][0]);
        return line[line.length - 1][1];
      };
      ys.forEach((y, i) => {
        const a = Math.min(1.0, at(lineTop, y)) ,
          b = Math.max(-1.0, at(lineUnder, y));
        for (let j = 0; j <= NC; j++) {
          onTrunk(b + ((a - b) * j) / NC, y, 0.0012, tA);
          pos.push(tA.x, tA.y, tA.z);
        }
        const n1 = NC + 1;
        if (i < ys.length - 1) for (let j = 0; j < NC; j++) idx.push(i * n1 + j, i * n1 + j + 1, i * n1 + j + n1, i * n1 + j + 1, i * n1 + j + n1 + 1, i * n1 + j + n1);
      });
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      trunkG.add(mesh(g, MAT.throat, { shadow: false }));
    }
    // behind the neck the collar stands a little away from the nape, with the white han-eri inside it
    const back = (r, tube, y, z, mat) => {
      const t = mesh(new THREE.TorusGeometry(r, tube, 8, 28, Math.PI * 1.25), mat);
      t.rotation.set(-Math.PI / 2 + 0.2, 0, Math.PI * 0.875 + Math.PI); // open toward the front, higher at the back
      t.scale.set(1, 1.05, 1.6);
      t.position.set(0, y, z);
      trunkG.add(t);
    };
    back(0.066, 0.011, 0.497, -0.03, MAT.collar);
    back(0.056, 0.008, 0.505, -0.026, MAT.haneri);
    const neck = mesh(new THREE.CylinderGeometry(0.044, 0.054, 0.15, 20), MAT.neck);
    neck.position.set(0, 0.53, -0.014);
    neck.scale.z = 0.94;
    trunkG.add(neck);
  }

  // ---- arms, sleeves and hands (placed every frame from the rig) ----
  const FINGERS = BODY.fingers; // [across the palm, knuckle set-back, first bone, second bone, radius] (20-rig)
  // Hands that show which way they face, for close-ups. Every finger, thumb and wrist piece is turned about its axis so its
  // local +z faces out of the back of the hand (segH), and vertex colours tint the other side: a pinker palm on skin, lighter
  // pads under talon scales. The back carries the knuckles and small lighter nails (on the talons, the claws grow from the top
  // of each tip). The digits keep the rig's sizes (20-rig), so the cloth contacts are unchanged.
  //   outer, cuff          materials of the sleeve and of the inner sleeve at the wrist
  //   hand, plain          the hands' materials (plain: the palm and the finger tips); nail or claw
  //   talon                claws instead of nails, a slimmer palm
  //   wing                 a material: huge winged sleeves in it, with a broad cuff
  //   rings                keep the sleeve's rings for a cape that has to clear them
  //   floorAt(x, z, armY, reach)   how high a sleeve has to stay there to ride over a utensil (0 = nothing there)
  //   drop                 how far the sleeves hang, 1 = the teachers' (33 cm)
  function arms({ outer, cuff, hand, plain, nail, claw, talon = false, wing = null, rings = false, floorAt, drop: hang = 1, round = false }) {
    const TALON = talon,
      SLEEVE_MAT = wing,
      PALM_TINT = TALON ? [2.3, 2.1, 1.95] : [1.03, 0.82, 0.8];
    const smooth01 = (e0, e1, x) => {
      const u = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
      return u * u * (3 - 2 * u);
    };
    function tint(geo, palmSide) {
      // palmSide(i, x, y, z): 0 on the back of the hand ... 1 on the palm side
      const p = geo.attributes.position,
        c = new Float32Array(p.count * 3);
      for (let i = 0; i < p.count; i++) {
        const w = palmSide(i, p.getX(i), p.getY(i), p.getZ(i));
        for (let k = 0; k < 3; k++) c[3 * i + k] = 1 + (PALM_TINT[k] - 1) * w;
      }
      geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
      return geo;
    }
    const byZ = (i, x, y, z) => {
      const r = Math.hypot(x, z);
      return r < 1e-9 ? 0.5 : smooth01(0.25, -0.55, z / r);
    };
    const handMat = (m) => {
      const h = m.clone();
      h.color = m.color; // shared, so the portrait's cheek colour (set when it loads) reaches the hands too
      h.vertexColors = true;
      if (TALON) {
        // a faint warm rim where the surface turns away from the eye, so the dark talons stand out against the dark robe
        h.onBeforeCompile = (sh) => {
          sh.fragmentShader = sh.fragmentShader.replace(
            '#include <emissivemap_fragment>',
            '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance += vec3(0.11, 0.085, 0.06) * pow(1.0 - abs(dot(normal, normalize(vViewPosition))), 2.5);',
          );
        };
        h.customProgramCacheKey = () => 'talon-rim';
      }
      return h;
    };
    const HM = { hand: handMat(hand) };
    HM.plain = plain && plain !== hand ? handMat(plain) : HM.hand;
    const hcyl = (rTop, rBot, mat) => {
      const g = new THREE.CylinderGeometry(rTop, rBot, 1, 16);
      g.rotateY(Math.PI); // the texture's seam on the palm side
      const c = mesh(tint(g, byZ), mat);
      root.add(c);
      return c;
    };
    const hball = (r, mat, shadow) => {
      const c = mesh(tint(new THREE.SphereGeometry(r, 16, 12), byZ), mat, { shadow });
      root.add(c);
      return c;
    };
    function palmGeo(side) {
      // a rounded slab, not an ellipsoid: rounded and narrow where it meets the wrist, broad, blunt and thinner at the knuckles,
      // a little fuller on the palm side under the thumb; the four knuckles stand out slightly on the back. Frame of the palm mesh:
      // x across (rig.handPoints' X), y out of the back of the hand, z toward the fingers, origin at its palm point.
      const g = new THREE.SphereGeometry(1, 28, 18),
        p = g.attributes.position,
        lat = -side,
        k = TALON ? 0.9 : 1,
        W = new Float32Array(p.count);
      const sp = (v, e) => Math.sign(v) * Math.pow(Math.abs(v), e);
      for (let i = 0; i < p.count; i++) {
        const ux = p.getX(i),
          uy = p.getY(i),
          X = sp(ux, 0.5),
          Y = sp(uy, 0.75),
          Z = sp(p.getZ(i), p.getZ(i) > 0 ? 0.3 : 0.8), // blunt at the knuckles, rounded into the wrist
          u = (Z + 1) / 2, // 0 at the heel, 1 at the knuckles
          x = X * (0.023 + 0.0145 * u) * k,
          z = -0.044 + 0.097 * u;
        let y;
        if (Y > 0) {
          y = Y * (0.0115 - 0.002 * u) * k;
          for (const f of FINGERS) {
            const dx = x - lat * f[0],
              dz = z - (0.045 - f[1]);
            y += 0.0017 * Y * Math.exp(-(dx * dx + dz * dz) / 3.2e-5);
          }
        } else {
          const dx = x - lat * 0.017,
            dz = z + 0.022;
          y = Y * ((0.0125 - 0.0067 * u) * k + 0.002 * Math.exp(-(dx * dx) / 1.4e-4 - (dz * dz) / 4e-4));
        }
        p.setXYZ(i, x, y, z);
        W[i] = smooth01(0.15, -0.45, uy);
      }
      g.computeVertexNormals();
      // the sphere's seam and poles repeat vertices: share their normals, so the slab is smooth all round
      const nr = g.attributes.normal,
        same = new Map();
      for (let i = 0; i < p.count; i++) {
        const key = Math.round(p.getX(i) * 1e6) + ',' + Math.round(p.getY(i) * 1e6) + ',' + Math.round(p.getZ(i) * 1e6);
        if (!same.has(key)) same.set(key, []);
        same.get(key).push(i);
      }
      for (const ids of same.values()) {
        if (ids.length < 2) continue;
        let x = 0,
          y = 0,
          z = 0;
        for (const i of ids) (x += nr.getX(i)), (y += nr.getY(i)), (z += nr.getZ(i));
        const l = Math.hypot(x, y, z) || 1;
        for (const i of ids) nr.setXYZ(i, x / l, y / l, z / l);
      }
      return tint(g, (i) => W[i]);
    }
    // a nail for a digit of radius 1: thin, curved across like the fingertip under it, as long as the tip is wide
    const NAIL_GEO = TALON ? null : new THREE.SphereGeometry(1, 12, 8);
    if (NAIL_GEO) {
      const p = NAIL_GEO.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i) * 0.62;
        p.setXYZ(i, x, p.getY(i) * 0.13 - 0.69 * x * x, p.getZ(i) * 0.85);
      }
      NAIL_GEO.computeVertexNormals();
    }
    const SLEEVE = SLEEVE_MAT ? [
      // the chimera's huge rounded sleeves: fuller and deeper, rounded at the cuff end; the last ring stays short of the hand
      [0.5, 0.11, 0.056],
      [0.75, 0.22, 0.062],
      [1.0, 0.31, 0.066],
      [1.25, 0.36, 0.068],
      [1.5, 0.375, 0.066],
      [1.72, 0.36, 0.06],
      [1.9, 0.3, 0.048],
      [2.0, 0.2, 0.03],
    ] : [
      // along the arm: [where (0 = shoulder, 1 = elbow, 2 = sleeve end near the wrist), how far the cloth hangs, half thickness]
      [0.5, 0.1, 0.05],
      [0.75, 0.2, 0.05],
      [1.0, 0.28, 0.048],
      [1.25, 0.32, 0.044],
      [1.5, 0.335, 0.041],
      [1.75, 0.335, 0.039],
      [1.93, 0.32, 0.036],
      [2.0, 0.26, 0.024],
    ];
    const ARM = {};
    for (const s of [1, -1]) {
      const A = (ARM[s] = {
        shoulder: round ? ball(0.051, outer) : ball(0.047, outer, root, 1, 0.72, 1),
        upper: cyl(0.045, 0.049, outer),
        elbow: ball(0.048, outer),
        fore: cyl(0.041, 0.047, outer),
        cuff: SLEEVE_MAT ? cyl(0.05, 0.05, cuff) : cyl(0.0345, 0.038, cuff),
        wrist: hcyl(0.0245, 0.027, HM.hand),
        sleeve: Loft(SLEEVE.length, SLEEVE_MAT ? 24 : 16, SLEEVE_MAT || outer, !!SLEEVE_MAT),
        palm: mesh(palmGeo(s), HM.plain), // talons: a slimmer palm
        fingers: [],
        thumb: [hcyl(0.0082, 0.0095, HM.hand), hcyl(0.007, 0.008, HM.hand), hball(0.0072, HM.plain), hball(0.0081, HM.hand, false)],
      });
      root.add(A.sleeve.mesh, A.palm);
      if (round) A.joints = [hball(1, HM.hand, false), hball(0.0096, HM.hand, false)]; // the wrist and the root of the thumb, seen from close by
      if (rings) A.rings = [];
      // per finger: first bone, second bone, tip, and the middle joint (fills the corner when the finger bends)
      for (const f of FINGERS) A.fingers.push([hcyl(f[4] * 0.92, f[4], HM.hand), hcyl(f[4] * 0.8, f[4] * 0.92, HM.hand), hball(f[4] * 0.82, HM.plain), hball(f[4] * 0.92, HM.hand, false)]);
      if (NAIL_GEO) {
        A.nails = [];
        for (let i = 0; i < 5; i++) A.nails.push(mesh(NAIL_GEO, nail, { shadow: false }));
        A.nails.forEach((c) => root.add(c));
      }
      if (TALON) {
        // small claws at the finger and thumb tips, dark at the root and pale at the point
        const cg = new THREE.ConeGeometry(0.0042, 0.016, 8);
        cg.translate(0, 0.008, 0);
        const cp = cg.attributes.position,
          cc = new Float32Array(cp.count * 3);
        for (let i = 0; i < cp.count; i++) cc.fill(0.45 + 0.7 * (cp.getY(i) / 0.016), 3 * i, 3 * i + 3);
        cg.setAttribute('color', new THREE.BufferAttribute(cc, 3));
        claw.vertexColors = true;
        A.claws = [];
        for (let i = 0; i < 5; i++) A.claws.push(mesh(cg, claw, { shadow: false }));
        A.claws.forEach((c) => root.add(c));
      }
    }
    const hDir = V(1, 0, 0);
    function place(a) {
      const side = a.side,
        A = ARM[side];
      A.shoulder.position.copy(a.shoulder);
      if (!round) A.shoulder.position.y -= 0.006;
      seg(A.upper, a.shoulder, a.elbow);
      A.elbow.position.copy(a.elbow);
      tB.lerpVectors(a.elbow, a.wrist, SLEEVE_MAT ? 0.74 : 0.82);
      seg(A.fore, a.elbow, tB);
      tC.lerpVectors(a.elbow, a.wrist, 0.89);
      seg(A.cuff, tB, tC);
      segH(A.wrist, tC, a.wrist, a.up, 0.74); // the wrist: oval, flatter across the back of the hand
      // sleeve: a bag of cloth hanging from the arm; it lies on the lap or the tatami where it lands
      for (let i = 0; i < SLEEVE.length; i++) {
        const k = SLEEVE[i][0];
        if (k <= 1) tD.lerpVectors(a.shoulder, a.elbow, k);
        else tD.lerpVectors(a.elbow, a.wrist, (k - 1) * 0.84);
        tE.subVectors(k <= 1 ? a.elbow : a.wrist, k <= 1 ? a.shoulder : a.elbow);
        tE.y = 0;
        if (tE.lengthSq() > 4e-4) hDir.copy(tE.normalize());
        let drop = SLEEVE[i][1] * hang,
          thick = SLEEVE[i][2];
        const topY = tD.y + 0.05;
        const ground = Math.max(rig.lapHeight(tD.x, tD.z), 0) + 0.006;
        // the big sleeves ride over the utensils, also over the bowl held in the other hand or just under the forearm
        const uFloor = floorAt(tD.x, tD.z, tD.y, SLEEVE[i][2] + 0.03);
        let botY = tD.y - drop,
          spread = 0;
        if (botY < ground) {
          spread = Math.min(0.028, (ground - botY) * 0.12); // the cloth that lands on the lap or the mat folds; it widens only a little
          botY = ground;
        }
        // over a utensil the cloth gathers up round the forearm (it may get much shorter) instead of passing through it
        const onUtensil = uFloor > botY;
        if (onUtensil) {
          botY = uFloor;
          spread = Math.min(spread, 0.006);
        }
        const minH = onUtensil ? 0.03 : 0.085;
        if (botY > topY - minH) botY = topY - minH;
        thick += spread;
        // thickness is across the arm, pushed away from the body where the cloth bunches
        const ox = -hDir.z,
          oz = hDir.x,
          out = (ox * side >= 0 ? 1 : -1) * spread * 0.6;
        A.sleeve.ring(i, tD.x + ox * out, (topY + botY) / 2, tD.z + oz * out, 0, (topY - botY) / 2, 0, ox * thick, 0, oz * thick);
        if (A.rings && k <= 1.25) {
          const R = A.rings[i] || (A.rings[i] = { top: V(), bot: V(), r: 0 });
          R.top.set(tD.x + ox * out, topY, tD.z + oz * out);
          R.bot.set(tD.x + ox * out, botY, tD.z + oz * out);
          R.r = thick + 0.014;
        }
        if (i === SLEEVE.length - 2 && A.hem) A.hem.set(tD.x + ox * out, botY, tD.z + oz * out, ox * thick, oz * thick);
      }
      A.sleeve.done();
      // hand: palm, four fingers held together, thumb on the inner side (rig.handPoints: the same kinematics the cloth uses)
      const f = a.fwd,
        n = a.up,
        HP = rig.handPoints(a, A.hp || (A.hp = rig.makeHandPoints()));
      m4.makeBasis(HP.X, n, f);
      A.palm.quaternion.setFromRotationMatrix(m4);
      A.palm.position.copy(HP.palm);
      for (let i = 0; i < 4; i++) {
        const F = FINGERS[i],
          G = A.fingers[i];
        segH(G[0], HP.base[i], HP.mid[i], n);
        segH(G[1], HP.mid[i], HP.tip[i], n);
        G[2].position.copy(HP.tip[i]);
        G[2].quaternion.copy(G[1].quaternion);
        G[3].position.copy(HP.mid[i]).addScaledVector(hB, 0.0005);
        G[3].quaternion.copy(G[1].quaternion);
        if (A.claws) clawAt(A.claws[i], HP.tip[i], F[4] * 0.55);
        if (A.nails) nailAt(A.nails[i], HP.tip[i], F[4]);
      }
      // the thumb's back faces away from the index pad and up, turned out to the side of the hand
      tX.subVectors(HP.thumbTip, HP.thumbPad).normalize().multiplyScalar(0.6).addScaledVector(n, 0.6).addScaledVector(HP.X, -side * 0.3);
      segH(A.thumb[0], HP.thumbBase, HP.thumbMid, tX);
      A.thumb[3].position.copy(HP.thumbMid);
      A.thumb[3].quaternion.copy(A.thumb[0].quaternion);
      segH(A.thumb[1], HP.thumbMid, HP.thumbTip, tX);
      A.thumb[2].position.copy(HP.thumbTip);
      A.thumb[2].quaternion.copy(A.thumb[1].quaternion);
      if (A.joints) {
        A.joints[0].position.copy(a.wrist);
        A.joints[0].quaternion.copy(A.wrist.quaternion);
        A.joints[0].scale.set(0.0248, 0.02, 0.0248 * 0.74);
        A.joints[1].position.copy(HP.thumbBase);
        A.joints[1].quaternion.copy(A.thumb[0].quaternion);
      }
      if (A.claws) clawAt(A.claws[4], HP.thumbTip, 0.004);
      if (A.nails) nailAt(A.nails[4], HP.thumbTip, 0.0079);
    }
    // segH (just called for the last bone) leaves its direction in hA and the back of the hand, across it, in hB
    function clawAt(c, C, back) {
      // a claw grows from the top of the tip and hooks a little toward the palm side
      c.position.copy(C).addScaledVector(hA, -back).addScaledVector(hB, 0.0012);
      tF.copy(hA).addScaledVector(hB, -0.3).normalize();
      c.quaternion.setFromUnitVectors(UPV, tF);
    }
    function nailAt(m, C, r) {
      // on the back of the tip, its free edge level with the end of the finger
      m.position.copy(C).addScaledVector(hA, -0.42 * r).addScaledVector(hB, 0.8 * r - 0.0004);
      tF.crossVectors(hB, hA);
      m4.makeBasis(tF, hB, hA);
      m.quaternion.setFromRotationMatrix(m4);
      m.scale.setScalar(r);
    }
    return { ARM, place };
  }

  // ---- legs and the lower kimono: one garment from the obi over the thighs and shins to the feet ----
  //   cloth, seat      materials; uv: the cloth has a pattern (u goes round the loft); foot: { 1: left foot's material, '-1': right }
  //   kneeGap          metres each knee stands further out
  function legs({ cloth, uv = false, seat: seatMat, foot, kneeGap = 0 }) {
    const lap = Loft(10, 32, cloth, uv),
      shins = Loft(6, 24, cloth, uv),
      seat = ball(1, seatMat, root, 0.17, 0.115, 0.15),
      feet = { 1: ball(1, foot[1], root), '-1': ball(1, foot[-1], root) };
    root.add(lap.mesh, shins.mesh);
    const LAP = [
      // [along hip -> knee, half width, half thickness]
      [-0.2, 0.13, 0.05],
      [-0.12, 0.158, 0.078],
      [0.0, 0.172, 0.092],
      [0.25, 0.177, 0.09],
      [0.5, 0.179, 0.086],
      [0.75, 0.178, 0.081],
      [1.0, 0.175, 0.075],
      [1.09, 0.17, 0.068],
      [1.15, 0.158, 0.055],
      [1.19, 0.135, 0.036],
    ];
    const SHIN = [
      [-0.03, 0.15, 0.04],
      [0.05, 0.168, 0.058],
      [0.4, 0.165, 0.056],
      [0.8, 0.156, 0.05],
      [0.97, 0.146, 0.044],
      [1.03, 0.12, 0.028],
    ];
    // a man sits with his knees about a fist apart: the lap widens toward the knees (the rig's lap is widened to match, 20-rig)
    const kneeW = (k) => kneeGap * Math.max(0, Math.min(1, (k - 0.3) / 0.7));
    rig.setLapWide(kneeGap);
    function place(S) {
      const L = S.legsOut[1],
        hy = S.hip.y,
        hz = S.hip.z,
        ky = L.knee.y,
        kz = L.knee.z,
        ay = L.ankle.y,
        az = L.ankle.z;
      let dy = ky - hy,
        dz = kz - hz,
        len = Math.hypot(dy, dz) || 1;
      for (let i = 0; i < LAP.length; i++) {
        const k = LAP[i][0],
          t = LAP[i][2];
        lap.ring(i, 0, hy + dy * k, hz + dz * k, LAP[i][1] + kneeW(k), 0, 0, 0, (dz / len) * t, (-dy / len) * t);
      }
      lap.caps(0, hy - dy * 0.22, hz - dz * 0.22, 0, hy + dy * 1.2, hz + dz * 1.2);
      lap.done();
      dy = ay - ky;
      dz = az - kz;
      len = Math.hypot(dy, dz) || 1;
      for (let i = 0; i < SHIN.length; i++) {
        const k = SHIN[i][0],
          t = SHIN[i][2];
        shins.ring(i, 0, ky + dy * k, kz + dz * k, SHIN[i][1] + kneeGap * Math.max(0, 1 - k), 0, 0, 0, (-dz / len) * t, (dy / len) * t);
      }
      shins.caps(0, ky - dy * 0.04, kz - dz * 0.04, 0, ay + dy * 0.05, az + dz * 0.05);
      shins.done();
      seat.position.set(0, hy - 0.025, hz - 0.03);
      for (const s of [1, -1]) {
        const G = S.legsOut[s],
          ft = feet[s];
        tA.subVectors(G.toe, G.ankle);
        const fl = tA.length();
        ft.position.copy(G.ankle).addScaledVector(tA, 0.45);
        ft.position.y = Math.max(0.026, ft.position.y);
        ft.quaternion.setFromUnitVectors(ZV, tA.normalize());
        ft.scale.set(0.04, 0.028, fl * 0.62);
      }
    }
    // the height of the cloth over the thighs at (x, z), as drawn (0 beside the lap): the rings' upper halves, read along z
    function topAt(x, z) {
      const S = rig.S,
        L = S.legsOut[1],
        dy = L.knee.y - S.hip.y,
        dz = L.knee.z - S.hip.z,
        len = Math.hypot(dy, dz) || 1;
      let y0 = 0,
        z0 = null,
        top = 0;
      for (const [k, w, t] of LAP) {
        const e = Math.abs(x) / (w + kneeW(k));
        if (e >= 1) {
          z0 = null;
          continue;
        }
        const h = t * Math.sqrt(1 - e * e),
          y = S.hip.y + dy * k + (dz / len) * h,
          zz = S.hip.z + dz * k - (dy / len) * h;
        if (z0 != null && zz > z0 && z >= z0 && z <= zz) top = Math.max(top, y0 + ((y - y0) * (z - z0)) / (zz - z0));
        y0 = y;
        z0 = zz;
      }
      return top;
    }
    return { place, topAt };
  }

  return { V, Loft, cyl, ball, seg, segH, trunkAt, onTrunk, trunk, arms, legs };
}
