// ---------- slow replay of a gesture, and the Key gestures panel ----------
// Replay: the inset's picture, its chip, a card of the Key gestures panel or key C replays a gesture full screen from its own
// camera, at half speed (or a quarter), with the narration silent and the movement smooth. Then the lesson goes back exactly
// to where it was (step, time, line, caption, camera, Master's view, motion), and a line the replay cut off is said again
// from its start. Next, Back, Repeat, the step pills and the pose pictures end a replay without going back. The guest part
// has no timeline, so it has no replays.
// Panel: the header's Gestures button (key G) lists the step's gestures as cards. Each card has a still of the gesture's key
// moment, made with the inset's still function (56-closeups) one per frame, only once the panel has been opened in a step,
// and kept per teacher. A card replays its gesture.
const RP = {
  bar: document.getElementById('replayBar'),
  playBtn: document.getElementById('rpPlay'),
  again: document.getElementById('rpAgain'),
  slow: document.getElementById('rpSlow'),
  half: document.getElementById('rpHalf'),
  alt: document.getElementById('rpAlt'),
  loop: document.getElementById('rpLoop'),
  back: document.getElementById('rpBack'),
  on: false,
  g: null,
  t: 0,
  rate: 0.5,
  paused: false,
  looping: false,
  altOn: false,
  follow: true, // the camera follows the gesture until the viewer drags or zooms
  hold: 0, // seconds left on the key moment at the end
  save: null, // the lesson as it was when the replay started
  opener: null, // what had focus (the inset, the chip, a card), for the way back
  panelWas: false,
};
function closeupReplayActive() {
  return RP.on;
}
// a replay runs from half a second before the window to 0.3 s after it, then holds the key moment for 0.8 s
const rpFrom = (g) => Math.max(0, g.t0 - 0.5),
  rpTo = (g) => Math.min(STEPS[step].dur, g.t1 + 0.3),
  rpSeconds = (g, rate) => (rpTo(g) - rpFrom(g)) / rate + 0.8,
  rpWrap = (a) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
function rpSnapshot() {
  const cg = cam.goal;
  return {
    step,
    t,
    lineIdx,
    displayedLine,
    playing,
    paused,
    finished,
    motion,
    masterView,
    busy: !!TTS.busy, // a line was being said: it is said again on the way back
    cam: { target: cam.target.clone(), theta: cam.theta, phi: cam.phi, r: cam.r, fov: cam.fov, goal: cg ? { target: cg.target.clone(), theta: cg.theta, phi: cg.phi, r: cg.r } : null },
    prog: ui.prog.style.width,
    hint: ui.hint.textContent,
    mainG: CU.mainG,
  };
}
function rpVisible(el) {
  return !!el && el.isConnected && el.getClientRects().length > 0 && !el.closest('[hidden]');
}
function rpPlay(g, opener) {
  const s = STEPS[step];
  if (!g || s.interactive || !intro.el.hidden || !(s.gestures || []).includes(g)) return false;
  if (!RP.on) {
    RP.save = rpSnapshot();
    const a = document.activeElement;
    RP.opener = opener || (a && a !== document.body && !RP.bar.contains(a) ? a : null);
    RP.panelWas = !GP.el.hidden;
  }
  TTS.cancel(); // the line in progress fades out (06-tts); nothing is said while the replay runs
  RP.on = true;
  RP.g = g;
  RP.rate = g.rate || 0.5;
  RP.paused = false;
  RP.altOn = false;
  RP.follow = true;
  RP.hold = 0;
  RP.t = rpFrom(g);
  t = RP.t;
  paused = false;
  motion = 'smooth'; // in "pictures" the host would freeze between key poses
  masterView = false;
  tip.hidden = true;
  if (!GP.el.hidden) gpOpen(false, false); // the replay takes the whole view; the panel comes back with it
  if (g.trail && !CU.trails.has(step + '|' + g.id)) cuBuildTrail(step, g);
  if (g.track === 'fixed' && !CU.fixed.has(step + '|' + g.id)) cuFixedTarget(step, g);
  evalAt(s, RP.t, true); // the scene at the replay's first moment, so the camera aims at the right place at once
  poseUI.snapOnce = true;
  camera.layers.enable(1); // the gesture's motion trail (drawn for the close-up cameras only) shows in the replay too
  ui.line.setAttribute('aria-live', 'off'); // the replay's own announcement says it once
  RP.bar.hidden = false;
  rpUI();
  rpCaption();
  cam.theta = rpPreset().theta + rpWrap(cam.theta - rpPreset().theta); // the short way round
  rpCamera();
  CU.live.textContent = `Slow replay of ${g.title}, about ${Math.round(rpSeconds(g, RP.rate))} seconds. Press Escape to return.`;
  RP.playBtn.focus({ preventScroll: true });
  return true;
}
// the replay camera: the gesture's own camera, fitted to the screen above the caption, or its second view (alt)
function rpPreset() {
  const g = RP.g;
  if (RP.altOn && g.alt) {
    const [th, ph, r, o = {}] = g.alt,
      target = cuGoalTarget(g, new THREE.Vector3());
    target.y += o.dy || 0;
    return cuFitPreset(target, th, ph, r, o.fov || 30);
  }
  return cuMainPreset(g);
}
function rpCamera() {
  const p = rpPreset();
  if (cam.fov !== p.fov) {
    cam.fov = p.fov;
    resize();
  }
  if (cuReduce.matches) {
    // reduced motion: a cut, and the camera then follows the hands without easing
    cam.target.set(...p.target);
    cam.theta = p.theta;
    cam.phi = p.phi;
    cam.r = p.r;
    cam.goal = null;
    return;
  }
  if (!cam.goal) cam.goal = { target: new THREE.Vector3(), theta: 0, phi: 0, r: 0 };
  cam.goal.target.set(...p.target);
  cam.goal.theta = p.theta;
  cam.goal.phi = p.phi;
  cam.goal.r = p.r;
}
// called from advance() (90-main) instead of the lesson's own clock while a replay runs
function closeupReplayAdvance(dt) {
  const g = RP.g;
  if (!RP.paused) {
    if (RP.hold > 0) {
      RP.hold -= dt;
      if (RP.hold <= 0) {
        if (!RP.looping) return rpStop(true); // back to the lesson, exactly where it was
        RP.t = rpFrom(g);
        RP.hold = 0;
      }
    } else {
      RP.t += dt * RP.rate;
      if (RP.t >= rpTo(g)) {
        RP.t = g.key; // end on the key moment for a little while
        RP.hold = 0.8;
      }
    }
  }
  t = RP.t;
  ui.prog.style.width = (Math.max(0, Math.min(1, (RP.t - g.t0) / (g.t1 - g.t0))) * 100).toFixed(1) + '%';
  if (RP.follow) rpCamera();
  if (g.trail) cuTrailAt(g, t, cuReduce.matches);
}
// restore: true = back to where the lesson was (Esc, Back to lesson, the end of the replay); false = another control ends it
// and then does its own work (Next, Back, Repeat, pills, pose pictures), so only the view and the settings come back
function rpStop(restore) {
  if (!RP.on) return false;
  const S = RP.save;
  RP.on = false;
  RP.g = null;
  RP.bar.hidden = true;
  camera.layers.disable(1);
  cuHideTrails();
  ui.line.setAttribute('aria-live', 'polite');
  motion = S.motion;
  masterView = S.masterView;
  paused = S.paused;
  CU.mainG = S.mainG;
  // the camera goes back the way it came (a cut with reduced motion)
  cam.fov = S.cam.fov;
  resize();
  const back = S.cam.goal || S.cam;
  cam.theta = back.theta + rpWrap(cam.theta - back.theta);
  if (cuReduce.matches) {
    cam.target.copy(S.cam.target);
    cam.theta = S.cam.theta;
    cam.phi = S.cam.phi;
    cam.r = S.cam.r;
    cam.goal = S.cam.goal ? { ...S.cam.goal, target: S.cam.goal.target.clone() } : null;
  } else cam.goal = { target: back.target.clone(), theta: back.theta, phi: back.phi, r: back.r };
  ui.hint.textContent = S.hint;
  if (restore) {
    t = S.t;
    lineIdx = S.lineIdx; // no line is said twice, none is skipped
    playing = S.playing;
    finished = S.finished;
    showLine(S.displayedLine);
    ui.prog.style.width = S.prog;
    if (S.busy && S.displayedLine) {
      // the line the replay cut off, from its start (once)
      speak(S.displayedLine);
      lineTalk(S.displayedLine);
    }
    CU.live.textContent = 'Back to the lesson.';
  }
  if (RP.panelWas) gpOpen(true, false);
  if (restore && RP.opener && (CU.fig.contains(RP.opener) || CU.chip.contains(RP.opener))) closeupShowNow(); // so focus can go back to it
  if (restore || RP.bar.contains(document.activeElement)) (rpVisible(RP.opener) ? RP.opener : GP.toggle).focus({ preventScroll: true });
  RP.save = RP.opener = null;
  return true;
}
function closeupReplayEnd() {
  return rpStop(false);
}
function rpCaption() {
  const g = RP.g;
  ui.line.textContent = `Slow replay ×${RP.rate} · ${g.title} · ${g.how}`;
  ui.line.lang = 'en';
  lineEn.textContent = '';
  lineEn.hidden = true;
  ui.hint.textContent = 'Space: pause · 1 / 2: speed · ← →: step while paused · Esc: back to the lesson';
}
function rpUI() {
  const g = RP.g;
  RP.playBtn.firstElementChild.textContent = RP.paused ? '▶' : '⏸';
  RP.playBtn.setAttribute('aria-label', RP.paused ? 'Play' : 'Pause');
  RP.slow.setAttribute('aria-pressed', String(RP.rate === 0.25));
  RP.half.setAttribute('aria-pressed', String(RP.rate === 0.5));
  RP.alt.hidden = !g.alt;
  RP.alt.textContent = g.altName || 'Other view';
  RP.alt.setAttribute('aria-pressed', String(RP.altOn));
  RP.loop.setAttribute('aria-pressed', String(RP.looping));
}
function rpToggle() {
  if (!RP.on) return;
  RP.paused = !RP.paused;
  rpUI();
}
function rpRate(r) {
  if (!RP.on) return;
  RP.rate = r;
  rpUI();
  rpCaption();
}
function rpAgain() {
  if (!RP.on) return;
  RP.t = rpFrom(RP.g);
  RP.hold = 0;
  RP.paused = false;
  rpUI();
}
function rpStep(d) {
  if (!RP.on) return;
  RP.paused = true;
  RP.hold = 0;
  RP.t = Math.max(rpFrom(RP.g), Math.min(rpTo(RP.g), RP.t + d));
  rpUI();
}
RP.playBtn.addEventListener('click', rpToggle);
RP.again.addEventListener('click', rpAgain);
RP.slow.addEventListener('click', () => rpRate(0.25));
RP.half.addEventListener('click', () => rpRate(0.5));
RP.alt.addEventListener('click', () => {
  RP.altOn = !RP.altOn;
  RP.follow = true;
  rpUI();
  rpCamera();
});
RP.loop.addEventListener('click', () => {
  RP.looping = !RP.looping;
  rpUI();
});
RP.back.addEventListener('click', () => rpStop(true));
// a drag or zoom on the canvas only orbits the replay camera (the replay goes on); so does a camera button
for (const ev of ['pointerdown', 'wheel', 'touchstart']) canvas.addEventListener(ev, () => (RP.follow = false), { passive: true });
for (const id of ['camGuest', 'camClose', 'camTop', 'camMaster']) document.getElementById(id).addEventListener('click', () => (RP.follow = false));
// settings changed during a replay: the replay stays smooth and keeps its caption; the lesson gets the new setting back
motionBtn.addEventListener('click', () => {
  if (!RP.on) return;
  RP.save.motion = motion;
  motion = 'smooth';
});
for (const id of ['introLanguage', 'lessonLanguage'])
  document.getElementById(id).addEventListener('change', () => {
    if (RP.on) rpCaption();
  });
// keys while replaying, taken before the lesson's own (Space and → would press Next): Space / K pause, 1 / 2 speed, ← / →
// step a quarter of a second (and pause), Escape goes back. Space on a focused button stays that button's own click.
addEventListener(
  'keydown',
  (e) => {
    if (!RP.on || e.ctrlKey || e.metaKey || e.altKey || !intro.el.hidden) return;
    const k = e.key,
      inField = e.target.closest && e.target.closest('input,select,textarea');
    if (inField && k !== 'Escape') return;
    if (k === ' ' || k === 'Spacebar') {
      if (e.target.tagName === 'BUTTON') return;
      rpToggle();
    } else if (k === 'k' || k === 'K') rpToggle();
    else if (k === '1') rpRate(0.25);
    else if (k === '2') rpRate(0.5);
    else if (k === 'ArrowLeft' || k === 'ArrowRight') rpStep(k === 'ArrowRight' ? 0.25 : -0.25);
    else if (k === 'Escape') rpStop(true);
    else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  },
  true,
);
closeupReplay = {
  play: rpPlay,
  stop: () => rpStop(true),
  active: () => RP.on,
  state: () => (RP.on ? { id: RP.g.id, t: +RP.t.toFixed(4), rate: RP.rate, paused: RP.paused, loop: RP.looping, alt: RP.altOn, hold: +RP.hold.toFixed(3), follow: RP.follow, from: rpFrom(RP.g), to: rpTo(RP.g), saved: { step: RP.save.step, t: RP.save.t, lineIdx: RP.save.lineIdx, busy: RP.save.busy } } : null),
};

// ---- the Key gestures panel ----
const GP = {
  el: document.getElementById('gesturesPanel'),
  list: document.getElementById('gesturesList'),
  head: document.getElementById('gesturesH'),
  toggle: document.getElementById('gesturesToggle'),
  count: document.getElementById('gesturesCount'),
  close: document.getElementById('gesturesClose'),
  step: -1, // the step and teacher the cards were made for
  teacher: null,
  cards: [],
  queue: [], // cards whose still is still to be made, core gestures first
};
// the cards of a step: its gestures; in the guest part the guest stages that have something to show
function gpItems(i) {
  const s = STEPS[i];
  return s.interactive ? CUG.G.filter((g) => g.title && g.guest.content.type !== 'none') : s.gestures || [];
}
function gpCount() {
  const n = gpItems(step).length;
  GP.count.textContent = String(n);
  GP.toggle.setAttribute('aria-label', `Gestures ${n}`);
}
function gpStepChanged() {
  gpCount();
  if (!GP.el.hidden) gpBuild();
}
function gpInvalidate() {
  GP.teacher = null;
  if (!GP.el.hidden) gpBuild();
}
function gpEl(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function gpBuild() {
  const s = STEPS[step],
    guest = !!s.interactive;
  GP.step = step;
  GP.teacher = TEACHER.id;
  GP.cards = [];
  GP.queue.length = 0;
  GP.head.textContent = `Key gestures · Step ${step + 1}`;
  GP.list.textContent = '';
  gpItems(step).forEach((g, n) => {
    const item = gpEl('div', 'gp-item'),
      b = gpEl(guest ? 'div' : 'button', 'gcard' + (g.core === false ? ' extra' : '') + (guest ? ' guest' : '')),
      pic = gpEl('span', 'gc-pic'),
      c = document.createElement('canvas'),
      tt = gpEl('span', 'gc-t'),
      jp = gpEl('span', null, g.jp);
    item.setAttribute('role', 'listitem');
    c.width = 240;
    c.height = 180;
    c.setAttribute('aria-hidden', 'true');
    const ph = gpEl('span', 'gc-ph', g.title);
    ph.setAttribute('aria-hidden', 'true');
    pic.append(c, ph);
    jp.lang = 'ja';
    tt.append(gpEl('i', null, String(n + 1)), gpEl('b', null, g.title), jp);
    b.append(pic, tt, gpEl('span', 'gc-ro', g.ro), gpEl('span', 'gc-how', g.how));
    if (!guest) {
      b.type = 'button';
      const go = gpEl('span', 'gc-go');
      go.innerHTML = '<span aria-hidden="true">▶ </span>Replay slowly';
      b.append(go);
      b.addEventListener('click', () => rpPlay(g, b));
    }
    item.append(b);
    GP.list.append(item);
    const card = { g, el: b, pic, canvas: c };
    GP.cards.push(card);
    if (!gpDraw(card) && !guest) GP.queue.push(card);
  });
  GP.queue.sort((a, b) => (b.g.core ? 1 : 0) - (a.g.core ? 1 : 0)); // core first (a stable sort keeps the time order)
}
// put a card's picture in from what is already made (the still cache; for a guest stage its flipbook or drawing)
function gpDraw(card) {
  const g = card.g;
  if (g.guest && g.guest.content.type === 'diagram') {
    card.canvas.remove();
    card.pic.insertAdjacentHTML('afterbegin', cuDiagram(g.guest.content.svg));
    card.pic.classList.add('ready');
    return true;
  }
  const src = g.guest ? cuGuestThumb(g) : CU.stills.get(TEACHER.id + '|' + step + '|' + g.id);
  if (!src) return false;
  card.canvas.getContext('2d').drawImage(src, 0, 0, card.canvas.width, card.canvas.height);
  card.pic.classList.add('ready');
  return true;
}
// one card's still per frame while the panel is open (56-closeups runs it after the frame's pictures); not in the guest part,
// during a replay or in the bowl view
function gpNextJob() {
  if (GP.el.hidden || !GP.queue.length || STEPS[step].interactive || RP.on || drinkView || GP.step !== step) return null;
  const card = GP.queue.shift();
  return () => {
    closeupStill(step, card.g);
    gpDraw(card);
  };
}
function gpOpen(on, moveFocus = true) {
  if (on) {
    if (!guestPanel.hidden) guestPanel.hidden = true; // the two panels share the top-left corner
    if (GP.step !== step || GP.teacher !== TEACHER.id) gpBuild();
    GP.el.hidden = false;
    GP.toggle.setAttribute('aria-expanded', 'true');
    if (moveFocus) (GP.cards.length && GP.cards[0].el.tagName === 'BUTTON' ? GP.cards[0].el : GP.head).focus({ preventScroll: true });
  } else {
    const inside = GP.el.contains(document.activeElement);
    GP.el.hidden = true;
    GP.toggle.setAttribute('aria-expanded', 'false');
    if (moveFocus || inside) GP.toggle.focus({ preventScroll: true });
  }
  CU.needPlace = true; // the inset may use the top-left corner only while no panel is there
}
function gpState() {
  return { open: !GP.el.hidden, step: GP.step, cards: GP.cards.map((c) => ({ id: c.g.id, ready: c.pic.classList.contains('ready'), name: c.el.tagName === 'BUTTON' ? c.el.textContent.replace(/\s+/g, ' ').trim() : null })), queued: GP.queue.length, count: GP.count.textContent };
}
GP.toggle.addEventListener('click', () => gpOpen(GP.el.hidden));
GP.close.addEventListener('click', () => gpOpen(false));
document.getElementById('guestToggle').addEventListener('click', () => {
  if (!guestPanel.hidden && !GP.el.hidden) gpOpen(false, false); // 50-player has just opened the guest guide
});
gpCount();
// the shown close-up, or the gesture nearest to now (core ones first where two are as near)
function cuNearestGesture() {
  if (CU.g && !CU.g.guest) return CU.g;
  const s = STEPS[step];
  if (s.interactive) return null;
  const time = Math.min(t, s.dur);
  let best = null,
    bd = Infinity;
  for (const g of s.gestures || []) {
    const d = (time < g.t0 ? g.t0 - time : time > g.t1 ? time - g.t1 : 0) + (g.core ? 0 : 0.01);
    if (d < bd) {
      bd = d;
      best = g;
    }
  }
  return best;
}
// G: the Key gestures panel; C: replay the close-up on show, or the nearest gesture (again, during a replay); Escape closes
// the panel and gives focus back to its button
addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || !intro.el.hidden || e.repeat) return;
  if (e.target.closest && e.target.closest('input,select,textarea')) return;
  const k = e.key.toLowerCase();
  if (k === 'g') {
    e.preventDefault();
    gpOpen(GP.el.hidden);
  } else if (k === 'c') {
    if (RP.on) return rpAgain();
    const g = cuNearestGesture();
    if (g && rpPlay(g)) e.preventDefault();
  } else if (k === 'escape' && !GP.el.hidden && settingsPanel.hidden && !RP.on) {
    e.preventDefault();
    gpOpen(false, true);
  }
});
