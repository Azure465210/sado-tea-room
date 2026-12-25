// ---------- gesture close-ups: a live picture-in-picture of the hands during each key gesture ----------
// Each step's `gestures` (40-choreography.js) name the important gestures, with a time window, the points to frame and a
// camera. While the lesson time is inside a core gesture's window, a small inset shows that close-up with its title, the
// Japanese term and a one-sentence how-to. It is the same animation seen by a second camera, so it is always in step with the
// main view, for every teacher.
// How it is drawn: a second camera renders into a small render target (at most every 50 ms, and only when something changed);
// after the main pass that picture is drawn as one quad into the rectangle of the DOM card <figure id="closeup">. The card is
// the source of truth for placement: it is placed in a free corner (not over the header, the captions, the buttons, an open
// panel or the hands themselves), and the quad simply copies its picture area every frame.
// Tiers: `live-high` (20 Hz, 4x MSAA on WebGL2, up to 1.5x pixel ratio), `live` (12 Hz, no MSAA, 1x), `still` (no live renders:
// the gesture's key moment, rendered once). A software renderer starts in `still`; otherwise the tier is chosen after 2 s of
// frame timing and steps down when the inset costs too much. #closeuptier=live in the address (or __sado.closeup.setTier)
// fixes the tier, for tests and screenshots on a software renderer.
const CU_TIERS = ['still', 'live', 'live-high'];
const CU_HASH = (() => {
  try {
    return new URLSearchParams(location.hash.slice(1));
  } catch (e) {
    return new URLSearchParams();
  }
})();
const CU = {
  fig: document.getElementById('closeup'),
  pic: document.getElementById('closeupPic'),
  cap: document.getElementById('closeupCap'),
  title: document.getElementById('closeupTitle'),
  jp: document.getElementById('closeupJp'),
  ro: document.getElementById('closeupRo'),
  how: document.getElementById('closeupHow'),
  min: document.getElementById('closeupMin'),
  chip: document.getElementById('closeupChip'),
  chipMain: document.getElementById('closeupChipMain'),
  chipText: document.getElementById('closeupChipText'),
  chipExpand: document.getElementById('closeupChipExpand'),
  live: document.getElementById('closeupLive'),
  btn: document.getElementById('closeupBtn'),
  on: true,
  tier: null, // 'still' | 'live' | 'live-high'; null until the frame timing has been measured
  forced: null, // a tier fixed from the address or the debug hook: no automatic changes
  software: false,
  due: null, // the gesture the lesson time is in (a pure function of step and t)
  g: null, // the gesture on show
  mode: 'hidden', // 'inset' | 'chip' | 'hidden'
  hiddenBy: null,
  dueFor: 0,
  goneFor: 0,
  minimised: false, // the "–" button: the chip instead of the inset for the rest of the step
  expanded: false, // the chip's expand button (Master's view starts with the chip)
  alpha: 0,
  view: { ready: false, theta: 0, phi: 1, r: 0.5, target: new THREE.Vector3(), vt: 0, vp: 0, vr: 0, vtarget: new THREE.Vector3() },
  cam: new THREE.PerspectiveCamera(30, 4 / 3, 0.02, 6),
  stillCam: new THREE.PerspectiveCamera(30, 4 / 3, 0.02, 6),
  rt: null,
  rtW: 0,
  rtH: 0,
  rtMS: false,
  snaps: new Map(), // 'WxH' -> { rt, buf }: the off-screen pictures that are read back (stills, flipbook frames)
  hud: new THREE.Scene(),
  hudCam: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 2),
  quad: null,
  maskKey: '',
  blank: null,
  stillTex: null,
  stillOn: null, // the canvas the still texture shows
  fillLight: new THREE.PointLight(0xfff2e2, 0, 2.5), // camera-mounted soft fill for dark hands on a dark robe (TEACHER.closeupFill)
  stills: new Map(), // teacher|step|id -> canvas (the key moment, 400 x 300)
  trails: new Map(), // step|id -> { mesh, ... }
  fixed: new Map(), // step|id -> Vector3 (the look points' centroid at key, for track 'fixed')
  jobs: [],
  place: null, // { x, y, w, chip } in CSS pixels
  placeSig: '',
  placeAt: 0,
  needPlace: true,
  lastStep: -1,
  lastT: 0,
  lastNow: 0,
  lastRender: 0,
  renderKey: '',
  rendering: 0, // time of the last live render (for the frame-time check)
  teacher: null,
  avatar: null,
  mainClose: false, // the main camera is in Close-up: at each key gesture that gesture's own camera, in between her hands and the utensils
  mainG: null, // the gesture the main camera follows after the Close-up button
  mainFold: false, // the main camera is step 3's folding camera and stays in the free band above the caption box
  stats: { renders: 0, ms: 0, stills: 0, stillMs: 0, minGap: Infinity, bodyHidden: 0, guestRenders: 0, evalInGuest: 0 },
  perf: { last: 0, ema: 0, base: 0, baseT: 0, baseN: 0, over: 0, withInset: 0 },
  said: { id: null, at: -1e9 },
  voiceWait: 0, // since when the background pictures have been waiting for the voice (cuVoiceDue)
};
const cuReduce = window.matchMedia ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
const _cuV = new THREE.Vector3(),
  _cuV2 = new THREE.Vector3(),
  _cuSize = new THREE.Vector2();
// The other close-up modules hook in here; each may be left out of a build (the inset then works without it):
//   closeupReplay (57) – the slow replay: {play(g, opener), stop(), active(), state()}, g a gesture of the current step.
//                        Without it the picture button only shows the close-up and the chip opens the picture.
//   closeupGuest  (58) – the guest part's stage cards: see the interface at the top of 58-closeup-guest.js.
//   closeupPanel  (59) – the Key gestures panel: {open(on, moveFocus), isOpen(), stepChanged(), invalidate(), nextJob(), state()}.
let closeupReplay = null,
  closeupGuest = null,
  closeupPanel = null;
const cuReplaying = () => !!closeupReplay && closeupReplay.active();

// ---- settings: Close-ups auto / off ----
{
  let stored = null;
  try {
    stored = localStorage.getItem('sado.closeups');
  } catch (e) {}
  CU.on = CU_HASH.get('closeups') !== 'off' && stored !== 'off'; // #closeups=off (projectors, tests) is not remembered
  const t = CU_HASH.get('closeuptier');
  if (CU_TIERS.includes(t)) CU.forced = CU.tier = t;
}
function closeupSetOn(on, remember = true) {
  CU.on = !!on;
  CU.btn.setAttribute('aria-pressed', String(CU.on));
  CU.btn.textContent = 'Close-ups: ' + (CU.on ? 'auto' : 'off');
  if (remember)
    try {
      localStorage.setItem('sado.closeups', CU.on ? 'auto' : 'off');
    } catch (e) {}
}
closeupSetOn(CU.on, false);
CU.btn.addEventListener('click', () => closeupSetOn(!CU.on));

// ---- the gestures ----
// what the inset should show now: in a host step the gesture the lesson time is in, in the guest part the guest's stage
function cuDueNow() {
  const s = STEPS[step];
  return s.interactive ? (closeupGuest ? closeupGuest.due() : null) : cuGestureAt(step, Math.min(t, s.dur));
}
// the gesture the inset shows at (step i, time): a core gesture from 0.25 s before its window to 0.5 s after it; where two
// windows touch, the one the time is inside
function cuGestureAt(i, time) {
  const s = STEPS[i];
  if (!s || s.interactive || !s.gestures) return null;
  let best = null,
    bestD = Infinity;
  for (const g of s.gestures) {
    if (!g.core || time < g.t0 - 0.25 || time > g.t1 + 0.5) continue;
    const d = time < g.t0 ? g.t0 - time : time >= g.t1 ? time - g.t1 + 1e-6 : 0;
    if (d < bestD || (d === 0 && bestD === 0 && g.t0 > best.t0)) {
      best = g;
      bestD = d;
    }
  }
  return best;
}
// world position of a look point: handL / handR are the grip points (host space), any other name a key of objs
function cuPoint(name, out) {
  if (name === 'handL' || name === 'handR') {
    hostRoot.updateWorldMatrix(true, false);
    return hostRoot.localToWorld(out.copy(RIG.S.arms[name === 'handL' ? 1 : -1].grip));
  }
  if (name === 'chasenTips') {
    O.chasen.updateWorldMatrix(true, false);
    return O.chasen.localToWorld(out.set(0, 0.105, 0)); // the tips of the tines
  }
  return objs[name].getWorldPosition(out);
}
function cuCentroid(look, out) {
  out.set(0, 0, 0);
  for (const n of look) out.add(cuPoint(n, _cuV2));
  return out.multiplyScalar(1 / look.length);
}
const cuHandsIn = (g) => g.look.some((n) => n === 'handL' || n === 'handR');
// The utensils follow their tracks; the hands follow the utensils. So where a utensil is at any moment can be read from the
// tracks alone, without the body: cheap, and it leaves the body's own smoothing alone (the next frame lays the scene out again).
function cuTrackEval(s, time) {
  if (STEPS[step].interactive) CU.stats.evalInGuest++; // must never happen: it would undo the guest's progress (tests check)
  resetRest();
  applyInit(s);
  applyTracks(s.tracks, time, time);
  chasenTurn(s, time, 0);
  chasenTurn(s, time, 1);
  stage.updateMatrixWorld(true);
}
// the camera's target for a gesture now: the live centroid, or for track 'fixed' the centroid at its key moment
function cuGoalTarget(g, out) {
  if (g.track === 'fixed') {
    const f = CU.fixed.get(step + '|' + g.id);
    if (f) return out.copy(f);
  }
  return cuCentroid(g.look, out);
}
function cuFixedTarget(i, g) {
  const s = STEPS[i];
  if (cuHandsIn(g)) {
    evalAt(s, g.key, true);
    poseUI.snapOnce = true;
  } else cuTrackEval(s, g.key);
  CU.fixed.set(i + '|' + g.id, cuCentroid(g.look, new THREE.Vector3()));
}
// orbit placement, exactly as applyCam places the main camera
function cuPlaceCam(c, target, theta, phi, r) {
  const s = Math.sin(phi);
  c.position.set(target.x + r * s * Math.sin(theta), target.y + r * Math.cos(phi), target.z + r * s * Math.cos(theta));
  c.up.set(0, 1, 0);
  c.lookAt(target);
  c.updateMatrixWorld(true);
}

// ---- motion trails: a thin tube (WebGL lines are 1 px wide), drawn over everything, seen only by the close-up camera ----
function cuTrailRange(g) {
  const tr = g.trail;
  return tr.t0 != null ? [tr.t0, tr.t1] : [g.t0, g.t1];
}
function cuBuildTrail(i, g) {
  const s = STEPS[i],
    [a, b] = cuTrailRange(g),
    hz = b - a > 2 ? 30 : 60,
    pts = [];
  for (let k = 0, n = Math.round((b - a) * hz); k <= n; k++) {
    cuTrackEval(s, a + k / hz);
    pts.push(cuPoint(g.trail.o, new THREE.Vector3()));
  }
  const cum = [0];
  for (let k = 1; k < pts.length; k++) cum.push(cum[k - 1] + pts[k].distanceTo(pts[k - 1]));
  // the curve without repeated points: where the point rests, the tube's frames would have no direction and it would vanish
  const path = [pts[0]];
  for (const p of pts) if (p.distanceTo(path[path.length - 1]) > 3e-4) path.push(p);
  if (path.length < 2) return;
  const curve = new THREE.CatmullRomCurve3(path, false, 'centripetal'),
    segs = Math.min(1200, pts.length * 3),
    radial = 6,
    mesh = new THREE.Group(),
    geos = [];
  // a yellow core over a thin dark halo, so the stroke reads on light tea and tatami as well as on black lacquer
  for (const [radius, color, opacity, order] of [[0.0021, 0x3a2a10, 0.55, 998], [0.0012, 0xffd23f, 0.95, 999]]) {
    const geo = new THREE.TubeGeometry(curve, segs, radius, radial, false),
      m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, depthTest: false, depthWrite: false, transparent: true, opacity, toneMapped: false }));
    m.renderOrder = order;
    m.layers.set(1); // only the close-up camera sees it
    m.frustumCulled = false;
    mesh.add(m);
    geos.push(geo);
  }
  mesh.visible = false;
  scene.add(mesh);
  CU.trails.set(i + '|' + g.id, { mesh, geos, a, b, hz, cum, total: cum[cum.length - 1] || 1, segs, per: radial * 6 });
}
// show the part of the trail between times ta and tb (by arc length along the path)
function cuTrailShow(tr, ta, tb) {
  const at = (time) => {
    const f = Math.max(0, Math.min(tr.cum.length - 1, (time - tr.a) * tr.hz)),
      k = Math.floor(f),
      u = f - k;
    const c = tr.cum[k] + (k + 1 < tr.cum.length ? (tr.cum[k + 1] - tr.cum[k]) * u : 0);
    return Math.round((c / tr.total) * tr.segs);
  };
  const j0 = at(ta),
    j1 = at(tb);
  for (const geo of tr.geos) geo.setDrawRange(j0 * tr.per, Math.max(0, j1 - j0) * tr.per);
  tr.mesh.visible = j1 > j0;
}
// the trail as it should look at lesson time `time` (live: drawn as the stroke goes; still or reduced motion: complete)
function cuTrailAt(g, time, complete) {
  const tr = g.trail && CU.trails.get(step + '|' + g.id);
  if (!tr) return null;
  if (g.trail.span) {
    const tb = complete ? g.key : Math.min(time, tr.b);
    cuTrailShow(tr, Math.max(tr.a, tb - g.trail.span), tb);
  } else cuTrailShow(tr, tr.a, complete ? tr.b : Math.min(time, tr.b));
  return tr;
}
function cuHideTrails() {
  for (const tr of CU.trails.values()) tr.mesh.visible = false;
}
function cuDropTrails() {
  for (const tr of CU.trails.values()) {
    scene.remove(tr.mesh);
    for (const m of tr.mesh.children) {
      m.geometry.dispose();
      m.material.dispose();
    }
  }
  CU.trails.clear();
}

// ---- the inset picture: render target + HUD quad ----
function cuInit() {
  CU.cam.layers.enable(1);
  CU.stillCam.layers.enable(1);
  CU.fillLight.castShadow = false;
  scene.add(CU.fillLight); // always there (at 0), so adding it never recompiles the materials mid-lesson
  const px = new Uint8Array([233, 227, 211, 255]); // the room's wall colour while the first picture is made
  CU.blank = new THREE.DataTexture(px, 1, 1, THREE.RGBAFormat);
  CU.blank.encoding = THREE.sRGBEncoding;
  CU.blank.needsUpdate = true;
  const mat = new THREE.MeshBasicMaterial({ map: CU.blank, transparent: true, depthTest: false, depthWrite: false, toneMapped: false });
  CU.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  CU.quad.position.z = -1;
  CU.quad.frustumCulled = false;
  CU.hud.add(CU.quad);
  try {
    const gl = renderer.getContext(),
      ext = gl.getExtension('WEBGL_debug_renderer_info'),
      name = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    CU.software = /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name);
  } catch (e) {}
  if (!CU.forced && CU.software) CU.tier = 'still';
}
cuInit();
// a rounded-top mask the size of the picture, so the quad's corners match the card's
function cuMask(w, h) {
  const key = w + 'x' + h;
  if (key === CU.maskKey) return;
  CU.maskKey = key;
  const c = document.createElement('canvas');
  c.width = Math.max(4, Math.min(512, w));
  c.height = Math.max(3, Math.round((c.width * h) / w));
  const g = c.getContext('2d'),
    k = c.width / w,
    rad = 11 * k;
  g.fillStyle = '#000';
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#fff';
  g.beginPath();
  g.moveTo(0, c.height);
  g.lineTo(0, rad);
  g.arcTo(0, 0, rad, 0, rad);
  g.lineTo(c.width - rad, 0);
  g.arcTo(c.width, 0, c.width, rad, rad);
  g.lineTo(c.width, c.height);
  g.closePath();
  g.fill();
  const m = CU.quad.material;
  if (m.alphaMap) m.alphaMap.dispose();
  m.alphaMap = new THREE.CanvasTexture(c);
  m.needsUpdate = true;
}
function cuEnsureRT(w, h) {
  const high = CU.tier === 'live-high',
    scale = high ? Math.min(devicePixelRatio || 1, 1.5) : 1,
    rw = Math.max(64, Math.min(480, Math.round(w * scale))),
    rh = Math.round((rw * 3) / 4),
    ms = high && renderer.capabilities.isWebGL2;
  if (CU.rt && Math.abs(rw - CU.rtW) < 8 && ms === CU.rtMS) return;
  if (CU.rt) {
    if (CU.quad.material.map === CU.rt.texture) CU.quad.material.map = CU.blank;
    CU.rt.dispose();
  }
  CU.rt = ms ? new THREE.WebGLMultisampleRenderTarget(rw, rh) : new THREE.WebGLRenderTarget(rw, rh);
  if (ms) CU.rt.samples = 4;
  CU.rt.texture.encoding = THREE.sRGBEncoding;
  CU.rt.texture.generateMipmaps = false;
  CU.rtW = rw;
  CU.rtH = rh;
  CU.rtMS = ms;
  CU.renderKey = '';
}
function cuFill(c) {
  CU.fillLight.position.copy(c.position);
  CU.fillLight.intensity = TEACHER.closeupFill || 0;
}
function cuRenderLive(g, now) {
  const v = CU.view,
    tr = g.trail ? cuTrailAt(g, Math.min(t, STEPS[step].dur), cuReduce.matches) : null;
  const key = [step, t.toFixed(3), v.theta.toFixed(4), v.phi.toFixed(4), v.r.toFixed(4), v.target.x.toFixed(4), v.target.y.toFixed(4), v.target.z.toFixed(4), motion, TEACHER.id, CU.rtW, tr ? tr.geos[1].drawRange.start + '+' + tr.geos[1].drawRange.count : -1].join('|');
  if (key === CU.renderKey && cuPictureIsLive()) return;
  if (!cuPictureDue(now)) return;
  const t0 = performance.now();
  if (CU.lastRender) CU.stats.minGap = Math.min(CU.stats.minGap, now - CU.lastRender);
  if (AVATAR && !AVATAR.headG.visible) CU.stats.bodyHidden++; // the inset pass runs outside Master's view's hideBody
  cuRenderPicture(v.target, v.theta, v.phi, v.r, now);
  CU.renderKey = key;
  CU.rendering = now;
  CU.stats.renders++;
  CU.stats.ms += performance.now() - t0;
}
// The live picture, for whoever fills the card (a host gesture above, the guest's own bowl in 58-closeup-guest):
// cuPictureDue – the tier's spacing allows a render now; cuPictureIsLive – the card shows a rendered picture (not a still or
// the blank); cuRenderPicture – render the scene as it is now from an orbit camera into the card's picture.
function cuPictureDue(now) {
  return now - CU.lastRender >= (CU.tier === 'live-high' ? 50 : 83);
}
function cuPictureIsLive() {
  return !!CU.rt && CU.quad.material.map === CU.rt.texture;
}
function cuRenderPicture(target, theta, phi, r, now) {
  cuEnsureRT(CU.place.w, CU.place.w * 0.75);
  cuPlaceCam(CU.cam, target, theta, phi, r);
  renderer.shadowMap.autoUpdate = false; // the main pass has just drawn this frame's shadow map: reuse it
  cuFill(CU.cam);
  renderer.setRenderTarget(CU.rt);
  renderer.render(scene, CU.cam);
  renderer.setRenderTarget(null);
  CU.fillLight.intensity = 0;
  renderer.shadowMap.autoUpdate = true;
  CU.quad.material.map = CU.rt.texture;
  CU.lastRender = now;
}
// Render the scene as it is laid out now from camera c and copy the picture into a 2D canvas at (x, y): the stills here and
// the flipbook frames of the guest part. One render target and one pixel buffer per picture size.
function cuSnap(c, ctx, x, y, w, h) {
  const k = w + 'x' + h;
  let S = CU.snaps.get(k);
  if (!S) {
    S = { rt: new THREE.WebGLRenderTarget(w, h), buf: new Uint8Array(w * h * 4) };
    S.rt.texture.encoding = THREE.sRGBEncoding;
    CU.snaps.set(k, S);
  }
  cuFill(c);
  renderer.setRenderTarget(S.rt);
  renderer.render(scene, c);
  renderer.readRenderTargetPixels(S.rt, 0, 0, w, h, S.buf);
  renderer.setRenderTarget(null);
  CU.fillLight.intensity = 0;
  const img = ctx.createImageData(w, h);
  for (let r = 0; r < h; r++) img.data.set(S.buf.subarray((h - 1 - r) * w * 4, (h - r) * w * 4), r * w * 4); // the GPU's rows run bottom-up
  ctx.putImageData(img, x, y);
}
// the still of a gesture's key moment (the `still` tier; also for lists and printed sheets): a 400 x 300 canvas, cached per
// teacher. It lays the scene out at `key`, so the live pose is recomputed from scratch in the next frame.
function closeupStill(i, g) {
  const id = TEACHER.id + '|' + i + '|' + g.id;
  if (CU.stills.has(id)) return CU.stills.get(id);
  const w = 400,
    h = 300,
    t0 = performance.now(),
    s = STEPS[i];
  if (g.trail && !CU.trails.has(i + '|' + g.id)) cuBuildTrail(i, g);
  if (g.track === 'fixed' && !CU.fixed.has(i + '|' + g.id)) cuFixedTarget(i, g);
  evalAt(s, g.key, true);
  scene.updateMatrixWorld(true);
  const target = g.track === 'fixed' ? CU.fixed.get(i + '|' + g.id).clone() : cuCentroid(g.look, new THREE.Vector3());
  cuPlaceCam(CU.stillCam, target, g.cam[0], g.cam[1], g.cam[2]);
  cuHideTrails();
  const tr = g.trail ? CU.trails.get(i + '|' + g.id) : null;
  if (tr) {
    if (g.trail.span) cuTrailShow(tr, Math.max(tr.a, g.key - g.trail.span), g.key);
    else cuTrailShow(tr, tr.a, tr.b);
  }
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  cuSnap(CU.stillCam, c.getContext('2d'), 0, 0, w, h);
  if (tr) tr.mesh.visible = false;
  poseUI.snapOnce = true;
  CU.stills.set(id, c);
  CU.stats.stills++;
  CU.stats.stillMs += performance.now() - t0;
  return c;
}
function cuShowStill(c) {
  if (CU.stillOn !== c) {
    if (!CU.stillTex) {
      CU.stillTex = new THREE.CanvasTexture(c);
      CU.stillTex.encoding = THREE.sRGBEncoding;
      CU.stillTex.generateMipmaps = false;
      CU.stillTex.minFilter = THREE.LinearFilter;
    } else {
      CU.stillTex.image = c;
      CU.stillTex.needsUpdate = true;
    }
    CU.stillOn = c;
  }
  CU.quad.material.map = CU.stillTex;
}
// draw the cached picture into the card's picture area (every frame: the main pass has just redrawn the whole canvas)
function cuDrawQuad() {
  const r = CU.pic.getBoundingClientRect(),
    cr = canvas.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return;
  renderer.getSize(_cuSize);
  const x = r.left - cr.left,
    y = _cuSize.y - (r.top - cr.top) - r.height;
  cuMask(Math.round(r.width), Math.round(r.height));
  CU.quad.material.opacity = CU.alpha;
  renderer.autoClear = false;
  renderer.setViewport(x, y, r.width, r.height);
  renderer.setScissor(x, y, r.width, r.height);
  renderer.setScissorTest(true);
  renderer.render(CU.hud, CU.hudCam);
  renderer.setScissorTest(false);
  renderer.setViewport(0, 0, _cuSize.x, _cuSize.y);
  renderer.autoClear = true;
}

// ---- placement ----
function cuRect(el) {
  if (!el || el.hidden) return null;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
}
function cuObstacles() {
  const out = [];
  for (const sel of ['.brand', '#settingsToggle', '#gesturesToggle', '.sub', '.ctrl', '#ask', '#meter', '#drink', '#guest', '#gesturesPanel']) {
    const r = cuRect(document.querySelector(sel));
    if (r) out.push(r);
  }
  return out;
}
// the main view's box around the gesture's look points, so the inset never covers the hands it shows
function cuFocusBox(g) {
  const cr = canvas.getBoundingClientRect();
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const n of g.look) {
    cuPoint(n, _cuV).project(camera);
    if (_cuV.z > 1) continue;
    const x = cr.left + ((_cuV.x + 1) / 2) * cr.width,
      y = cr.top + ((1 - _cuV.y) / 2) * cr.height;
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  if (x0 > x1) return null;
  const pad = 28;
  return { x: x0 - pad, y: y0 - pad, w: x1 - x0 + 2 * pad, h: y1 - y0 + 2 * pad };
}
const cuHit = (a, b, gap) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
function cuDesiredWidth() {
  const W = innerWidth,
    H = innerHeight;
  let w = W >= 900 ? Math.max(240, Math.min(400, 0.26 * W)) : W >= 640 ? 0.34 * W : 0.46 * W;
  if (H < 480) w = Math.min(w, 0.3 * W);
  return Math.floor(w);
}
function cuTopBound() {
  let b = 0;
  for (const sel of ['.brand', '#settingsToggle', '#gesturesToggle']) {
    const r = cuRect(document.querySelector(sel));
    if (r) b = Math.max(b, r.y + r.h);
  }
  return Math.ceil(b) + 8;
}
// try the corners (top right first; top left only while no panel lives there), shrinking the card (4:3 picture + caption)
// until it fits; too small for a readable picture -> the chip instead
function cuPlace(g) {
  const W = innerWidth,
    H = innerHeight,
    M = 16,
    gap = 8,
    top = cuTopBound(),
    obs = cuObstacles(),
    focus = cuFocusBox(g);
  if (focus) obs.push(focus);
  const corners = cuPanelOpen() ? ['tr', 'br', 'bl'] : ['tr', 'tl', 'br', 'bl'];
  const want = cuDesiredWidth(),
    heights = new Map(),
    wasHidden = CU.fig.hidden,
    st = CU.fig.style,
    widthNow = st.width;
  if (wasHidden) {
    st.visibility = 'hidden';
    CU.fig.hidden = false;
  }
  st.transition = 'none'; // measured at each width itself: mid-transition the card would still have its old width
  const heightOf = (w) => {
    if (!heights.has(w)) {
      CU.fig.style.width = w + 'px';
      heights.set(w, CU.fig.offsetHeight);
    }
    return heights.get(w);
  };
  const fits = (r) => r.x >= M - 0.5 && r.x + r.w <= W - M + 0.5 && r.y >= top - 0.5 && r.y + r.h <= H - M + 0.5 && !obs.some((o) => cuHit(r, o, gap));
  const at = (c, w, h) => ({ x: c[1] === 'r' ? W - M - w : M, y: c[0] === 't' ? top : H - M - h, w, h });
  let best = null;
  for (const c of corners) {
    for (let w = want; w >= 140; w = Math.floor(w * 0.92)) {
      const r = at(c, w, heightOf(w));
      if (!fits(r)) continue;
      if (!best || w > best.w) best = { ...r, c };
      break;
    }
    if (best && best.w >= 0.85 * want) break;
  }
  if (wasHidden) {
    CU.fig.hidden = true;
    st.visibility = '';
  } else {
    st.width = widthNow; // back to where it is, so the move to the new place is one transition from there
    void CU.fig.offsetWidth;
  }
  st.transition = '';
  if (best) {
    CU.fig.style.width = best.w + 'px';
    CU.fig.style.left = Math.round(best.x) + 'px';
    CU.fig.style.top = Math.round(best.y) + 'px';
    CU.place = { x: best.x, y: best.y, w: best.w, h: best.h, corner: best.c, chip: false };
  } else CU.place = cuPlaceChip(obs, top);
  CU.placeAt = performance.now();
  CU.needPlace = false;
}
function cuPlaceChip(obs, top) {
  const W = innerWidth,
    H = innerHeight,
    M = 16,
    wasHidden = CU.chip.hidden;
  if (wasHidden) {
    CU.chip.style.visibility = 'hidden';
    CU.chip.hidden = false;
  }
  const w = CU.chip.offsetWidth,
    h = CU.chip.offsetHeight;
  if (wasHidden) {
    CU.chip.hidden = true;
    CU.chip.style.visibility = '';
  }
  let best = null;
  for (const c of ['tr', 'tl', 'br', 'bl']) {
    const r = { x: c[1] === 'r' ? W - M - w : M, y: c[0] === 't' ? top : H - M - h, w, h };
    if (r.x >= M - 0.5 && !obs.some((o) => cuHit(r, o, 6))) {
      best = r;
      break;
    }
  }
  best = best || { x: W - M - w, y: top, w, h };
  CU.chip.style.left = Math.round(best.x) + 'px';
  CU.chip.style.top = Math.round(best.y) + 'px';
  return { ...best, chip: true };
}
// a cheap signature of what placement depends on (window, open panels, the caption box, where the hands are on screen).
// The caption box grows and shrinks with its text and with the fukusa buttons of step 3 (51-fukusa-reference).
function cuPlaceSignature() {
  const q = (v) => Math.round(v / 40);
  const panels = ['guest', 'gesturesPanel', 'drink', 'ask'].map((id) => {
    const el = document.getElementById(id);
    return el && !el.hidden ? 1 : 0;
  });
  const sub = cuRect(document.querySelector('.sub'));
  return [innerWidth, innerHeight, ...panels, document.getElementById('meter').classList.contains('on') ? 1 : 0].map(q).join(',') + (sub ? ',' + Math.round(sub.y) + ':' + Math.round(sub.h) : '');
}
function cuCurrentRect() {
  return CU.place && !CU.place.chip ? cuRect(CU.fig) : CU.place ? cuRect(CU.chip) : null;
}
let cuResizeTimer = 0;
addEventListener('resize', () => {
  clearTimeout(cuResizeTimer);
  cuResizeTimer = setTimeout(() => (CU.needPlace = true), 150);
});

// ---- the card ----
function cuSetText(g) {
  CU.title.textContent = g.title;
  CU.jp.textContent = g.jp;
  CU.ro.textContent = g.ro;
  CU.how.textContent = g.how;
  CU.chipText.textContent = g.title;
  const name = `Close-up: ${g.title}. ${g.how}` + (g.guest ? (closeupGuest ? closeupGuest.hint(g) : '') : closeupReplay ? ' Replay slowly.' : '');
  CU.pic.setAttribute('aria-label', name);
  CU.chipMain.setAttribute('aria-label', name);
}
function cuShow(g, cut) {
  const was = CU.g;
  CU.g = g;
  cuSetText(g);
  if (was && was !== g && !cuReduce.matches) {
    CU.cap.classList.remove('cu-swap');
    void CU.cap.offsetWidth; // restart the cross-fade
    CU.cap.classList.add('cu-swap');
  }
  if (!was || cut) cuCut(g);
  if (closeupGuest) closeupGuest.show(g.guest ? g : null); // a guest stage's flipbook, drawing or marks; none for a host gesture
  CU.fig.classList.toggle('cu-can-replay', !g.guest && !!closeupReplay); // the "Replay slowly" tag on the picture
  CU.needPlace = true;
  CU.renderKey = '';
  // a polite announcement, once per gesture, at most every 4 s
  const now = performance.now();
  if (CU.on && CU.said.id !== g.id && now - CU.said.at > 4000) {
    CU.live.textContent = 'Close-up: ' + g.title;
    CU.said = { id: g.id, at: now };
  }
}
function cuHide() {
  const focused = CU.fig.contains(document.activeElement) || CU.chip.contains(document.activeElement);
  CU.g = null;
  CU.mode = 'hidden';
  CU.fig.hidden = true;
  CU.chip.hidden = true;
  CU.alpha = 0;
  CU.view.ready = false;
  cuHideTrails();
  if (closeupGuest) closeupGuest.show(null);
  CU.quad.material.map = CU.blank;
  if (focused) (document.getElementById('gesturesToggle') || settingsToggle).focus({ preventScroll: true });
}
// jump the camera straight to the gesture's view (first appearance, a seek, reduced motion)
function cuCut(g) {
  const v = CU.view;
  cuGoalTarget(g, v.target);
  v.theta = g.cam[0];
  v.phi = g.cam[1];
  v.r = g.cam[2];
  v.vt = v.vp = v.vr = 0;
  v.vtarget.set(0, 0, 0);
  v.ready = true;
}
// critically damped approach (the camera glides from one gesture's view to the next in about 0.6 s; the target follows the
// hands with a time constant of about 0.25 s)
function cuDamp(x, vel, goal, T, dt) {
  const w = 2 / T,
    k = w * dt,
    e = 1 / (1 + k + 0.48 * k * k + 0.235 * k * k * k),
    ch = x - goal,
    tmp = (vel + w * ch) * dt;
  return [goal + (ch + tmp) * e, (vel - w * tmp) * e];
}
function cuGlide(g, dt) {
  const v = CU.view;
  if (!v.ready || cuReduce.matches) return cuCut(g);
  cuGoalTarget(g, _cuV);
  [v.theta, v.vt] = cuDamp(v.theta, v.vt, g.cam[0], 0.2, dt);
  [v.phi, v.vp] = cuDamp(v.phi, v.vp, g.cam[1], 0.2, dt);
  [v.r, v.vr] = cuDamp(v.r, v.vr, g.cam[2], 0.2, dt);
  for (const a of ['x', 'y', 'z']) [v.target[a], v.vtarget[a]] = cuDamp(v.target[a], v.vtarget[a], _cuV[a], 0.25, dt);
}
// show the card or the chip (`chip`: minimised or Master's view; the placement may also have fallen back to the chip)
function cuApplyMode(chip) {
  const asChip = chip || CU.place.chip;
  CU.mode = asChip ? 'chip' : 'inset';
  CU.chipExpand.hidden = !chip;
  CU.fig.hidden = asChip;
  CU.chip.hidden = !asChip;
  return asChip;
}
// show the card for now at once (not after the 0.2 s delay): the way back from a slow replay gives focus back to it
function closeupShowNow() {
  CU.due = cuDueNow();
  CU.hiddenBy = cuHiddenBy();
  if (CU.hiddenBy || !CU.due) return false;
  cuShow(CU.due, true);
  const chip = CU.minimised || (masterView && !CU.expanded);
  if (chip) {
    CU.chipExpand.hidden = false;
    CU.place = cuPlaceChip(cuObstacles(), cuTopBound());
  } else cuPlace(CU.due);
  cuApplyMode(chip);
  CU.alpha = 1;
  CU.fig.style.opacity = CU.chip.style.opacity = '1';
  return true;
}
// minimise and expand re-place at once (not on the next frame), so focus can move to the button that takes the place
CU.min.addEventListener('click', () => {
  CU.minimised = true;
  CU.expanded = false;
  if (!CU.g) return;
  CU.chipExpand.hidden = false; // measured with the expand button
  CU.place = cuPlaceChip(cuObstacles(), cuTopBound());
  cuApplyMode(true);
  CU.chipExpand.focus({ preventScroll: true });
});
CU.chipExpand.addEventListener('click', () => {
  CU.minimised = false;
  CU.expanded = true;
  if (!CU.g) return;
  CU.chipExpand.hidden = true;
  cuPlace(CU.g);
  cuApplyMode(false);
  (CU.fig.hidden ? CU.chipMain : CU.pic).focus({ preventScroll: true });
});
const cuPlay = (opener) => CU.g && !CU.g.guest && closeupReplay && closeupReplay.play(CU.g, opener);
CU.pic.addEventListener('click', () => {
  if (CU.g && CU.g.guest) closeupGuest.press();
  else cuPlay(CU.pic);
});
CU.chipMain.addEventListener('click', () => {
  if (!cuPlay(CU.chipMain)) CU.chipExpand.click(); // a guest stage (no replay) or no replay: the chip opens the picture
});

// a panel is open in the top left corner (the guest guide or the Key gestures panel)
function cuPanelOpen() {
  return !document.getElementById('guest').hidden || !document.getElementById('gesturesPanel').hidden;
}
// why nothing shows right now (null: the inset may show)
function cuHiddenBy() {
  if (!CU.on) return 'off';
  if (!intro.el.hidden) return 'intro';
  if (!settingsPanel.hidden) return 'settings';
  if (!document.getElementById('endCard').hidden) return 'end';
  if (innerWidth < 640 && cuPanelOpen()) return 'panel'; // on a phone an open panel fills the width: no free place beside it
  if (STEPS[step].interactive) return closeupGuest ? closeupGuest.hiddenBy(CU.due) : 'guest'; // the guest part follows its stages, not a timeline
  if (document.documentElement.classList.contains('bowl-view')) return 'bowl';
  if (cuReplaying()) return 'replay';
  if (CU.mainG && CU.mainG === CU.due && cam.fov === 30) return 'main'; // the main view already is this close-up
  return null;
}

// ---- the Close-up camera button: the active gesture's own camera, aspect-fitted ----
// goCam calls this for every preset; it answers only for 'close' while a gesture is on, and the main camera then follows that
// gesture and the ones after it. Where no gesture is due for a while it shows her hands and the utensils (PRESETS.close).
// It stays in Close-up until the viewer moves the camera or presses another camera button.
function closeupGoCam(name) {
  CU.mainG = null;
  CU.mainFold = false;
  CU.mainClose = name === 'close';
  if (name !== 'close' || STEPS[step].interactive) return null;
  const s = STEPS[step],
    g = cuGestureAt(step, Math.min(t, s.dur));
  if (!g) {
    // step 3 between its gestures (and "Watch avatar", which starts before the first one): the folding camera
    if (step !== 2) return null;
    CU.mainFold = true;
    return cuFoldingPreset();
  }
  CU.mainG = g;
  return cuMainPreset(g);
}
// The lower part of the main view lies under the caption, the questions and the controls. The main camera's target already
// stands in the middle of the free band above them (01-framing), so here only the distance has to suit: r grows until the
// inset's 4:3 frame fits that band (and the width).
// On a narrow screen the width fit alone would put the camera behind a wall (the room is 2.7 m square, walls at ±1.35):
// the camera stays inside, and the sides of the 4:3 frame are cropped instead (the look points are near its middle).
function cuMainPreset(g) {
  return cuFitPreset(cuGoalTarget(g, new THREE.Vector3()), g.cam[0], g.cam[1], g.cam[2], 30);
}
// The folding camera of step 3 (PRESETS.folding: the hanging cloth face-on) with the room's own lens: where the free band is
// low the camera backs away until the middle half of its picture fits (part 0.5). For the wiping (the lid, then the scoop)
// her hands go down to the tatami, so it looks a little lower and from further away.
function cuFoldingPreset() {
  const f = PRESETS.folding,
    wiping = (t > 28.8 && t < 33.4) || t > 39.3,
    target = new THREE.Vector3(...f.target);
  if (wiping) target.y -= 0.12;
  const p = cuFitPreset(target, f.theta, f.phi, f.r * (wiping ? 1.2 : 1), camera.aspect < 0.8 ? 60 : 50, 0.5);
  p.fov = null;
  return p;
}
function cuFitPreset(target, theta, phi, r0, fov, part) {
  const { top, bottom, H } = viewBand(),
    free = Math.max(bottom - top, H * 0.3), // no smaller than this for very large text: the hands would be specks
    k = (camera.aspect < 0.8 ? 1.12 : 1) * (1 + 0.22 * (RIG.S.legs || 0)), // applyCam's portrait and standing pull-back
    D = [Math.sin(phi) * Math.sin(theta), Math.cos(phi), Math.sin(phi) * Math.cos(theta)];
  let rIn = Infinity;
  if (D[0]) rIn = Math.min(rIn, (Math.sign(D[0]) * 1.25 - target.x) / D[0]);
  if (D[2] < 0) rIn = Math.min(rIn, (-1.25 - target.z) / D[2]);
  if (D[1] > 0) rIn = Math.min(rIn, (2.2 - target.y) / D[1]);
  const grow = part ? Math.max(1, (part * H) / free) : Math.max(1, H / free, 4 / 3 / camera.aspect),
    r = Math.max(r0, Math.min(r0 * grow, rIn / k));
  return { target: target.toArray(), theta, phi, r, fov };
}
for (const ev of ['pointerdown', 'wheel', 'touchstart']) canvas.addEventListener(ev, () => (CU.mainG = null, CU.mainFold = CU.mainClose = false), { passive: true });
// called from advance() (90-main) before the camera moves
function cuMainFollow() {
  if (cuReplaying()) return;
  if (CU.mainFold) {
    // the caption box grows and shrinks with its lines: the folding camera keeps its place above it
    if (step !== 2 || masterView) return void (CU.mainFold = CU.mainClose = false);
    const p = cuFoldingPreset(),
      at = cam.goal || cam;
    if (Math.abs(at.r - p.r) + Math.abs(at.target.x - p.target[0]) + Math.abs(at.target.y - p.target[1]) + Math.abs(at.target.z - p.target[2]) > 1e-4) cam.goal = { target: new THREE.Vector3(...p.target), theta: p.theta, phi: p.phi, r: p.r };
    return;
  }
  if (!CU.mainClose || STEPS[step].interactive) return void (CU.mainG = null);
  const g = cuDueNow();
  if (!g) {
    // stay where it is when the next gesture is near, so that the picture does not go out and in again
    if (!CU.mainG || cuGestureAt(step, Math.min(t, STEPS[step].dur) + 2.5)) return;
    CU.mainG = null;
    return void frameOn(PRESETS.close.see, PRESETS.close.theta, PRESETS.close.phi, { r: PRESETS.close.r });
  }
  if (cam.fov !== 30) {
    cam.fov = 30;
    resize();
  }
  cam.subject = null;
  const p = cuMainPreset(g);
  if (!cam.goal) cam.goal = { target: new THREE.Vector3(), theta: p.theta, phi: p.phi, r: p.r };
  cam.goal.target.set(...p.target);
  cam.goal.theta = p.theta;
  cam.goal.phi = p.phi;
  cam.goal.r = p.r;
  CU.mainG = g;
}

// ---- frame timing and tiers ----
function cuTierIndex(x) {
  return Math.max(0, CU_TIERS.indexOf(x));
}
function cuDecideTier() {
  const P = CU.perf;
  P.base = P.ema;
  let stored = null;
  try {
    stored = localStorage.getItem('sado.closeupTier');
  } catch (e) {}
  let tier = P.base > 50 ? 'still' : 'live-high'; // already below 20 fps without the inset: stills only
  if (CU_TIERS.includes(stored) && cuTierIndex(stored) < cuTierIndex(tier)) tier = stored; // never above what this device managed before
  CU.tier = tier;
}
function cuStepDown() {
  const i = cuTierIndex(CU.tier);
  if (i <= 0) return;
  CU.tier = CU_TIERS[i - 1];
  CU.perf.over = 0;
  CU.renderKey = '';
  try {
    localStorage.setItem('sado.closeupTier', CU.tier);
  } catch (e) {}
}
function cuPerf(now) {
  const P = CU.perf,
    dt = now - P.last;
  P.last = now;
  if (!(dt > 0) || dt > 250 || document.hidden || !intro.el.hidden || poseUI.queue.length) return; // hitches, hidden tabs, the teacher page, pose pictures
  P.ema = P.ema ? P.ema + (dt - P.ema) * 0.1 : dt;
  if (CU.forced) return;
  if (CU.tier == null) {
    if (now - CU.rendering > 300) {
      P.baseT += dt;
      P.baseN++;
    }
    if (P.baseT >= 2000) cuDecideTier();
    return;
  }
  if (CU.tier === 'still' || now - CU.rendering > 300) {
    P.over = 0;
    return;
  }
  P.withInset = P.ema;
  if (P.ema > 1.35 * P.base || P.ema > 50) P.over += dt;
  else P.over = 0;
  if (P.over > 2000) cuStepDown();
}

// With the voice on, a line is due within the next moments or is being made ready (not yet audible). A long frame just then
// would make the voice start late (its start is scheduled from the main thread), so background pictures wait; while the line
// sounds they go on. They wait at most a second and a half in a row (a voice that never starts must not stop them for good).
function cuVoiceDue(now) {
  const next = playing && (STEPS[step].lines || [])[lineIdx],
    due = voiceOn && ((TTS.busy && !TTS.talking) || (!!next && next[0] - t < 0.4));
  if (!due) CU.voiceWait = 0;
  else if (!CU.voiceWait) CU.voiceWait = now;
  return due && now - CU.voiceWait < 1500;
}

// ---- once per frame, after the main pass ----
function closeupFrame() {
  const now = performance.now(),
    dtw = CU.lastNow ? Math.min(0.25, (now - CU.lastNow) / 1000) : 0;
  CU.lastNow = now;
  cuPerf(now);
  if (CU.teacher !== TEACHER.id || CU.avatar !== AVATAR) {
    CU.teacher = TEACHER.id;
    CU.avatar = AVATAR;
    CU.stills.clear(); // a new body: the stills are of the old one
    CU.stillOn = null;
    CU.renderKey = '';
    CU.fixed.clear(); // the targets that follow her hands
    if (closeupGuest) closeupGuest.invalidate(); // the flipbooks
    if (closeupPanel) closeupPanel.invalidate(); // and the Key gestures cards
    CU.lastStep = -1; // make this step's background work again, for the new body
  }
  const s = STEPS[step],
    time = Math.min(t, s.dur),
    jumped = step !== CU.lastStep || Math.abs(time - CU.lastT) > 1;
  if (step !== CU.lastStep) {
    CU.minimised = false;
    CU.expanded = false;
    CU.jobs.length = 0;
    if (CU.lastStep >= 0) cuDropTrails();
    for (const g of s.interactive ? [] : s.gestures.filter((x) => x.core)) {
      if (g.trail) CU.jobs.push(() => CU.trails.has(step + '|' + g.id) || cuBuildTrail(step, g));
      if (g.track === 'fixed') CU.jobs.push(() => CU.fixed.has(step + '|' + g.id) || cuFixedTarget(step, g));
    }
    if (closeupGuest) CU.jobs.push(...closeupGuest.jobs(step)); // the guest part's pictures of this step's gestures, a little per frame
    if (closeupPanel) closeupPanel.stepChanged();
  }
  CU.lastStep = step;
  CU.lastT = time;
  CU.due = cuDueNow();
  CU.hiddenBy = cuHiddenBy();
  // appear 0.2 s after the window opens; stay 0.5 s after it closes (no flashes when seeking). The frame of a jump does not
  // count: the time since the last frame was spent at the old place.
  const waited = jumped ? 0 : dtw;
  if (CU.hiddenBy) {
    if (CU.g) cuHide();
    CU.dueFor = CU.goneFor = 0;
  } else if (CU.due) {
    CU.goneFor = 0;
    if (!CU.g) {
      CU.dueFor += waited;
      if (CU.dueFor >= 0.2) cuShow(CU.due, true);
    } else if (CU.due !== CU.g) cuShow(CU.due, jumped);
  } else if (CU.g) {
    CU.dueFor = 0;
    CU.goneFor += waited;
    if (CU.goneFor >= 0.5) cuHide();
  } else CU.dueFor = 0;
  const g = CU.g;
  let wantStill = null;
  if (g) {
    if (jumped) cuCut(g);
    const chip = CU.minimised || (masterView && !CU.expanded);
    // re-place on a new gesture, a resize, a panel opening or closing, or when the hands have moved under the card
    if (now - CU.placeAt > 300) {
      const sig = cuPlaceSignature() + (chip ? 'c' : 'i');
      if (sig !== CU.placeSig) CU.needPlace = true;
      else if (!chip && CU.place && !CU.place.chip) {
        const f = cuFocusBox(g),
          r = cuCurrentRect();
        if (f && r && cuHit(r, f, 0)) CU.needPlace = true;
      }
      CU.placeSig = sig;
      CU.placeAt = now;
    }
    if (CU.needPlace) {
      if (chip) {
        CU.chipExpand.hidden = false;
        CU.place = cuPlaceChip(cuObstacles(), cuTopBound());
        CU.needPlace = false;
      } else cuPlace(g);
    }
    const asChip = cuApplyMode(chip);
    CU.alpha = cuReduce.matches ? 1 : Math.min(1, CU.alpha + dtw / 0.2);
    CU.fig.style.opacity = CU.chip.style.opacity = String(CU.alpha);
    if (!asChip && g.guest) closeupGuest.frame(g, now, dtw); // the guest part: a flipbook, a drawing or the guest's own bowl
    else if (!asChip) {
      cuGlide(g, dtw);
      const tier = CU.tier || 'live';
      if (tier === 'still') {
        const c = CU.stills.get(TEACHER.id + '|' + step + '|' + g.id);
        if (c) cuShowStill(c);
        else wantStill = g;
      } else {
        cuEnsureRT(CU.place.w, CU.place.w * 0.75);
        cuRenderLive(g, now);
      }
      cuDrawQuad();
    }
  }
  // one piece of waiting work per frame, after this frame's pictures (it lays the scene out at another moment; the next
  // frame lays it out again): the still the inset is waiting for, else a card of the open Key gestures panel, else a trail,
  // a fixed target or a flipbook frame of this step. Never in the guest part (it would undo the guest's progress), not
  // during a slow replay (the replay shows every frame of the movement), and not while a line is about to be said.
  const job = s.interactive || cuReplaying() || cuVoiceDue(now) ? null : wantStill ? () => closeupStill(step, wantStill) : (closeupPanel && closeupPanel.nextJob()) || (CU.on && CU.jobs.shift());
  if (job)
    try {
      job();
    } catch (e) {
      console.error('close-up:', e);
    }
}

// debug and test hooks (__sado.closeup)
const CU_API = {
  state: () => {
    const r = cuCurrentRect(),
      v = CU.view;
    return {
      on: CU.on,
      tier: CU.tier,
      forced: CU.forced,
      software: CU.software,
      due: CU.due && CU.due.id,
      shown: CU.g && CU.g.id,
      mode: CU.mode,
      hiddenBy: CU.hiddenBy,
      minimised: CU.minimised,
      mainFold: CU.mainFold,
      rect: r,
      corner: CU.place && CU.place.corner,
      view: { theta: v.theta, phi: v.phi, r: v.r, target: v.target.toArray(), position: CU.cam.position.toArray() },
      trail: (() => {
        const tr = CU.g && CU.g.trail && CU.trails.get(step + '|' + CU.g.id);
        return tr ? { points: tr.cum.length, from: tr.a, to: tr.b, visible: tr.mesh.visible, drawn: tr.geos[1].drawRange.count } : null;
      })(),
      replay: closeupReplay ? closeupReplay.state() : null,
      guest: closeupGuest ? closeupGuest.state() : null,
      panel: closeupPanel ? closeupPanel.state() : null,
    };
  },
  stats: () => ({
    tier: CU.tier,
    renders: CU.stats.renders,
    msPerRender: CU.stats.renders ? +(CU.stats.ms / CU.stats.renders).toFixed(2) : 0,
    ratio: CU.perf.base ? +(CU.perf.withInset / CU.perf.base).toFixed(3) : null,
    baselineMs: +CU.perf.base.toFixed(2),
    stills: CU.stats.stills,
    msPerStill: CU.stats.stills ? +(CU.stats.stillMs / CU.stats.stills).toFixed(2) : 0,
    rt: CU.rt ? [CU.rtW, CU.rtH, CU.rtMS ? 'msaa' : 'plain'] : null,
    minGap: CU.stats.minGap === Infinity ? null : +CU.stats.minGap.toFixed(1), // the shortest time between two live renders (ms)
    bodyHidden: CU.stats.bodyHidden, // live renders made while her head was hidden (Master's view): must stay 0
    guestRenders: CU.stats.guestRenders,
    evalInGuest: CU.stats.evalInGuest, // scene evaluations at other moments during the guest part: must stay 0
  }),
  gestures: (i) => ((STEPS[i] && STEPS[i].gestures) || []).map((g) => ({ ...g, step: i })),
  play: (id) => {
    const g = (STEPS[step].gestures || []).find((x) => x.id === id) || (CU.g && !CU.g.guest ? CU.g : null);
    return closeupReplay && g ? closeupReplay.play(g) : false;
  },
  stop: () => (closeupReplay ? closeupReplay.stop() : false),
  setTier: (x) => {
    if (x != null && !CU_TIERS.includes(x)) return false;
    CU.forced = x;
    if (x) CU.tier = x;
    CU.renderKey = '';
    return true;
  },
  setOn: (on) => closeupSetOn(on, false),
  // a gesture's still as a data URL (PNG, or type 'image/jpeg' for the printed sheet); not during the guest part
  still: (i, id, type) => {
    const g = ((STEPS[i] && STEPS[i].gestures) || []).find((x) => x.id === id);
    return g && !STEPS[step].interactive ? closeupStill(i, g).toDataURL(type || 'image/png', 0.9) : null;
  },
  // for the browser checks (tools/closeup-test.js --browser): the scene, a look point's world position, the inset's target and
  // the main view's box around a gesture's look points
  scene: () => scene,
  point: (name) => cuPoint(name, new THREE.Vector3()).toArray(),
  target: (id) => {
    const g = (STEPS[step].gestures || []).find((x) => x.id === id);
    return g ? cuGoalTarget(g, new THREE.Vector3()).toArray() : null;
  },
  focusBox: (id) => {
    const g = (STEPS[step].gestures || []).find((x) => x.id === id) || CU.g;
    return g ? cuFocusBox(g) : null;
  },
  // the guest part's stage cards with their pictures, as data (the printed sheet): {id, title, jp, ro, how, img | svg}
  guestStages: (type) =>
    (closeupGuest ? closeupGuest.cards() : []).map(({ g, picture }) => ({ id: g.id, title: g.title, jp: g.jp, ro: g.ro, how: g.how, img: picture && picture.toDataURL ? picture.toDataURL(type || 'image/png', 0.9) : null, svg: (picture && picture.svg) || null })),
};
