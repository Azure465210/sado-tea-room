// Record what the cloth bake needs from the built page: the lesson's fukusa step is played frame by frame at 60 fps
// (straight playback from 9.3 s, cloth layer off) and every frame's cloth pose, fold state, trunk, hand capsules (exactly
// the volumes the page's own settle uses), hand plans and real contact points are written to tools/cloth/work/.
//   node tools/cloth/record.js shizue|ifu [dist/sado-tea-room.html] [--work dir]
// Needs Playwright (chromium). The row layout is described in lib.js.
'use strict';
const { chromium } = require('playwright');
const fs = require('fs'),
  path = require('path');
const root = path.resolve(__dirname, '../..');
const args = process.argv.slice(2);
const wi = args.indexOf('--work');
const WORK = path.resolve(wi >= 0 ? args[wi + 1] : path.join(__dirname, 'work'));
if (wi >= 0) args.splice(wi, 2);
const teacher = args[0] || 'shizue';
const html = path.resolve(args[1] || path.join(root, 'dist/sado-tea-room.html'));
const T0 = 9.5,
  T1 = 45.0;
(async () => {
  fs.mkdirSync(WORK, { recursive: true });
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 320, height: 240 }, deviceScaleFactor: 1 });
  await p.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await p.goto('file://' + html + '#teacher=' + teacher + '&cloth=off');
  await p.waitForTimeout(1500);
  await p.click('#introContinue').catch(() => {});
  await p.uncheck('#voiceStart').catch(() => {});
  await p.click('#start').catch(() => {});
  await p.waitForTimeout(300);
  const out = await p.evaluate(
    ({ T0, T1 }) => {
      const S = window.__sado,
        R = S.rig,
        f = S.O.fukusa;
      if (!S.cloth || S.cloth()) throw new Error('the page has no cloth tools, or the cloth layer is on');
      let X = S.cloth.internals();
      const MX = X.MX,
        HZ = X.HOST_Z;
      S.setMotion('smooth');
      const KIND = { free: 0, clamp: 1, pinch: 2, thumb: 3, index: 4, knuckle: 5, grip: 6 };
      const HP = { 1: R.makeHandPoints(), '-1': R.makeHandPoints() };
      const tmp = new THREE.Vector3(),
        v = new THREE.Vector3();
      const REC = 32 + 2 * 116;
      const n0 = Math.round(T0 * 60),
        n1 = Math.round(T1 * 60),
        NF = n1 - n0 + 1;
      const data = new Float64Array(NF * REC);
      const pos = f.geometry.attributes.position,
        NV = pos.count;
      let prevW = null;
      const cur = { disp: new Float64Array(NF), pen: new Float64Array(NF) };
      const caps = new Float64Array(24 * 7);
      function capsFor(side, handling) {
        // the settle's capsules (host -> stage), with the contact digits shrunk as in settleFukusa
        const key = side > 0 ? 'L' : 'R',
          P = X.PLAN[key],
          a = R.S.arms[side];
        const H = R.handPoints(a, HP[side]);
        const act = handling && P.w > 0;
        const s = act ? P.bs : 0,
          Q = P.prev;
        const ex = (i) => (act ? (s < 1 ? Q.ex[i] + (P.ex[i] - Q.ex[i]) * s : P.ex[i]) * Math.min(1, P.w * 2) : 0);
        let o = 0;
        const put = (A, B, r) => {
          caps[o++] = A.x * MX;
          caps[o++] = A.y;
          caps[o++] = A.z + HZ;
          caps[o++] = B.x * MX;
          caps[o++] = B.y;
          caps[o++] = B.z + HZ;
          caps[o++] = r;
        };
        for (let i = 0; i < 4; i++) {
          const e = ex(i);
          put(H.base[i], H.mid[i], H.rad[i] * (1 - 0.5 * e));
          put(H.mid[i], H.tip[i], H.tipR[i] * (1 - e));
        }
        const et = ex(4);
        put(H.thumbBase, H.thumbMid, 0.009 * (1 - 0.5 * et));
        put(H.thumbMid, H.thumbTip, 0.0072 * (1 - et));
        put(a.wrist, H.palm, 0.016 * (1 - ex(5)));
        tmp.copy(a.elbow).lerp(a.wrist, 0.35);
        put(tmp, a.wrist, 0.03);
        return { H, a, P, Q, act, s };
      }
      S.sample(2, T0 - 0.2, 0);
      for (let k = Math.round((T0 - 0.2) * 60) + 1; k < n0; k++) S.sample(2, k / 60, 1 / 60);
      const lapGrid = [];
      for (let iz = 0; iz <= 130; iz++) for (let ix = 0; ix <= 120; ix++) lapGrid.push(R.lapHeight(-0.3 + ix * 0.005, -0.15 + iz * 0.005));
      for (let fi = 0; fi < NF; fi++) {
        const t = (n0 + fi) / 60;
        S.sample(2, t, 1 / 60);
        X = S.cloth.internals();
        const handling = X.handling;
        const D = data.subarray(fi * REC, (fi + 1) * REC);
        D[0] = t;
        D.set(f.position.toArray(), 1);
        D.set([f.quaternion.x, f.quaternion.y, f.quaternion.z, f.quaternion.w], 4);
        D.set(X.FUK_SETTLE.corr.toArray(), 8);
        D[11] = handling ? 1 : 0;
        D.set(X.FST.ang, 12);
        D[19] = X.FST.wrapHalf;
        D[20] = X.FST.wrapTail;
        D[21] = X.FST.drape;
        D[22] = X.fukusaBelt.pitch;
        D[23] = X.lower ? 1 : 0;
        D.set(R.S.hip.toArray(), 24);
        D.set([R.S.torsoQ.x, R.S.torsoQ.y, R.S.torsoQ.z, R.S.torsoQ.w], 27);
        D[31] = R.S.legs;
        for (let si = 0; si < 2; si++) {
          const side = si ? -1 : 1,
            o = 32 + si * 116,
            c = capsFor(side, handling);
          D.set(caps.subarray(0, 84), o);
          // the plan and the plan it blends from: w, anchor, kind, target(3), aim(3), real contact(3)
          const put = (P, q) => {
            D[q] = c.act ? P.w : 0;
            D[q + 1] = c.act ? P.anchor : 0;
            D[q + 2] = KIND[P.kind] || 0;
            D.set(P.target.toArray(), q + 3);
            D.set(P.aim.toArray(), q + 6);
            X.handContact(c.H, P.kind, c.a, v);
            D.set([v.x * MX, v.y, v.z + HZ], q + 9);
          };
          put(c.P, o + 84);
          put(c.Q, o + 96);
          D[o + 108] = c.act ? c.s : 0;
          D[o + 115] = c.act ? 1 : 0;
        }
        // the drawn cloth without the layer: fastest vertex per frame, deepest point inside a hand volume
        f.updateMatrix();
        const W = new Float64Array(NV * 3);
        for (let i = 0; i < NV; i++) {
          v.fromBufferAttribute(pos, i).applyQuaternion(f.quaternion).add(f.position);
          W[3 * i] = v.x;
          W[3 * i + 1] = v.y;
          W[3 * i + 2] = v.z;
        }
        if (prevW) {
          let m = 0;
          for (let i = 0; i < W.length; i += 3) m = Math.max(m, Math.hypot(W[i] - prevW[i], W[i + 1] - prevW[i + 1], W[i + 2] - prevW[i + 2]));
          cur.disp[fi] = m;
        }
        prevW = W;
        let pen = 0;
        for (let si = 0; si < 2; si++)
          for (let ci = 0; ci < 12; ci++) {
            const q = 32 + si * 116 + ci * 7,
              r = D[q + 6];
            if (!(r > 0.001)) continue;
            const ax = D[q],
              ay = D[q + 1],
              az = D[q + 2],
              bx = D[q + 3] - ax,
              by = D[q + 4] - ay,
              bz = D[q + 5] - az,
              bb = bx * bx + by * by + bz * bz;
            for (let i = 0; i < NV; i++) {
              const px = W[3 * i] - ax,
                py = W[3 * i + 1] - ay,
                pz = W[3 * i + 2] - az;
              if (Math.abs(px) > 0.25 || Math.abs(py) > 0.25 || Math.abs(pz) > 0.25) continue;
              let s = bb > 1e-12 ? (px * bx + py * by + pz * bz) / bb : 0;
              s = s < 0 ? 0 : s > 1 ? 1 : s;
              const d = Math.hypot(px - bx * s, py - by * s, pz - bz * s);
              if (r - d > pen) pen = r - d;
            }
          }
        cur.pen[fi] = pen;
      }
      // how much the hands depend on how the moment was reached: played into (as recorded) against sampled cold
      const purity = [];
      for (const t of [12.9, 15.7, 19.0, 22.5, 25.7]) {
        S.sample(2, t - 2, 0);
        for (let k = Math.round((t - 2) * 60) + 1; k <= Math.round(t * 60); k++) S.sample(2, k / 60, 1 / 60);
        X = S.cloth.internals();
        capsFor(1, X.handling);
        const a1 = Array.from(caps.subarray(0, 84));
        capsFor(-1, X.handling);
        const b1 = Array.from(caps.subarray(0, 84));
        S.sample(2, t, 0);
        X = S.cloth.internals();
        capsFor(1, X.handling);
        const a2 = Array.from(caps.subarray(0, 84));
        capsFor(-1, X.handling);
        const b2 = Array.from(caps.subarray(0, 84));
        let m = 0;
        for (let i = 0; i < 84; i++) if (i % 7 !== 6) m = Math.max(m, Math.abs(a1[i] - a2[i]), Math.abs(b1[i] - b2[i]));
        purity.push([t, +m.toFixed(5)]);
      }
      const b64 = (a) => {
        const u = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
        let s = '';
        for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
        return btoa(s);
      };
      return { REC, NF, n0, data: b64(data), cur: { disp: Array.from(cur.disp), pen: Array.from(cur.pen) }, lapGrid, purity, teacher: S.teacher(), meshN: NV, lapNote: 'RIG.lapHeight on a grid: x -0.3..0.3, z -0.15..0.5, step 5 mm (host space)' };
    },
    { T0, T1 }
  );
  const buf = Buffer.from(out.data, 'base64');
  fs.writeFileSync(path.join(WORK, `rec-${teacher}.bin`), buf);
  delete out.data;
  fs.writeFileSync(path.join(WORK, `rec-${teacher}.json`), JSON.stringify(out));
  console.log(teacher, 'recorded', out.NF, 'frames,', buf.length, 'bytes; hand history dependence (m):', JSON.stringify(out.purity));
  await b.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
