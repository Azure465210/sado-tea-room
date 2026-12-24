// ---------- the guest part's close-ups (step 9, "Your turn") ----------
// The guest has no body and no hands, and this step has no timeline, so its close-ups follow the guest stages instead
// (GUEST_CLOSEUPS in 40-choreography.js, keyed by the PHASES and DRINK stages of 70-guest.js). A stage's card shows while its
// prompt is up, until its button is pressed.
//
// Interface – all that the other modules use. 56-closeups calls it through `closeupGuest`; 50-player calls
// closeupBeforeStep(i) just before a step starts.
//   stages            the stage cards, shaped like a host gesture: {id, guest: <its GUEST_CLOSEUPS entry>, title, jp, ro, how, look, cam}
//   due()             the stage whose card should show now, or null
//   hiddenBy(g)       why stage g's card cannot show right now ('bowl'), or null
//   show(g)           set the card's picture area up for stage g; show(null) clears it again
//   frame(g, now, dt) once per frame while the card is open: plays the flipbook, renders the guest's bowl
//   press()           the picture was pressed
//   hint(g)           what a press does, for the picture's accessible name
//   jobs(step)        background work while host step `step` plays (56 runs one job per frame)
//   invalidate()      a new teacher: the pictures made so far show the old one
//   cards(pictures)   for the Key gestures panel and the printed sheet: [{g, picture}], picture a canvas, {svg} or null
//                     (cards(false): without the pictures, to count them)
//   state()           for the tests
// What a stage shows is chosen by its `content.type` from CUG_KINDS below:
//   flipbook – 12 small frames of the host's own demonstration of the gesture, looped at 6 frames a second ("As Shizue-sensei
//              did it"); with reduced motion only the key frame shows until the picture is pressed;
//   live     – the guest's own bowl from the guest's eye, with a clockwise arrow and the front mark where the stage needs them
//              (only read from the scene, never changed: the mark is lit for the close-up's own render only);
//   diagram  – a drawing, where nothing in the scene shows the gesture (wiping the rim: the guest has no 3D hands).
// To give a stage another kind of picture – the guest's own hands, once the guest has a body – add a kind to CUG_KINDS and
// name it in that stage's content; nothing else has to change.
//
// Making a flipbook lays the scene out at other moments, which would undo the guest's progress, so flipbooks are never made
// during the guest part: they are made in the background while their own step plays (one frame per frame), and whatever is
// still missing just before the guest part starts. The bowl view ("Look into bowl", on while drinking) already is a close-up
// of the bowl, so there the live view gives way and only flipbooks and drawings show.
const CUG = {
  flip: document.getElementById('closeupFlip'),
  flipCap: document.getElementById('closeupFlipCap'),
  svg: document.getElementById('closeupSvg'),
  front: document.getElementById('closeupFront'),
  W: 320, // one flipbook frame (the card shows it at 180–400 px, the printed sheet at about 340)
  H: 240,
  N: 12, // frames per flipbook, spread evenly over the gesture's window
  FPS: 6,
  books: new Map(), // teacher|gesture|view -> { g, i, view, sheet (4 x 3 frames), have: Set of frame numbers, key }
  cam: new THREE.PerspectiveCamera(30, 4 / 3, 0.02, 6),
  stages: [], // one card per guest stage
  view: null, // what the card shows now: 'flip' | 'live' | 'diagram' | 'text'
  book: null, // the flipbook on show
  playing: true,
  ft: 0,
  frame: -1,
  still: 0, // the frame shown while the flipbook does not play
  renderKey: '',
};
CUG.stages = GUEST_CLOSEUPS.map((c) => ({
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
// the bowl's front mark gets its own material, so lighting it for the close-up leaves the clay of the other utensils alone
const cugMark = O.bowl.userData.frontMark || null;
if (cugMark) cugMark.material = cugMark.material.clone();
const cugBowlView = () => document.documentElement.classList.contains('bowl-view');

// ---- flipbooks ----
// every flipbook the guest stages use, once (G7b serves three stages)
const CUG_BOOKS = (() => {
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
function cugGesture(id) {
  for (let i = 0; i < STEPS.length; i++) {
    const g = (STEPS[i].gestures || []).find((x) => x.id === id);
    if (g) return { g, i };
  }
  return null;
}
const cugFrameTime = (g, n) => g.t0 + ((g.t1 - g.t0) * n) / (CUG.N - 1);
function cugBook(id, view, make) {
  const k = TEACHER.id + '|' + id + '|' + (view || '');
  let b = CUG.books.get(k);
  if (!b && make) {
    const f = cugGesture(id);
    if (!f) return null;
    const sheet = document.createElement('canvas');
    sheet.width = CUG.W * 4;
    sheet.height = CUG.H * 3;
    let key = 0;
    for (let n = 1; n < CUG.N; n++) if (Math.abs(cugFrameTime(f.g, n) - f.g.key) < Math.abs(cugFrameTime(f.g, key) - f.g.key)) key = n;
    b = { g: f.g, i: f.i, view: view || '', sheet, have: new Set(), key, thumb: null };
    CUG.books.set(k, b);
  }
  return b || null;
}
const cugReady = (id, view) => {
  const b = cugBook(id, view, false);
  return !!b && b.have.size === CUG.N;
};
// one frame: the scene at that moment of the host's step, from the gesture's camera (or its alt view)
function cugFrame(b, n) {
  if (!b || b.have.has(n)) return;
  const { g, i } = b,
    alt = b.view === 'alt' && g.alt;
  if (g.track === 'fixed' && !alt && !CU.fixed.has(i + '|' + g.id)) cuFixedTarget(i, g);
  evalAt(STEPS[i], cugFrameTime(g, n), true);
  scene.updateMatrixWorld(true);
  const [th, ph, r] = alt || g.cam,
    o = (alt && alt[3]) || {},
    target = g.track === 'fixed' && !alt ? CU.fixed.get(i + '|' + g.id).clone() : cuCentroid(g.look, new THREE.Vector3());
  target.y += o.dy || 0;
  CUG.cam.fov = o.fov || 30;
  CUG.cam.updateProjectionMatrix();
  cuPlaceCam(CUG.cam, target, th, ph, r);
  cuHideTrails();
  cuSnap(CUG.cam, b.sheet.getContext('2d'), (n % 4) * CUG.W, Math.floor(n / 4) * CUG.H, CUG.W, CUG.H);
  poseUI.snapOnce = true; // the live pose is recomputed from scratch in the next frame
  b.have.add(n);
}
// the key frame of a flipbook as a small canvas (cards, printed sheet), or null while it is not made
function cugKeyFrame(id, view) {
  if (!cugReady(id, view)) return null;
  const b = cugBook(id, view, false);
  if (!b.thumb) {
    b.thumb = document.createElement('canvas');
    b.thumb.width = CUG.W;
    b.thumb.height = CUG.H;
    b.thumb.getContext('2d').drawImage(b.sheet, (b.key % 4) * CUG.W, Math.floor(b.key / 4) * CUG.H, CUG.W, CUG.H, 0, 0, CUG.W, CUG.H);
  }
  return b.thumb;
}
function cugShowFlip(id, view, mini, caption) {
  CUG.book = cugBook(id, view, false);
  CUG.still = CUG.book.key;
  CUG.flip.hidden = CUG.flipCap.hidden = false;
  CUG.flip.classList.toggle('mini', mini);
  CUG.flipCap.classList.toggle('mini', mini);
  CUG.flipCap.textContent = (caption || 'As {teacher} did it').replace('{teacher}', TEACHER.name);
}
function cugFlipTick(ct, dt) {
  const N = CUG.N;
  let n = CUG.still;
  if (CUG.playing) {
    CUG.ft += dt;
    n = Math.floor(CUG.ft * CUG.FPS) % N;
    if (ct.reverse) n = N - 1 - n;
  }
  if (n === CUG.frame) return;
  CUG.frame = n;
  CUG.flip.getContext('2d').drawImage(CUG.book.sheet, (n % 4) * CUG.W, Math.floor(n / 4) * CUG.H, CUG.W, CUG.H, 0, 0, CUG.W, CUG.H);
}

// ---- the guest's own bowl, live ----
// as it is now; a still once it has come to rest where the stage asks for one, or on the still tier
function cugLive(g, ct, now) {
  const target = cuCentroid(g.look, new THREE.Vector3());
  target.y += 0.04; // the middle of the bowl rather than its foot, so the bowl stands in the middle of the picture
  const settled = poseT >= 1,
    once = !!ct.still || (CU.tier || 'live') === 'still',
    p = O.bowl.position,
    key = [seqI, settled ? 1 : 0, p.x.toFixed(4), p.y.toFixed(4), p.z.toFixed(4), O.bowl.rotation.x.toFixed(4), O.bowl.rotation.y.toFixed(4), (O.tea.userData.fill || 0).toFixed(3), Math.round(CU.place.w), TEACHER.id].join('|');
  if ((key === CUG.renderKey && cuPictureIsLive()) || (once && !settled)) return;
  if (!once && !cuPictureDue(now)) return;
  const mark = ct.highlight === 'front' && cugMark;
  if (mark) {
    mark.material.emissive.setHex(0xffb020);
    mark.material.emissiveIntensity = 0.8;
  }
  cuRenderPicture(target, ct.cam[0], ct.cam[1], ct.cam[2], now);
  if (mark) mark.material.emissive.setHex(0);
  CUG.renderKey = key;
  CU.stats.guestRenders++;
  cugMarks(ct);
}
// the same view as one small picture of the bowl as it stands now (a card in the list, the printed sheet). Only a render:
// nothing in the scene is moved.
function cugBowlNow(ct) {
  const c = document.createElement('canvas'),
    target = cuCentroid(ct.look || ['bowl'], new THREE.Vector3());
  c.width = CUG.W;
  c.height = CUG.H;
  target.y += 0.04;
  CUG.cam.fov = 30;
  CUG.cam.updateProjectionMatrix();
  cuPlaceCam(CUG.cam, target, ct.cam[0], ct.cam[1], ct.cam[2]);
  const mark = ct.highlight === 'front' && cugMark;
  if (mark) {
    mark.material.emissive.setHex(0xffb020);
    mark.material.emissiveIntensity = 0.8;
  }
  cuHideTrails();
  cuSnap(CUG.cam, c.getContext('2d'), 0, 0, CUG.W, CUG.H);
  if (mark) mark.material.emissive.setHex(0);
  return c;
}
// the ring round the front mark and the arrow round the bowl, placed where the close-up camera sees them
function cugMarks(ct) {
  const pv = new THREE.Vector3(),
    at = (x, y, z) => {
      O.bowl.localToWorld(pv.set(x, y, z));
      return pv.project(CU.cam).clone();
    };
  if (ct.highlight === 'front' && cugMark) {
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

// ---- the kinds of content ----
// view(ct)            what the card can show now: a name for state() and the tests, or null (nothing: the card stays away)
// open(g, ct, view)   set the picture area up for it
// frame(g, ct, now, dt) once per frame while the card is open
// picture(ct)         a picture for lists and the printed sheet: a canvas, {svg} or null
const CUG_KINDS = {
  flipbook: {
    view: (ct) => (cugReady(ct.of, ct.view) ? 'flip' : 'text'), // 'text': its pictures were not made (close-ups were off)
    open(g, ct, view) {
      if (view === 'flip') cugShowFlip(ct.of, ct.view, false, g.guest.caption);
      else CU.fig.classList.add('cu-nopic');
    },
    frame(g, ct, now, dt) {
      if (CUG.book) cugFlipTick(ct, dt);
    },
    picture: (ct) => cugKeyFrame(ct.of, ct.view),
  },
  live: {
    // in the bowl view the main view already is the close-up of the bowl: only the stage's flipbook, if it has one
    view: (ct) => (!cugBowlView() ? 'live' : ct.flipbook && cugReady(ct.flipbook) ? 'flip' : null),
    open(g, ct, view) {
      if (view === 'flip') return cugShowFlip(ct.flipbook, '', false);
      CUG.front.hidden = ct.highlight !== 'front';
      if (ct.arrow) {
        CUG.svg.innerHTML = CUG_ARROW;
        CUG.svg.hidden = false;
      }
      if (ct.flipbook && cugReady(ct.flipbook)) cugShowFlip(ct.flipbook, '', true); // how the host turned it, small in the corner
    },
    frame(g, ct, now, dt) {
      if (CUG.book) cugFlipTick(ct, dt);
      if (CUG.view === 'live') {
        cugLive(g, ct, now);
        cuDrawQuad();
      }
    },
    picture: (ct) => (ct.flipbook ? cugKeyFrame(ct.flipbook) : cugBowlNow(ct)),
  },
  diagram: {
    view: () => 'diagram',
    open(g, ct) {
      CUG.svg.innerHTML = cugDiagram(ct.svg);
      CUG.svg.hidden = false;
      CU.fig.classList.add('cu-paper');
    },
    frame() {},
    picture: (ct) => ({ svg: cugDiagram(ct.svg) }),
  },
  none: { view: () => null, open() {}, frame() {}, picture: () => null },
};
const cugKind = (g) => CUG_KINDS[g.guest.content.type] || CUG_KINDS.none;
const cugView = (g) => cugKind(g).view(g.guest.content);

// ---- the stage on show ----
function cugDue() {
  let st = null;
  if (seqI >= 0) st = CUG.stages.find((x) => x.guest.drink === seqI);
  else if (phase >= 0 && !busy && !(phase === 2 && game.done)) st = CUG.stages.find((x) => x.guest.phase === phase);
  return st && st.guest.content.type !== 'none' ? st : null;
}
function cugClear() {
  CUG.view = null;
  CUG.book = null;
  CUG.renderKey = '';
  CUG.frame = -1;
  CUG.ft = 0;
  CUG.flip.hidden = CUG.flipCap.hidden = CUG.svg.hidden = CUG.front.hidden = true;
  CUG.flip.classList.remove('mini');
  CUG.flipCap.classList.remove('mini');
  CUG.svg.textContent = '';
  CU.fig.classList.remove('cu-paper', 'cu-nopic');
}
function cugOpen(g) {
  cugClear();
  CUG.view = cugView(g);
  if (CUG.view) cugKind(g).open(g, g.guest.content, CUG.view);
  cuSetText(g); // the picture's name says what a press does
}
function cugShow(g) {
  CUG.playing = !cuReduce.matches; // reduced motion: the key frame, until the picture is pressed
  if (g) cugOpen(g);
  else cugClear();
}
function cugEveryFrame(g, now, dt) {
  if (cugView(g) !== CUG.view) {
    cugOpen(g); // the bowl view was switched, or a flipbook has become ready
    CU.needPlace = true;
  }
  cugKind(g).frame(g, g.guest.content, now, dt);
}
// the picture: play or pause the flipbook
function cugPress() {
  if (!CUG.book || CUG.flip.hidden) return;
  CUG.playing = !CUG.playing;
  if (!CUG.playing) CUG.still = Math.max(0, CUG.frame);
  else {
    const rev = CU.g && CU.g.guest && CU.g.guest.content.reverse;
    CUG.ft = ((rev ? CUG.N - 1 - CUG.still : CUG.still) + 0.5) / CUG.FPS; // go on from the frame on show
  }
}
// background work for host step i: the frames of the flipbooks of this step's gestures
function cugJobs(i) {
  const jobs = [];
  for (const spec of CUG_BOOKS) {
    const f = cugGesture(spec.id);
    if (!f || f.i !== i) continue;
    for (let n = 0; n < CUG.N; n++)
      jobs.push(() => {
        if (step === i && !STEPS[step].interactive) cugFrame(cugBook(spec.id, spec.view, true), n);
      });
  }
  return jobs;
}
// loadStep calls this just before a step starts: before the guest part, whatever flipbook is still missing is made now,
// while the scene may still be laid out freely (the guest part then starts from its own clean state)
function closeupBeforeStep(i) {
  if (!STEPS[i] || !STEPS[i].interactive || STEPS[step].interactive || !CU.on) return;
  for (const spec of CUG_BOOKS) {
    const b = cugBook(spec.id, spec.view, true);
    for (let n = 0; n < CUG.N; n++) cugFrame(b, n);
  }
}
closeupGuest = {
  stages: CUG.stages,
  due: cugDue,
  hiddenBy: (g) => (g && cugView(g) === null ? 'bowl' : null),
  show: cugShow,
  frame: cugEveryFrame,
  press: cugPress,
  hint: () => (CUG.view === 'flip' ? ' Press to play or pause the pictures.' : ''),
  jobs: cugJobs,
  invalidate() {
    CUG.books.clear();
    CUG.book = null;
    CUG.renderKey = '';
  },
  cards: (pictures = true) => CUG.stages.filter((g) => g.title && g.guest.content.type !== 'none').map((g) => ({ g, picture: pictures ? cugKind(g).picture(g.guest.content) : null })),
  state() {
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
      ready: CUG_BOOKS.filter((sp) => cugReady(sp.id, sp.view)).map((sp) => sp.id + (sp.view ? '-' + sp.view : '')),
    };
  },
};

// ---- drawings ----
const CUG_ARROW =
  '<svg viewBox="0 0 400 300" preserveAspectRatio="none" aria-hidden="true"><defs><marker id="cuArrowHead" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#ffd23f" stroke="#3a2a10" stroke-width="1"/></marker></defs>' +
  '<path class="cw" d="M 97 188 A 110 94 0 1 1 283 222" fill="none" stroke="#ffd23f" stroke-width="5" stroke-linecap="round" marker-end="url(#cuArrowHead)" style="filter:drop-shadow(0 0 1.5px #3a2a10)"/>' +
  '<text x="200" y="26" text-anchor="middle" font-family="Inter,system-ui,sans-serif" font-size="17" font-weight="700" fill="#fff" stroke="#3a2a10" stroke-width="3" paint-order="stroke">clockwise</text></svg>';
// wiping the rim (DRINK 4), two frames side by side: 1 the thumb and index finger pinch the rim where the lips touched and
// wipe along it; 2 the two fingertips are wiped on the kaishi
let cugDiagramN = 0; // each copy of the drawing gets its own marker id (the card and the panel may show it at once)
function cugDiagram(name) {
  if (name !== 'wipe-rim') return '';
  const id = 'cuDiaHead' + ++cugDiagramN,
    ink = '#3b3226',
    skin = '#e8bf9c',
    line = '#9a6b4a',
    // a rounded limb (finger, thumb, edge of the hand): the outline first, the skin over it, so joined parts read as one hand
    limbs = (list) => list.map((f) => `<path d="${f[0]}" fill="none" stroke="${line}" stroke-width="${f[1] + 3.5}" stroke-linecap="round" stroke-linejoin="round"/>`).join('') + list.map((f) => `<path d="${f[0]}" fill="none" stroke="${skin}" stroke-width="${f[1]}" stroke-linecap="round" stroke-linejoin="round"/>`).join(''),
    label = (x, y, s) => `<text x="${x}" y="${y}" text-anchor="middle" font-family="Inter,system-ui,sans-serif" font-size="14" fill="${ink}">${s}</text>`,
    num = (x, s) => `<circle cx="${x}" cy="28" r="13" fill="#4f7d3a"/><text x="${x}" y="33" text-anchor="middle" font-family="Inter,system-ui,sans-serif" font-size="15" font-weight="700" fill="#fff">${s}</text>`,
    arrow = (d, light) => `<path d="${d}" stroke="${light ? '#fff6dc' : ink}" stroke-width="3.5" fill="none" stroke-linecap="round" marker-end="url(#${id}${light ? 'L' : ''})"/>`,
    head = (k, fill) => `<marker id="${id}${k}" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="4" markerHeight="4" orient="auto"><path d="M0 0L10 5L0 10z" fill="${fill}"/></marker>`;
  return (
    '<svg class="cu-diagram" viewBox="0 0 400 300" aria-hidden="true">' +
    `<defs>${head('', ink)}${head('L', '#fff6dc')}</defs>` +
    '<rect width="400" height="300" fill="#f3eddc"/><line x1="200" y1="14" x2="200" y2="286" stroke="#d6cdb4" stroke-width="2"/>' +
    // 1: the bowl seen from the guest, a little from above; the place the lips touched is marked on the near rim. The right
    // hand comes from the lower right: the index finger lies over the rim, inside the bowl, the thumb under it on the outside.
    num(24, '1') +
    '<path d="M24 112 Q30 214 88 216 Q146 214 152 112" fill="#5a3a2a" stroke="#2e1d14" stroke-width="2"/>' +
    '<ellipse cx="88" cy="112" rx="64" ry="22" fill="#6b4a36" stroke="#2e1d14" stroke-width="2"/><ellipse cx="88" cy="114" rx="54" ry="15" fill="#5f9a3c"/>' +
    '<path d="M52 129.5 Q88 138.5 124 129.5" fill="none" stroke="#ffd23f" stroke-width="7" stroke-linecap="round"/>' +
    limbs([['M176 214 Q152 196 128 168 L112 150', 14], ['M184 186 Q166 150 138 134 L116 126', 12], ['M186 226 Q196 206 190 186', 30]]) +
    arrow('M52 150 Q76 161 102 157', true) + // light, on the dark bowl
    label(100, 258, 'thumb and index finger wipe') +
    label(100, 276, 'where your lips touched') +
    // 2: the folded kaishi; the same two fingertips are drawn across it
    num(224, '2') +
    '<path d="M218 124 L334 102 L364 168 L248 192 Z" fill="#fbf8ef" stroke="#b9ae92" stroke-width="2"/><path d="M226 135 L340 113" stroke="#d6cdb4" stroke-width="2"/>' +
    limbs([['M380 214 Q356 196 332 168 L316 152', 14], ['M388 186 Q370 152 342 138 L322 132', 12], ['M390 226 Q400 206 394 186', 30]]) +
    arrow('M250 164 L296 154') +
    label(300, 258, 'then wipe your fingers') +
    label(300, 276, 'on your kaishi') +
    '</svg>'
  );
}
