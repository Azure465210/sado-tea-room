#!/usr/bin/env node
// Render OUR fukusa handling (step 3, "Purify the tools") frame by frame from a chosen camera, at a reference video's frame
// rate, so that our folding and a filmed one can be keyed and measured in exactly the same way (tools/cv/README.md).
//
//   node tools/cv/render_ours.js --out DIR [--teacher shizue|ifu] [--start 9.5 --end 29] [--fps 30 | --match VIDEO]
//        [--size 960x540] [--cam theta,phi,r[,tx,ty,tz]] [--fov 30] [--passes natural,keyed,mask] [--keep fukusa,hands]
//        [--cam-file CAMERA.json] [--bg 00ff00] [--no-occlude] [--keep-frames] [--crf 16] [--html dist/sado-tea-room.html]
//   node tools/cv/render_ours.js --out DIR --views "theta,phi,r[,fov];..." --at 15.7[,18.9]   (camera search: masks only)
//
// Passes (each an MP4 in DIR, plus truth.json):
//   natural  the scene as the lesson draws it (room, body, utensils): a stand-in for a filmed reference
//   keyed    only the fukusa and the hands keep their colour; everything else is pure green. The rest of the scene still
//            writes depth, so a sleeve in front of the cloth hides it exactly as in the natural pass (--no-occlude: it does not)
//   mask     ground truth: fukusa 255, hands 128, everything else 0 (same occlusion rule)
// truth.json: the camera, the frame times, the fold clock's sub-stage at each frame, and the rig's hand points projected to
// the image in MediaPipe's 21-landmark order (indices with no rig counterpart are interpolated).
//
// Camera: the orbit used by the lesson (00-setup applyCam, without its standing lift): the camera sits at
//   target + r * (sin(phi) sin(theta), cos(phi), sin(phi) cos(theta))   and looks at target.
// theta = 0 is the guest's side, straight in front of the host; theta > 0 moves round to her left (the viewer's right);
// phi = 0 looks straight down, phi = pi/2 is level. Stage units are metres; the host sits at z = -0.17.
// --cam-file: a camera measured from the film (film_camera.py) instead of the orbit: {"f": px, "size": [W, H] of the whole
// film picture, "crop": [x, y, w, h] of the clip cut from it, "R": world to camera (x right, y down, z forward), "C": the
// camera's place in stage metres}. The render then has the clip's own pixels, so outlines and heights compare directly.
// truth.json also carries, per frame, stage-space points (metres): both hands (wrist, palm, grip, thumb and index tip, elbow)
// and the cloth's four corners and centre.
'use strict';
const { chromium } = require('playwright');
const fs = require('fs'),
  path = require('path'),
  { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '../..');
const argv = process.argv.slice(2);
const opt = (n, d) => {
  const i = argv.indexOf('--' + n);
  if (i < 0) return d;
  const v = argv[i + 1];
  return v != null && !v.startsWith('--') ? v : true;
};
const flag = (n) => argv.includes('--' + n);
if (flag('help') || !opt('out')) {
  console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 22).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(opt('out') ? 0 : 1);
}

function probe(video) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate,avg_frame_rate', '-of', 'json', video], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('ffprobe failed on ' + video + ': ' + r.stderr);
  const s = JSON.parse(r.stdout).streams[0];
  const rate = (q) => {
    const [a, b] = q.split('/').map(Number);
    return b ? a / b : a;
  };
  return { width: s.width, height: s.height, fps: rate(s.avg_frame_rate && s.avg_frame_rate !== '0/0' ? s.avg_frame_rate : s.r_frame_rate) };
}

const out = path.resolve(opt('out'));
const html = path.resolve(opt('html', path.join(root, 'dist/sado-tea-room.html')));
const teacher = opt('teacher', 'shizue');
const stepIndex = +opt('step', 2);
const start = +opt('start', 9.5),
  end = +opt('end', 29.0);
let fps = +opt('fps', 30),
  size = String(opt('size', '960x540')).split('x').map(Number);
if (opt('match')) {
  const m = probe(opt('match'));
  fps = opt('fps') ? fps : m.fps;
  if (!opt('size')) {
    // keep the reference's aspect; at most 960 wide (software rendering is slow)
    const k = Math.min(1, 960 / m.width);
    size = [Math.round((m.width * k) / 2) * 2, Math.round((m.height * k) / 2) * 2];
  }
}
// default camera: in front of the host and a little to her right, slightly above her hands (a typical lesson video)
const camArg = String(opt('cam', '-0.35,1.25,1.25,0,0.42,0.05')).split(',').map(Number);
const fov = +opt('fov', 30);
const camFile = opt('cam-file') ? JSON.parse(fs.readFileSync(String(opt('cam-file')), 'utf8')) : null;
if (camFile && !opt('size')) size = [camFile.crop[2], camFile.crop[3]];
const passes = String(opt('passes', 'natural,keyed,mask')).split(',').filter(Boolean);
const keep = String(opt('keep', 'fukusa,hands')).split(',').filter(Boolean);
const bg = parseInt(String(opt('bg', '00ff00')), 16);
const occlude = !flag('no-occlude');
const keepFrames = flag('keep-frames');
const crf = +opt('crf', 16);
const views = opt('views') ? String(opt('views')).split(';').filter(Boolean).map((v) => v.split(',').map(Number)) : null;
const atTimes = String(opt('at', '15.7')).split(',').map(Number);

if (!fs.existsSync(html)) {
  console.error(`no page at ${html}: build it first (npm --prefix selector run build && node tools/build.js)`);
  process.exit(1);
}
// the fold clock's sub-stage boundaries, read from the page itself so they always match the build being rendered
const pageText = fs.readFileSync(html, 'utf8');
const clockMatch = /FUK_CLOCK_OUT\s*=\s*\[([^\]]+)\]/.exec(pageText);
const FUK_CLOCK_OUT = clockMatch ? clockMatch[1].split(',').map(Number) : null;
// names of the windows between consecutive boundaries (the fold sequence in 40-choreography / 41-fukusa)
const CLOCK_NAMES = ['pinch', 'lift', 'sail-open', 'triangle', 'regrip', 'sail', 'palm-up', 'half', 'ichi', 'tsu', 'pad'];

fs.mkdirSync(out, { recursive: true });

// The page's renderer is created inside its closure; this appended snippet hands the one drawing #c to the tool.
const THREE_SRC = fs.readFileSync(path.join(root, 'vendor/three.min.js'), 'utf8') +
  '\n;(function(){var R=THREE.WebGLRenderer;function W(p){var r=new R(p);if(p&&p.canvas&&p.canvas.id==="c")window.__cvRenderer=r;return r;}W.prototype=R.prototype;THREE.WebGLRenderer=W;})();\n';
// Every requestAnimationFrame loop can be parked, so the lesson's own loop never advances the scene between two of our frames.
const INIT = `(() => {
  const raf = window.requestAnimationFrame.bind(window);
  window.__cvFreeze = false; window.__cvParked = [];
  window.requestAnimationFrame = (cb) => raf((ts) => { if (window.__cvFreeze) window.__cvParked.push(cb); else cb(ts); });
  window.__cvThaw = () => { window.__cvFreeze = false; window.__cvParked.splice(0).forEach((cb) => raf(cb)); };
})();`;

// ---- in-page helpers (serialised into the page) ----
function pageSetup(cfg) {
  const S = window.__sado,
    T = THREE,
    R = window.__cvRenderer;
  if (!R) throw new Error('renderer not captured');
  let scene = S.O.fukusa;
  while (scene.parent) scene = scene.parent;
  const camera = new T.PerspectiveCamera(cfg.fov, cfg.w / cfg.h, 0.02, 40);
  const HOST_Z = -0.17;
  const HP = { 1: S.rig.makeHandPoints(), '-1': S.rig.makeHandPoints() };
  const red = new T.MeshBasicMaterial({ color: 0xffffff, side: T.DoubleSide });
  const grey = new T.MeshBasicMaterial({ color: new T.Color(0.2158, 0.2158, 0.2158), side: T.DoubleSide }); // 128 after sRGB
  const depthOnly = new T.MeshBasicMaterial({ colorWrite: false });
  const v = new T.Vector3(),
    w = new T.Vector3(),
    sph = new T.Sphere(),
    box = new T.Box3();

  // the film's own camera: pinhole from pixels, with the crop as a view offset
  function setFilmCam(c) {
    const [W, H] = c.size,
      [x, y, w0, h0] = c.crop,
      R0 = c.R;
    camera.fov = (2 * Math.atan(H / 2 / c.f) * 180) / Math.PI;
    camera.aspect = W / H;
    camera.setViewOffset(W, H, x, y, w0, h0);
    camera.updateProjectionMatrix();
    // rows of R: the camera's right, down and forward axes in the stage
    const m = new T.Matrix4().makeBasis(new T.Vector3(...R0[0]), new T.Vector3(...R0[1]).negate(), new T.Vector3(...R0[2]).negate());
    camera.quaternion.setFromRotationMatrix(m);
    camera.position.set(...c.C);
    camera.updateMatrixWorld(true);
  }
  function setCam(c) {
    if (cfg.film) return setFilmCam(cfg.film);
    const [th, ph, r, tx = 0, ty = 0.42, tz = 0.05, f] = c;
    camera.fov = f || cfg.fov;
    camera.aspect = cfg.w / cfg.h;
    camera.updateProjectionMatrix();
    const s = Math.sin(ph);
    camera.position.set(tx + r * s * Math.sin(th), ty + r * Math.cos(ph), tz + r * s * Math.cos(th));
    camera.lookAt(tx, ty, tz);
    camera.updateMatrixWorld(true);
  }
  // the hands: meshes with a hand material near either palm (palm, fingers, thumb, talon tips and claws, the wrist's skin)
  function handMeshes() {
    const av = window.__sadoAvatar(),
      palms = av.parts().hands;
    const centres = palms.map((p) => p.getWorldPosition(new T.Vector3()));
    const mats = new Set(palms.map((p) => p.material));
    const near = [];
    const fuk = new Set();
    S.O.fukusa.traverse((o) => fuk.add(o));
    scene.traverse((o) => {
      if (!o.isMesh || fuk.has(o) || !o.geometry) return;
      // world-space size from the transformed bounding box (the rig scales unit cylinders along one axis only)
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      box.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld);
      box.getBoundingSphere(sph);
      const d = Math.min(...centres.map((c) => c.distanceTo(sph.center)));
      near.push({ o, d, r: sph.radius, c: sph.center.clone() });
    });
    // the hand materials: those of the palms, and any material worn by three or more parts close to one palm (finger and thumb
    // segments, talon tips, claws); a sleeve, cuff or forearm brings at most one or two parts of each material
    for (const c of centres) {
      const count = new Map();
      for (const n of near) if (c.distanceTo(n.c) < 0.09) count.set(n.o.material, (count.get(n.o.material) || 0) + 1);
      for (const [m, k] of count) if (k >= 3) mats.add(m);
    }
    // (the palms themselves always: stretched along the hand, their bounding sphere can exceed the size limit)
    return new Set(near.filter((n) => palms.includes(n.o) || (n.d < 0.12 && n.r < 0.08 && mats.has(n.o.material))).map((n) => n.o));
  }
  // run one pass: mode 'natural' | 'keyed' | 'mask'
  function pass(mode) {
    scene.updateMatrixWorld(true);
    if (mode === 'natural') {
      R.render(scene, camera);
      return R.domElement.toDataURL('image/png');
    }
    const fuk = new Set();
    S.O.fukusa.traverse((o) => fuk.add(o));
    const hands = cfg.keep.includes('hands') ? handMeshes() : new Set();
    const keepF = cfg.keep.includes('fukusa');
    const saved = [];
    scene.traverse((o) => {
      if (!(o.isMesh || o.isLine || o.isPoints || o.isSprite)) return;
      saved.push([o, o.visible, o.material, o.renderOrder]);
      const isF = keepF && fuk.has(o),
        isH = hands.has(o);
      if (isF || isH) {
        if (mode === 'mask') o.material = isF ? red : grey;
      } else if (cfg.occlude && o.isMesh && o.visible) {
        o.material = depthOnly; // still hides what is behind it
        o.renderOrder = -1;
      } else o.visible = false;
    });
    const bgSave = scene.background,
      fogSave = scene.fog;
    scene.background = new T.Color(mode === 'mask' ? 0x000000 : cfg.bg);
    scene.fog = null;
    R.render(scene, camera);
    const url = R.domElement.toDataURL('image/png');
    for (const [o, vis, m, ro] of saved) {
      o.visible = vis;
      o.material = m;
      o.renderOrder = ro;
    }
    scene.background = bgSave;
    scene.fog = fogSave;
    return url;
  }
  // the rig's hand points in image pixels, in MediaPipe's landmark order (her left hand = side 1)
  function project(p) {
    w.set(p.x, p.y, p.z + HOST_Z).project(camera);
    return [+(((w.x + 1) / 2) * cfg.w).toFixed(2), +(((1 - w.y) / 2) * cfg.h).toFixed(2), +w.z.toFixed(5)];
  }
  function landmarks() {
    const res = [];
    for (const side of [1, -1]) {
      const a = S.rig.S.arms[side],
        h = S.rig.handPoints(a, HP[side]);
      const L = (p, q, u) => v.copy(p).lerp(q, u).clone();
      const pts = [a.wrist, L(a.wrist, h.thumbBase, 0.55), h.thumbBase, h.thumbMid, h.thumbTip];
      for (let i = 0; i < 4; i++) pts.push(h.base[i], h.mid[i], L(h.mid[i], h.tip[i], 0.5), h.tip[i]);
      res.push({ handedness: side > 0 ? 'Left' : 'Right', source: 'rig', landmarks: pts.map(project) });
    }
    return res;
  }
  // stage-space points: the hands (rig) and the cloth's corners A (near left), B (far right), C, D and its centre O
  const at3 = (p, host) => [p.x, p.y, p.z + (host ? HOST_Z : 0)].map((q) => +q.toFixed(4));
  let named = null;
  function points() {
    const out = {};
    for (const side of [1, -1]) {
      const a = S.rig.S.arms[side],
        h = S.rig.handPoints(a, HP[side]);
      out[side > 0 ? 'L' : 'R'] = { wrist: at3(a.wrist, 1), elbow: at3(a.elbow, 1), palm: at3(h.palm, 1), grip: at3(h.pinchMid, 1), thumb: at3(h.thumbTip, 1), index: at3(h.tip[0], 1), up: at3(a.up), fwd: at3(a.fwd) };
    }
    const M = window.__fukMesh;
    if (M) {
      if (!named) {
        named = {};
        let X = 0,
          Z = 0;
        for (let i = 0; i < M.n; i++) (X = Math.max(X, M.mx[i])), (Z = Math.max(Z, M.mz[i]));
        for (const [k, x, z] of [['A', -X, -Z], ['B', X, Z], ['C', X, -Z], ['D', -X, Z], ['O', 0, 0]]) {
          let best = 1e9;
          for (let i = 0; i < M.n; i++) {
            const d = Math.hypot(M.mx[i] - x, M.mz[i] - z);
            if (d < best) (best = d), (named[k] = i);
          }
        }
      }
      const g = S.O.fukusa.geometry.attributes.position;
      out.cloth = {};
      for (const k in named) out.cloth[k] = at3(v.fromBufferAttribute(g, named[k]).applyMatrix4(S.O.fukusa.matrixWorld));
    }
    return out;
  }
  window.__cv = {
    setCam,
    warm(t0, dt, n) {
      S.sample(cfg.step, t0, 0);
      for (let k = 1; k <= n; k++) S.sample(cfg.step, t0 + k * dt, dt);
    },
    frame(t, dt, modes) {
      S.sample(cfg.step, t, dt);
      const imgs = {};
      for (const m of modes) imgs[m] = pass(m);
      return { imgs, hands: landmarks(), points: points() };
    },
    still(t, cams) {
      // camera search: one moment, many cameras, ground-truth masks only
      S.sample(cfg.step, t, 0);
      for (let k = 0; k < 8; k++) S.sample(cfg.step, t, 1 / 60);
      return cams.map((c) => {
        setCam(c);
        return pass('mask');
      });
    },
  };
  return true;
}

function writePng(file, dataUrl) {
  fs.writeFileSync(file, Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'));
}
function encode(dir, pattern, mp4, gray) {
  const args = ['-y', '-v', 'error', '-framerate', String(fps), '-i', path.join(dir, pattern), '-c:v', 'libx264', '-crf', String(gray ? Math.min(crf, 8) : crf), '-preset', 'medium', '-pix_fmt', 'yuv420p'];
  if (gray) args.push('-vf', 'format=gray,format=yuv420p');
  args.push('-r', String(fps), mp4);
  const r = spawnSync('ffmpeg', args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('ffmpeg: ' + r.stderr);
}

(async () => {
  const t0 = Date.now();
  const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: size[0], height: size[1] }, deviceScaleFactor: 1 });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.addInitScript(INIT);
  await page.route(/three(\.min)?\.js/, (r) => r.fulfill({ body: THREE_SRC, contentType: 'application/javascript' }));
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  // the cloth's mesh stays inside the page's closure: a patched copy of the page hands its material grid to the tool
  const patched = path.join(out, 'page.html');
  fs.writeFileSync(patched, pageText.replace('const fukusaPositions =', 'window.__fukMesh = FUK_MESH;\nconst fukusaPositions ='));
  await page.goto('file://' + patched + '#teacher=' + teacher);
  await page.waitForTimeout(1200);
  await page.click('#introContinue').catch(() => {});
  await page.uncheck('#voiceStart').catch(() => {});
  await page.click('#start').catch(() => {});
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    window.__sado.setMotion('smooth');
    window.__cvFreeze = true;
  });
  await page.waitForTimeout(150); // the lesson's loop parks itself on its next frame
  await page.evaluate(pageSetup, { w: size[0], h: size[1], fov, step: stepIndex, keep, bg, occlude, film: camFile });
  if (errs.length) console.warn('page errors:', errs.join(' | '));

  if (views) {
    // camera search mode
    const dir = path.join(out, 'views');
    fs.mkdirSync(dir, { recursive: true });
    const index = { teacher, size, fov, times: atTimes, views: views.map((c) => ({ theta: c[0], phi: c[1], r: c[2], fov: c[3] || fov })), files: [] };
    const cams = views.map((c) => [c[0], c[1], c[2], camArg[3] ?? 0, camArg[4] ?? 0.42, camArg[5] ?? 0.05, c[3] || fov]);
    for (const t of atTimes) {
      const urls = await page.evaluate(([t, cams]) => window.__cv.still(t, cams), [t, cams]);
      urls.forEach((u, i) => {
        const f = `v${String(i).padStart(3, '0')}_t${t.toFixed(2)}.png`;
        writePng(path.join(dir, f), u);
        index.files.push({ view: i, t, file: f });
      });
    }
    fs.writeFileSync(path.join(out, 'views.json'), JSON.stringify(index, null, 1));
    console.log(`views: ${views.length} cameras x ${atTimes.length} moments -> ${dir}`);
    await browser.close();
    return;
  }

  await page.evaluate((c) => window.__cv.setCam(c), camArg);
  const n = Math.max(1, Math.round((end - start) * fps) + 1);
  const dt = 1 / fps;
  const warmN = Math.round(fps);
  await page.evaluate(([t, dt, n]) => window.__cv.warm(t, dt, n), [start - warmN * dt, dt, warmN - 1]);
  const dirs = {};
  for (const m of passes) {
    dirs[m] = path.join(out, 'frames_' + m);
    fs.mkdirSync(dirs[m], { recursive: true });
  }
  const frames = [];
  for (let k = 0; k < n; k++) {
    const t = +(start + k * dt).toFixed(6);
    const r = await page.evaluate(([t, dt, m]) => window.__cv.frame(t, dt, m), [t, dt, passes]);
    for (const m of passes) writePng(path.join(dirs[m], `${String(k).padStart(5, '0')}.png`), r.imgs[m]);
    let stage = -1;
    if (FUK_CLOCK_OUT) for (let i = 0; i + 1 < FUK_CLOCK_OUT.length; i++) if (t >= FUK_CLOCK_OUT[i] && t < FUK_CLOCK_OUT[i + 1]) stage = i;
    frames.push({ i: k, t, stage, stageName: stage >= 0 ? CLOCK_NAMES[stage] || 'stage' + stage : t < (FUK_CLOCK_OUT || [0])[0] ? 'draw' : 'after', hands: r.hands, points: r.points });
    if (k % 30 === 0) process.stdout.write(`\rframe ${k + 1}/${n}  t=${t.toFixed(2)}  ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }
  process.stdout.write('\n');
  await browser.close();
  for (const m of passes) {
    encode(dirs[m], '%05d.png', path.join(out, m + '.mp4'), m === 'mask');
    if (!keepFrames) fs.rmSync(dirs[m], { recursive: true, force: true });
  }
  const truth = {
    tool: 'render_ours.js',
    teacher,
    step: stepIndex,
    start,
    end,
    fps,
    size,
    camera: { theta: camArg[0], phi: camArg[1], r: camArg[2], target: [camArg[3] ?? 0, camArg[4] ?? 0.42, camArg[5] ?? 0.05], fov, film: camFile },
    passes: Object.fromEntries(passes.map((m) => [m, m + '.mp4'])),
    keep,
    occlude,
    clock: FUK_CLOCK_OUT,
    clockNames: CLOCK_NAMES,
    frames,
  };
  fs.writeFileSync(path.join(out, 'truth.json'), JSON.stringify(truth));
  console.log(`rendered ${n} frames (${passes.join(', ')}) at ${fps} fps, ${size.join('x')}, ${teacher}, in ${((Date.now() - t0) / 1000).toFixed(0)} s -> ${out}`);
  if (errs.length) console.warn('page errors:', errs.join(' | '));
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
