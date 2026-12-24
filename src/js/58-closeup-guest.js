// ---------- the guest part's close-ups (step 9, "Your turn") ----------
// The guest has no body and no hands, and this step has no timeline, so its close-ups follow the guest stages instead
// (GUEST_CLOSEUPS in 40-choreography.js, keyed by the PHASES and DRINK stages of 70-guest.js). A stage's card shows while its
// prompt is up, until its button is pressed, and holds one of:
//   flipbook – 12 small frames of the host's own demonstration of the gesture, looped at 6 frames a second ("As Shizue-sensei
//              did it"); with reduced motion only the key frame shows until the picture is pressed;
//   live     – the guest's own bowl from the guest's eye, with a clockwise arrow and the front mark where the stage needs them
//              (only read from the scene, never changed: the mark is lit for the close-up's own render only);
//   diagram  – a drawing, where nothing in the scene shows the gesture (wiping the rim: the guest has no 3D hands).
// Making a flipbook lays the scene out at other moments, which would undo the guest's progress, so flipbooks are never made
// during the guest part: they are made in the background while their own step plays (one frame per frame), and whatever is
// still missing just before the guest part starts. The bowl view ("Look into bowl", on while drinking) already is a close-up
// of the bowl, so there the live view gives way and only flipbooks and drawings show.
const CUG = {
  flip: document.getElementById('closeupFlip'),
  flipCap: document.getElementById('closeupFlipCap'),
  svg: document.getElementById('closeupSvg'),
  front: document.getElementById('closeupFront'),
  W: 240, // one flipbook frame (the card shows it at 240–400 px)
  H: 180,
  N: 12, // frames per flipbook, spread evenly over the gesture's window
  FPS: 6,
  books: new Map(), // teacher|gesture|view -> { g, i, view, sheet (4 x 3 frames), have: Set of frame numbers, key }
  rt: null,
  buf: null,
  cam: new THREE.PerspectiveCamera(30, 4 / 3, 0.02, 6),
  G: [], // one card per guest stage
  view: null, // what the card shows now: 'flip' | 'live' | 'svg' | 'nopic'
  book: null, // the flipbook on show
  playing: true,
  ft: 0,
  frame: -1,
  still: 0, // the frame shown while the flipbook does not play
  mark: null, // the bowl's front mark (lit in the close-up render)
  renderKey: '',
};
CUG.G = GUEST_CLOSEUPS.map((c) => ({
  id: c.phase != null ? 'P' + c.phase : 'D' + c.drink,
  guest: c,
  core: true,
  title: c.title,
  jp: c.jp,
  ro: c.ro,
  how: c.how,
  look: (c.content && c.content.look) || ['bowl'],
  cam: (c.content && c.content.cam) || [0, 0.5, 0.45],
}));
// every flipbook the guest stages use, once (G7b serves three stages)
const CUG_SPECS = (() => {
  const out = [],
    seen = new Set();
  const add = (id, view = '') => {
    if (!seen.has(id + '|' + view)) out.push({ id, view });
    seen.add(id + '|' + view);
  };
  for (const c of GUEST_CLOSEUPS) {
    const ct = c.content || {};
    if (ct.type === 'flipbook') add(ct.of, ct.view);
    if (ct.flipbook) add(ct.flipbook);
  }
  return out;
})();
function cuGestureById(id) {
  for (let i = 0; i < STEPS.length; i++) {
    const g = (STEPS[i].gestures || []).find((x) => x.id === id);
    if (g) return { g, i };
  }
  return null;
}
{
  // the bowl's front mark: its own material, so lighting it for the close-up leaves the clay of the other utensils alone
  CUG.mark = O.bowl.children.find((c) => c.isMesh && c.geometry.type === 'BoxGeometry' && Math.abs(c.geometry.parameters.width - 0.022) < 1e-6) || null;
  if (CUG.mark) CUG.mark.material = CUG.mark.material.clone();
}

// ---- flipbooks ----
const cuFlipTime = (g, n) => g.t0 + ((g.t1 - g.t0) * n) / (CUG.N - 1);
function cuBook(spec, make) {
  const k = TEACHER.id + '|' + spec.id + '|' + (spec.view || '');
  let b = CUG.books.get(k);
  if (!b && make) {
    const f = cuGestureById(spec.id);
    if (!f) return null;
    const sheet = document.createElement('canvas');
    sheet.width = CUG.W * 4;
    sheet.height = CUG.H * 3;
    let key = 0;
    for (let n = 1; n < CUG.N; n++) if (Math.abs(cuFlipTime(f.g, n) - f.g.key) < Math.abs(cuFlipTime(f.g, key) - f.g.key)) key = n;
    b = { g: f.g, i: f.i, view: spec.view || '', sheet, have: new Set(), key };
    CUG.books.set(k, b);
  }
  return b || null;
}
const cuBookReady = (b) => !!b && b.have.size === CUG.N;
// one frame: the scene at that moment of the host's step, from the gesture's camera (or its alt view)
function cuFlipRender(b, n) {
  if (!b || b.have.has(n)) return;
  const { g, i } = b,
    W = CUG.W,
    H = CUG.H;
  if (!CUG.rt) {
    CUG.rt = new THREE.WebGLRenderTarget(W, H);
    CUG.rt.texture.encoding = THREE.sRGBEncoding;
    CUG.buf = new Uint8Array(W * H * 4);
  }
  const alt = b.view === 'alt' && g.alt;
  if (g.track === 'fixed' && !alt && !CU.fixed.has(i + '|' + g.id)) cuFixedTarget(i, g);
  evalAt(STEPS[i], cuFlipTime(g, n), true);
  scene.updateMatrixWorld(true);
  const [th, ph, r] = alt || g.cam,
    o = (alt && alt[3]) || {},
    target = g.track === 'fixed' && !alt ? CU.fixed.get(i + '|' + g.id).clone() : cuCentroid(g.look, new THREE.Vector3());
  target.y += o.dy || 0;
  CUG.cam.fov = o.fov || 30;
  CUG.cam.updateProjectionMatrix();
  cuPlaceCam(CUG.cam, target, th, ph, r);
  cuHideTrails();
  cuFill(CUG.cam);
  renderer.setRenderTarget(CUG.rt);
  renderer.render(scene, CUG.cam);
  renderer.readRenderTargetPixels(CUG.rt, 0, 0, W, H, CUG.buf);
  renderer.setRenderTarget(null);
  CU.fillLight.intensity = 0;
  poseUI.snapOnce = true; // the live pose is recomputed from scratch in the next frame
  const ctx = b.sheet.getContext('2d'),
    img = ctx.createImageData(W, H);
  for (let y = 0; y < H; y++) img.data.set(CUG.buf.subarray((H - 1 - y) * W * 4, (H - y) * W * 4), y * W * 4); // the GPU's rows run bottom-up
  ctx.putImageData(img, (n % 4) * W, Math.floor(n / 4) * H);
  b.have.add(n);
}
// background work for step i (56-closeups runs one job per frame): the frames of the flipbooks of this step's gestures
function cuFlipJobs(i) {
  const jobs = [];
  for (const spec of CUG_SPECS) {
    const f = cuGestureById(spec.id);
    if (!f || f.i !== i) continue;
    for (let n = 0; n < CUG.N; n++)
      jobs.push(() => {
        if (step === i && !STEPS[step].interactive) cuFlipRender(cuBook(spec, true), n);
      });
  }
  return jobs;
}
// loadStep calls this just before a step starts: before the guest part, whatever flipbook is still missing is made now,
// while the scene may still be laid out freely (the guest part then starts from its own clean state)
function closeupBeforeStep(i) {
  if (!STEPS[i] || !STEPS[i].interactive || STEPS[step].interactive || !CU.on) return;
  for (const spec of CUG_SPECS) {
    const b = cuBook(spec, true);
    for (let n = 0; n < CUG.N; n++) cuFlipRender(b, n);
  }
}
function cuGuestInvalidate() {
  CUG.books.clear();
  CUG.book = null;
  CUG.renderKey = '';
}
// the key frame of a stage's flipbook as a small canvas (the Key gestures cards of the guest part)
function cuGuestThumb(g) {
  const ct = g.guest.content,
    id = ct.type === 'flipbook' ? ct.of : ct.flipbook;
  const b = id && cuBook({ id, view: ct.type === 'flipbook' ? ct.view : '' }, false);
  if (!cuBookReady(b)) return null;
  if (!b.thumb) {
    b.thumb = document.createElement('canvas');
    b.thumb.width = CUG.W;
    b.thumb.height = CUG.H;
    b.thumb.getContext('2d').drawImage(b.sheet, (b.key % 4) * CUG.W, Math.floor(b.key / 4) * CUG.H, CUG.W, CUG.H, 0, 0, CUG.W, CUG.H);
  }
  return b.thumb;
}
function cuFlipSheet(id, view) {
  const b = cuBook({ id, view: view || '' }, false);
  return cuBookReady(b) ? b.sheet.toDataURL('image/png') : null;
}

// ---- the stage on show ----
function cuGuestDue() {
  let st = null;
  if (seqI >= 0) st = CUG.G.find((x) => x.guest.drink === seqI);
  else if (phase >= 0 && !busy && !(phase === 2 && game.done)) st = CUG.G.find((x) => x.guest.phase === phase);
  return st && st.guest.content.type !== 'none' ? st : null;
}
// what a stage's card can show now; null: nothing (a live view in the bowl view, where the main view already is the close-up)
function cuGuestView(g) {
  const ct = g.guest.content;
  if (ct.type === 'diagram') return 'svg';
  if (ct.type === 'flipbook') return cuBookReady(cuBook({ id: ct.of, view: ct.view }, false)) ? 'flip' : 'nopic';
  if (ct.type === 'live') {
    if (!document.documentElement.classList.contains('bowl-view')) return 'live';
    return ct.flipbook && cuBookReady(cuBook({ id: ct.flipbook }, false)) ? 'flip' : null;
  }
  return null;
}
function cuGuestHiddenBy() {
  return CU.due && cuGuestView(CU.due) === null ? 'bowl' : null;
}
function cuGuestAction(g) {
  return CUG.view === 'flip' ? ' Press to play or pause the pictures.' : '';
}
// set up the picture area for a stage (null: back to a host gesture's plain picture area)
function cuGuestSetup(g) {
  CUG.view = null;
  CUG.book = null;
  CUG.renderKey = '';
  CUG.frame = -1;
  CUG.ft = 0;
  CUG.playing = !cuReduce.matches; // reduced motion: the key frame, until the picture is pressed
  CUG.flip.hidden = CUG.flipCap.hidden = CUG.svg.hidden = CUG.front.hidden = true;
  CUG.flip.classList.remove('mini');
  CUG.flipCap.classList.remove('mini');
  CUG.svg.textContent = '';
  CU.fig.classList.remove('cu-paper', 'cu-nopic');
  if (g && g.guest) cuGuestApply(g);
}
function cuGuestApply(g) {
  const ct = g.guest.content,
    view = cuGuestView(g),
    playing = CUG.playing;
  cuGuestSetup(null);
  CUG.playing = playing;
  CUG.view = view;
  const caption = (ct.type === 'flipbook' && g.guest.caption) || 'As {teacher} did it';
  const showFlip = (id, v, mini) => {
    CUG.book = cuBook({ id, view: v }, false);
    CUG.still = CUG.book.key;
    CUG.flip.hidden = CUG.flipCap.hidden = false;
    CUG.flip.classList.toggle('mini', mini);
    CUG.flipCap.classList.toggle('mini', mini);
    CUG.flipCap.textContent = caption.replace('{teacher}', TEACHER.name);
  };
  if (view === 'flip') showFlip(ct.type === 'flipbook' ? ct.of : ct.flipbook, ct.type === 'flipbook' ? ct.view || '' : '', false);
  else if (view === 'live') {
    CUG.front.hidden = ct.highlight !== 'front';
    if (ct.arrow) {
      CUG.svg.innerHTML = CUG_ARROW;
      CUG.svg.hidden = false;
    }
    if (ct.flipbook && cuBookReady(cuBook({ id: ct.flipbook }, false))) showFlip(ct.flipbook, '', true);
  } else if (view === 'svg') {
    CUG.svg.innerHTML = cuDiagram(ct.svg);
    CUG.svg.hidden = false;
    CU.fig.classList.add('cu-paper');
  } else if (view === 'nopic') CU.fig.classList.add('cu-nopic'); // its flipbook was not made (close-ups were off): the text only
  cuSetText(g);
}
// every frame while a stage's card is open as a card (56-closeups)
function cuGuestRender(g, now, dtw) {
  const view = cuGuestView(g);
  if (view !== CUG.view) {
    cuGuestApply(g); // the bowl view was switched, or a flipbook has become ready
    CU.needPlace = true;
  }
  if (CUG.book && !CUG.flip.hidden) cuFlipTick(g, dtw);
  if (CUG.view === 'live') {
    cuGuestLive(g, now);
    cuDrawQuad();
  }
}
function cuFlipTick(g, dtw) {
  const b = CUG.book,
    N = CUG.N;
  let n = CUG.still;
  if (CUG.playing) {
    CUG.ft += dtw;
    n = Math.floor(CUG.ft * CUG.FPS) % N;
    if (g.guest.content.reverse) n = N - 1 - n;
  }
  if (n === CUG.frame) return;
  CUG.frame = n;
  const ctx = CUG.flip.getContext('2d');
  ctx.drawImage(b.sheet, (n % 4) * CUG.W, Math.floor(n / 4) * CUG.H, CUG.W, CUG.H, 0, 0, CUG.W, CUG.H);
}
// the picture: play or pause the flipbook
function cuGuestToggle() {
  if (!CUG.book || CUG.flip.hidden) return;
  CUG.playing = !CUG.playing;
  if (!CUG.playing) CUG.still = Math.max(0, CUG.frame);
  else {
    const rev = CU.g && CU.g.guest.content.reverse;
    CUG.ft = ((rev ? CUG.N - 1 - CUG.still : CUG.still) + 0.5) / CUG.FPS; // go on from the frame on show
  }
}
// the guest's own bowl, as it is now (a still once it has come to rest where the stage asks for one, or on the still tier)
function cuGuestLive(g, now) {
  const ct = g.guest.content,
    v = CU.view;
  cuCentroid(g.look, v.target);
  v.target.y += 0.04; // the middle of the bowl rather than its foot, so the bowl stands in the middle of the picture
  [v.theta, v.phi, v.r] = ct.cam;
  v.ready = true;
  cuEnsureRT(CU.place.w, CU.place.w * 0.75);
  const settled = poseT >= 1,
    once = !!ct.still || (CU.tier || 'live') === 'still',
    p = O.bowl.position,
    key = [seqI, settled ? 1 : 0, p.x.toFixed(4), p.y.toFixed(4), p.z.toFixed(4), O.bowl.rotation.x.toFixed(4), O.bowl.rotation.y.toFixed(4), (O.tea.userData.fill || 0).toFixed(3), CU.rtW, TEACHER.id].join('|'),
    have = CU.quad.material.map === CU.rt.texture;
  if ((key === CUG.renderKey && have) || (once && !settled)) return;
  if (!once && now - CU.lastRender < (CU.tier === 'live-high' ? 50 : 83)) return;
  cuPlaceCam(CU.cam, v.target, v.theta, v.phi, v.r);
  const mark = ct.highlight === 'front' && CUG.mark;
  if (mark) {
    mark.material.emissive.setHex(0xffb020);
    mark.material.emissiveIntensity = 0.8;
  }
  renderer.shadowMap.autoUpdate = false; // the main pass has just drawn this frame's shadow map
  cuFill(CU.cam);
  renderer.setRenderTarget(CU.rt);
  renderer.render(scene, CU.cam);
  renderer.setRenderTarget(null);
  CU.fillLight.intensity = 0;
  renderer.shadowMap.autoUpdate = true;
  if (mark) mark.material.emissive.setHex(0);
  CU.quad.material.map = CU.rt.texture;
  CUG.renderKey = key;
  CU.lastRender = now;
  CU.stats.guestRenders++;
  cuGuestMarks(ct);
}
// the ring round the front mark and the arrow round the bowl, placed where the close-up camera sees them
function cuGuestMarks(ct) {
  const pv = new THREE.Vector3(),
    at = (x, y, z) => {
      O.bowl.localToWorld(pv.set(x, y, z));
      return pv.project(CU.cam).clone();
    };
  if (ct.highlight === 'front' && CUG.mark) {
    const m = at(0, 0.055, -0.064),
      out = at(0, 0.055, -0.2), // a point further out along the mark's facing
      facing = out.z < m.z; // the mark faces the camera: the outward point is nearer
    const show = facing && Math.abs(m.x) < 0.95 && Math.abs(m.y) < 0.95;
    CUG.front.hidden = !show;
    if (show) {
      CUG.front.style.left = ((m.x + 1) * 50).toFixed(2) + '%';
      CUG.front.style.top = ((1 - m.y) * 50).toFixed(2) + '%';
    }
  }
  if (ct.arrow) {
    const c = at(0, 0.06, 0),
      e = at(0.095, 0.06, 0),
      path = CUG.svg.querySelector('path.cw');
    if (path) {
      const cx = (c.x + 1) * 200,
        cy = (1 - c.y) * 150,
        rx = Math.max(40, Math.hypot((e.x - c.x) * 200, (e.y - c.y) * 150)),
        ry = rx * Math.cos(ct.cam[1]),
        a0 = (150 * Math.PI) / 180,
        a1 = a0 + (210 * Math.PI) / 180; // clockwise on the screen = clockwise from above (the camera looks down from the guest)
      const P = (a) => `${(cx + rx * Math.cos(a)).toFixed(1)} ${(cy + ry * Math.sin(a)).toFixed(1)}`;
      path.setAttribute('d', `M ${P(a0)} A ${rx.toFixed(1)} ${ry.toFixed(1)} 0 1 1 ${P(a1)}`);
    }
  }
}
function cuGuestState() {
  if (!STEPS[step].interactive) return null;
  const g = CU.g && CU.g.guest ? CU.g : null;
  return {
    stage: g ? g.id : null,
    due: CU.due ? CU.due.id : null,
    view: g ? CUG.view : null,
    book: CUG.book ? CUG.book.g.id + (CUG.book.view ? '-' + CUG.book.view : '') : null,
    mini: CUG.flip.classList.contains('mini'),
    frame: CUG.frame,
    playing: CUG.playing,
    caption: CUG.flipCap.hidden ? '' : CUG.flipCap.textContent,
    arrow: !CUG.svg.hidden && !!CUG.svg.querySelector('path.cw'),
    diagram: !CUG.svg.hidden && !!CUG.svg.querySelector('.cu-diagram'),
    front: !CUG.front.hidden,
    ready: CUG_SPECS.filter((sp) => cuBookReady(cuBook(sp, false))).map((sp) => sp.id + (sp.view ? '-' + sp.view : '')),
  };
}

// ---- drawings ----
const CUG_ARROW =
  '<svg viewBox="0 0 400 300" preserveAspectRatio="none" aria-hidden="true"><defs><marker id="cuArrowHead" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#ffd23f" stroke="#3a2a10" stroke-width="1"/></marker></defs>' +
  '<path class="cw" d="M 97 188 A 110 94 0 1 1 283 222" fill="none" stroke="#ffd23f" stroke-width="5" stroke-linecap="round" marker-end="url(#cuArrowHead)" style="filter:drop-shadow(0 0 1.5px #3a2a10)"/>' +
  '<text x="200" y="26" text-anchor="middle" font-family="Inter,system-ui,sans-serif" font-size="17" font-weight="700" fill="#fff" stroke="#3a2a10" stroke-width="3" paint-order="stroke">clockwise</text></svg>';
// wiping the rim (DRINK 4), two frames side by side: 1 the thumb and index finger wipe where the lips touched; 2 the fingers
// are wiped on the kaishi
let cuDiaN = 0; // each copy of the drawing gets its own marker id (the inset and a card may show it at once)
function cuDiagram(name) {
  if (name !== 'wipe-rim') return '';
  const id = 'cuDiaHead' + ++cuDiaN,
    ink = '#3b3226',
    skin = '#e8bf9c',
    skinLine = '#9a6b4a',
    // a hand: palm [x, y, rx, ry, rotation] and fingers [x1, y1, x2, y2, width], outlines first so they merge into one shape
    hand = (palm, fingers) =>
      `<ellipse cx="${palm[0]}" cy="${palm[1]}" rx="${palm[2] + 2}" ry="${palm[3] + 2}" transform="rotate(${palm[4]} ${palm[0]} ${palm[1]})" fill="${skinLine}"/>` +
      fingers.map((f) => `<line x1="${f[0]}" y1="${f[1]}" x2="${f[2]}" y2="${f[3]}" stroke="${skinLine}" stroke-width="${f[4] + 4}" stroke-linecap="round"/>`).join('') +
      `<ellipse cx="${palm[0]}" cy="${palm[1]}" rx="${palm[2]}" ry="${palm[3]}" transform="rotate(${palm[4]} ${palm[0]} ${palm[1]})" fill="${skin}"/>` +
      fingers.map((f) => `<line x1="${f[0]}" y1="${f[1]}" x2="${f[2]}" y2="${f[3]}" stroke="${skin}" stroke-width="${f[4]}" stroke-linecap="round"/>`).join(''),
    label = (x, y, s) => `<text x="${x}" y="${y}" text-anchor="middle" font-family="Inter,system-ui,sans-serif" font-size="14" fill="${ink}">${s}</text>`,
    num = (x, s) => `<circle cx="${x}" cy="28" r="13" fill="#4f7d3a"/><text x="${x}" y="33" text-anchor="middle" font-family="Inter,system-ui,sans-serif" font-size="15" font-weight="700" fill="#fff">${s}</text>`,
    arrow = (d) => `<path d="${d}" stroke="${ink}" stroke-width="3" fill="none" stroke-linecap="round" marker-end="url(#${id})"/>`;
  return (
    '<svg class="cu-diagram" viewBox="0 0 400 300" aria-hidden="true">' +
    `<defs><marker id="${id}" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="4" markerHeight="4" orient="auto"><path d="M0 0L10 5L0 10z" fill="${ink}"/></marker></defs>` +
    '<rect width="400" height="300" fill="#f3eddc"/><line x1="200" y1="14" x2="200" y2="286" stroke="#d6cdb4" stroke-width="2"/>' +
    // 1: the bowl seen from the guest, the place the lips touched lit; the thumb below the rim and the index finger over it
    // pinch that place and wipe it sideways
    num(24, '1') +
    '<path d="M30 112 Q34 214 92 216 Q150 214 154 112" fill="#5a3a2a" stroke="#2e1d14" stroke-width="2"/>' +
    '<ellipse cx="92" cy="112" rx="62" ry="20" fill="#6b4a36" stroke="#2e1d14" stroke-width="2"/><ellipse cx="92" cy="114" rx="53" ry="14" fill="#5f9a3c"/>' +
    '<path d="M70 131 Q92 138 114 131" fill="none" stroke="#ffd23f" stroke-width="7" stroke-linecap="round"/>' +
    hand([158, 198, 24, 17, -35], [[150, 190, 108, 146, 13], [146, 182, 104, 128, 11]]) +
    arrow('M120 116 Q138 118 152 110') +
    label(100, 258, 'wipe where your lips') +
    label(100, 276, 'touched') +
    // 2: the folded kaishi; the same two fingertips are wiped across it
    num(224, '2') +
    '<path d="M218 128 L340 108 L372 176 L250 198 Z" fill="#fbf8ef" stroke="#b9ae92" stroke-width="2"/><path d="M226 139 L346 119" stroke="#d6cdb4" stroke-width="2"/>' +
    hand([352, 214, 24, 17, -30], [[344, 205, 300, 168, 13], [340, 198, 296, 156, 11]]) +
    arrow('M246 168 L288 160') +
    label(300, 258, 'then wipe your fingers') +
    label(300, 276, 'on your kaishi') +
    '</svg>'
  );
}
