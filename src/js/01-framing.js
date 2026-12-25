// ---------- framing: the action stands in the free part of the picture ----------
// The caption box, the questions and the buttons cover the lower part of the canvas (35 to 45 % of a laptop screen, more on a
// phone on its side). So the main camera does not centre its subject in the canvas but in the free band between the header and
// the panels: the centre of projection moves there (camera.setViewOffset, in applyCam), for every view, also while the learner
// drags and zooms. Tapping and whisking use the same camera, so they still hit what is seen.
//
// A view that has a subject also fits it into that band: frameOn(points, theta, phi, {r}) takes the points that have to be
// seen and works out the camera's target and distance, no nearer than r[0] and no further than r[1]. Where even r[1] is not
// far enough the lower points win (hands and utensils are low, a head may leave the band into the header's gap). When the band
// changes (a longer caption, an opened answer, a turned phone) the view is worked out again, until the learner takes the
// camera (drag, wheel, pinch) or other code sets cam.goal itself.
//
//   frameOn(points, theta, phi, { r: [nearest, furthest], fov, pad, cut })
//     points     [x, y, z] in metres in stage coordinates (the ones of O.bowl.position and the choreography; the stage is
//                mirrored in x), or a function returning such a list: it is then asked again every frame, to follow something
//     theta, phi the camera's direction from the subject, in world space like cam.theta and cam.phi: theta 0 = from the
//                guest's seat, + = from the viewer's right; phi 0 = from above, π/2 = level
//     r          distances in metres from the target; fov: another lens (degrees; default the room's own)
//     pad        the part of the band kept free on each side (default 0.04)
//     cut        true: jump there instead of gliding
//   frameFrom(eye, points, { fov: [narrowest, widest], back, pad, cut })
//     the same from a given place: the camera stands at `eye` (stage coordinates, or a function: eyes that move), looks at the
//     points and chooses the lens (degrees) that puts them into the band; if even the widest is too narrow it steps back up to
//     `back` metres (default 0.3). For someone who sits facing the host (-z)
//   viewBand()   the band as the camera uses it now: { top, bottom, H } in CSS pixels
const VIEW = {
  top: 0,
  bottom: 1,
  H: 0, // the canvas height the band was measured for (0: not measured yet)
  y: 0.5, // where the camera's target stands on the canvas, 0 top to 1 bottom (eased)
  fov: 50, // the lens now (eased towards cam.lens)
  lens: 1, // Master's view cannot step back out of her head: its lens widens instead (eased)
  read: 0, // seconds since the band was last measured
  wait: 0, // how long the panels have been lower than the band
  slow: 0, // seconds left of a gentler glide: a panel moved the picture, not a button
  done: null, // the goal frameOn made last
};
const VIEW_HOLD = 6; // seconds: a caption that got shorter gives its room back only when it stays short, so the picture does not bob from line to line
const viewReduce = window.matchMedia ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

// the free band, measured now
function freeBand() {
  const c = canvas.getBoundingClientRect(),
    H = c.height || innerHeight,
    W = c.width || innerWidth;
  let top = 0,
    bottom = H;
  for (const sel of ['.brand', '#gesturesToggle', '#settingsToggle']) {
    const el = document.querySelector(sel),
      r = el && el.getBoundingClientRect();
    // the empty middle of a wide header is free as well: the subject stands in the middle of the picture
    if (r && r.width && r.right > W * 0.3 && r.left < W * 0.7) top = Math.max(top, r.bottom - c.top);
  }
  const box = document.getElementById('bottom'),
    edge = box.getBoundingClientRect().top; // a pile of panels too high for the screen scrolls inside this
  for (const el of box.children) {
    const r = el.getBoundingClientRect();
    if (r.width && r.height) bottom = Math.min(bottom, Math.max(edge, r.top) - c.top);
  }
  top = Math.ceil(top) + 8;
  return { top, bottom: Math.max(bottom - 8, top + H * 0.18), H }; // large text on a phone leaves about a fifth
}
const viewBand = () => (VIEW.H ? { top: VIEW.top, bottom: VIEW.bottom, H: VIEW.H } : freeBand());
// measure the band; true when the camera has something to do. A band that gets smaller counts at once, a larger one after a while.
function viewMeasure(dt, now) {
  const b = freeBand();
  VIEW.read = 0;
  if (b.H === VIEW.H && b.top === VIEW.top && Math.abs(b.bottom - VIEW.bottom) < 1) {
    VIEW.wait = 0;
    return false;
  }
  if (!now && b.H === VIEW.H && b.bottom > VIEW.bottom && (VIEW.wait += dt) < VIEW_HOLD) return false;
  VIEW.wait = 0;
  Object.assign(VIEW, b);
  return true;
}

function frameOn(points, theta, phi, { r = [0.3, 3], fov = null, pad = 0.04, cut = false } = {}) {
  if (cam.fov !== fov) {
    cam.fov = fov;
    resize();
  }
  cam.subject = { points, theta, phi, r, pad };
  viewMeasure(0, true);
  VIEW.slow = 0;
  viewSolve();
  if (cut || viewReduce.matches) viewCut();
}
function frameFrom(eye, points, { fov = [30, 60], back = 0.3, pad = 0.04, cut = false } = {}) {
  cam.subject = { points, eye, lens: fov, back, pad };
  viewMeasure(0, true);
  VIEW.slow = 0;
  viewSolve();
  if (cut || viewReduce.matches) viewCut();
}
// a view from a fixed place: the direction, the distance and the lens for viewFit
function viewFrom(s, pts) {
  const lo = [Infinity, Infinity, Infinity],
    hi = [-Infinity, -Infinity, -Infinity];
  for (const p of pts)
    for (let i = 0; i < 3; i++) {
      lo[i] = Math.min(lo[i], p[i]);
      hi[i] = Math.max(hi[i], p[i]);
    }
  s.at = typeof s.eye === 'function' ? s.eye() : s.eye;
  const [dx, dy, dz] = s.at.map((e, i) => e - (lo[i] + hi[i]) / 2),
    d = Math.hypot(dx, dy, dz) / (camera.aspect < 0.8 ? 1.12 : 1);
  // the head turns only half way to something at the side (a steep view would lie down with it), and it never looks straight
  // down, where the picture would spin
  const z = Math.max(dz, 0.2 * dy),
    theta = Math.atan2(dx * MX, z) / 2,
    phi = Math.acos(dy / Math.hypot(dx, dy, z));
  const view = (r) => ({ points: pts, theta, phi, r, pad: s.pad });
  let [a, b] = s.lens;
  const fits = (lens) => ((cam.lens = lens), viewFit(view([d, d])).fits);
  if (fits(a)) b = a;
  else if (fits(b))
    for (let k = 0; k < 10; k++) {
      const m = (a + b) / 2;
      if (fits(m)) b = m;
      else a = m;
    }
  cam.fov = cam.lens = b; // (resize keeps cam.fov)
  return view([d, d + s.back]);
}
// the target and the distance that put the subject's points into the band (a goal for the camera)
function viewFit(subject) {
  const pts = typeof subject.points === 'function' ? subject.points() : subject.points,
    { theta, phi, r: [near, far], pad } = subject.eye ? viewFrom(subject, pts) : subject,
    portrait = camera.aspect < 0.8 ? 1.12 : 1, // applyCam's own step back on an upright phone
    tan = Math.tan((cam.lens / 2) * (Math.PI / 180)),
    { top, bottom, H } = viewBand(),
    halfV = ((bottom - top) / H) * tan * (1 - 2 * pad),
    halfW = camera.aspect * tan * 0.94,
    st = Math.sin(theta),
    ct = Math.cos(theta),
    sp = Math.sin(phi),
    cp = Math.cos(phi),
    // each point along the picture's right, its up and towards the camera
    P = pts.map(([sx, y, z]) => {
      const x = sx * MX;
      return [x * ct - z * st, -cp * st * x + sp * y - cp * ct * z, sp * st * x + cp * y + sp * ct * z];
    }),
    depth = P.reduce((s, q) => s + q[2], 0) / P.length;
  let a = 0,
    b = 0,
    tall = 0;
  // centre the points at distance d; returns whether they fit (a point almost at the lens does not)
  const at = (d) => {
    if (P.some((q) => d + depth - q[2] < d * 0.25)) return false;
    let wide = 0;
    for (let k = 0; k < 8; k++) {
      let l = null,
        r = null,
        lo = null,
        hi = null;
      for (const [px, py, pz] of P) {
        const q = d + depth - pz,
          p = { x: (px - a) / q, y: (py - b) / q, q };
        if (!l || p.x < l.x) l = p;
        if (!r || p.x > r.x) r = p;
        if (!lo || p.y < lo.y) lo = p;
        if (!hi || p.y > hi.y) hi = p;
      }
      wide = (r.x - l.x) / 2;
      tall = (hi.y - lo.y) / 2;
      a += (l.x + r.x) / (1 / l.q + 1 / r.q);
      b += (lo.y + hi.y) / (1 / lo.q + 1 / hi.q);
    }
    return tall <= halfV && wide <= halfW;
  };
  let d0 = near * portrait,
    d1 = far * portrait;
  if (at(d0)) d1 = d0;
  else if (at(d1))
    for (let k = 0; k < 24; k++) {
      const m = (d0 + d1) / 2;
      if (at(m)) d1 = m;
      else d0 = m;
    }
  const fits = at(d1);
  if (tall > halfV) {
    // not all of it fits: the lowest point stands just above the panels
    b = Infinity;
    for (const [, py, pz] of P) b = Math.min(b, py + halfV * (d1 + depth - pz));
  }
  // back from right / up / towards the camera to the world
  return {
    target: new THREE.Vector3(a * ct - b * cp * st + depth * sp * st, b * sp + depth * cp, -a * st - b * cp * ct + depth * sp * ct),
    theta,
    phi,
    r: d1 / portrait,
    fits,
  };
}
function viewSolve() {
  VIEW.done = cam.goal = viewFit(cam.subject);
}
function viewCut() {
  const g = cam.goal;
  if (g) {
    cam.target.copy(g.target);
    cam.theta = g.theta;
    cam.phi = g.phi;
    cam.r = g.r;
    cam.goal = null;
  }
  VIEW.y = (VIEW.top + VIEW.bottom) / 2 / VIEW.H;
  VIEW.lens = viewLens();
  VIEW.fov = cam.lens;
}
// Master's view: about 60 % of the height of a 60° picture has to be seen in the band
const viewLens = () => (masterView ? Math.max(1, Math.min(1.3, (0.6 * VIEW.H) / (VIEW.bottom - VIEW.top))) : 1);
// once per tick, before the camera moves
function viewTick(dt) {
  if (cam.subject && cam.goal && cam.goal !== VIEW.done) cam.subject = null; // other code took the camera
  let changed = false;
  const first = !VIEW.H;
  VIEW.slow = Math.max(0, VIEW.slow - dt);
  if (first || (VIEW.read += dt) >= 0.1) {
    changed = viewMeasure(VIEW.read, first);
    if (changed) VIEW.slow = 1.5;
  }
  const moved = cam.subject && typeof cam.subject.eye === 'function' && cam.subject.eye().some((e, i) => Math.abs(e - cam.subject.at[i]) > 0.001);
  if (cam.subject && (changed || moved || typeof cam.subject.points === 'function')) viewSolve();
  if (first || ((changed || moved) && viewReduce.matches)) return viewCut(); // a new window size, or reduced motion: no gliding
  const k = 1 - Math.pow(VIEW.slow ? 0.06 : 0.001, dt);
  VIEW.y += ((VIEW.top + VIEW.bottom) / 2 / VIEW.H - VIEW.y) * k;
  VIEW.lens += (viewLens() - VIEW.lens) * k;
  VIEW.fov += (cam.lens - VIEW.fov) * k;
}
// the learner takes the camera: it stays where it is, and only its middle keeps to the band
function viewFree() {
  cam.goal = null;
  cam.subject = null;
}
// the projection for this frame (applyCam, after the camera stands where it should)
function viewApply() {
  const w = canvas.clientWidth,
    h = canvas.clientHeight;
  camera.fov = (360 / Math.PI) * Math.atan(Math.tan((VIEW.fov * Math.PI) / 360) * VIEW.lens);
  if (w && h) camera.setViewOffset(w, h, 0, (0.5 - VIEW.y) * h, w, h);
  else camera.updateProjectionMatrix();
}
