// ---------- slow replay of a gesture ----------
// The inset's picture, its chip, a card of the Key gestures panel or key C replays a gesture in the main view from the
// gesture's own camera, at half speed (or a quarter), with the narration silent and the movement smooth. Then the lesson goes
// back exactly to where it was (step, time, line, caption, camera, Master's view, motion), and a line the replay cut off is
// said again from its start. Next, Back, Repeat, the step pills and the pose pictures end a replay without going back. The
// guest part has no timeline, so it has no replays.
// While a replay runs: advance() (90-main) calls closeupReplayAdvance instead of the lesson's own clock, speak() (50-player)
// says nothing, <html> has the class cu-replay (the questions step aside), and the keys below are taken before the lesson's.
const RP = {
  bar: document.getElementById('replayBar'),
  playBtn: document.getElementById('rpPlay'),
  playText: document.getElementById('rpPlayText'),
  again: document.getElementById('rpAgain'),
  slow: document.getElementById('rpSlow'),
  half: document.getElementById('rpHalf'),
  alt: document.getElementById('rpAlt'),
  loop: document.getElementById('rpLoop'),
  back: document.getElementById('rpBack'),
  camBtns: ['camGuest', 'camClose', 'camTop', 'camMaster'].map((id) => document.getElementById(id)),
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
    cam: { target: cam.target.clone(), theta: cam.theta, phi: cam.phi, r: cam.r, fov: cam.fov, goal: cg ? { target: cg.target.clone(), theta: cg.theta, phi: cg.phi, r: cg.r } : null, subject: cam.subject },
    band: { ...VIEW },
    camPressed: RP.camBtns.map((b) => b.getAttribute('aria-pressed')),
    prog: ui.prog.style.width,
    hint: ui.hint.textContent,
    mainG: CU.mainG,
    mainFold: CU.mainFold,
    mainClose: CU.mainClose,
  };
}
function rpVisible(el) {
  return !!el && el.isConnected && el.getClientRects().length > 0 && !el.closest('[hidden]');
}
// the scene jumps to another moment (the start, the key moment, a step while paused): lay the body out from scratch there,
// so no hand sweeps across the picture on its way – it would look like part of the gesture
function rpJump(time) {
  RP.t = time;
  poseUI.snapOnce = true;
}
function rpPlay(g, opener) {
  const s = STEPS[step];
  if (!g || s.interactive || !intro.el.hidden || !(s.gestures || []).includes(g)) return false;
  if (!RP.on) {
    RP.save = rpSnapshot();
    const a = document.activeElement;
    RP.opener = opener || (a && a !== document.body && !RP.bar.contains(a) ? a : null);
    RP.panelWas = !!closeupPanel && closeupPanel.isOpen();
  }
  TTS.cancel(); // the line in progress fades out (06-tts); nothing is said while the replay runs
  RP.on = true;
  RP.g = g;
  RP.rate = g.rate || 0.5;
  RP.paused = false;
  RP.altOn = false;
  RP.follow = true;
  RP.hold = 0;
  rpJump(rpFrom(g));
  t = RP.t;
  paused = false;
  motion = 'smooth'; // in "pictures" the host would freeze between key poses
  masterView = false;
  tip.hidden = true;
  closeSettings(false);
  if (RP.panelWas) closeupPanel.open(false, false); // the replay takes the whole view; the panel comes back with the lesson
  if (g.trail && !CU.trails.has(step + '|' + g.id)) cuBuildTrail(step, g);
  if (g.track === 'fixed' && !CU.fixed.has(step + '|' + g.id)) cuFixedTarget(step, g);
  evalAt(s, RP.t, true); // the scene at the replay's first moment, so the camera aims at the right place at once
  camera.layers.enable(1); // the gesture's motion trail (drawn for the close-up cameras only) shows in the replay too
  ui.line.setAttribute('aria-live', 'off'); // the replay's own announcement says it once
  document.documentElement.classList.add('cu-replay');
  RP.bar.hidden = false;
  rpUI();
  rpCaption();
  cam.subject = null; // the replay's own camera now; the lesson's view comes back with the lesson
  if (cam.goal) cam.goal = { ...cam.goal, target: cam.goal.target.clone() };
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
    VIEW.fov = cam.lens;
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
        RP.hold = 0;
        rpJump(rpFrom(g));
      }
    } else {
      RP.t += dt * RP.rate;
      if (RP.t >= rpTo(g)) {
        rpJump(g.key); // end on the key moment for a little while
        RP.hold = 0.8;
      }
    }
  }
  t = RP.t;
  ui.prog.style.width = (Math.max(0, Math.min(1, (RP.t - g.t0) / (g.t1 - g.t0))) * 100).toFixed(1) + '%';
  if (RP.follow) rpCamera();
  if (g.trail) cuTrailAt(g, t, cuReduce.matches);
  cuFill(camera); // the close-up's soft fill, here on the main camera (dark hands on a dark robe)
}
// restore: true = back to where the lesson was (Esc, Back to lesson, the end of the replay); false = another control ends it
// and then does its own work (Next, Back, Repeat, pills, pose pictures), so only the view and the settings come back.
// quiet: the line the replay cut off is not said now (the fukusa video opens over the lesson and says it when it closes)
function rpStop(restore, quiet) {
  if (!RP.on) return false;
  const S = RP.save,
    a = document.activeElement,
    focusLost = !a || a === document.body || RP.bar.contains(a); // the bar is about to go: its focus needs a new home
  RP.on = false;
  RP.g = null;
  RP.bar.hidden = true;
  document.documentElement.classList.remove('cu-replay');
  camera.layers.disable(1);
  cuHideTrails();
  CU.fillLight.intensity = 0;
  motion = S.motion;
  masterView = S.masterView;
  paused = S.paused;
  CU.mainG = S.mainG;
  CU.mainFold = S.mainFold;
  CU.mainClose = S.mainClose;
  RP.camBtns.forEach((b, k) => b.setAttribute('aria-pressed', S.camPressed[k]));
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
    VIEW.fov = cam.lens;
    cam.goal = S.cam.goal ? { ...S.cam.goal, target: S.cam.goal.target.clone() } : null;
  } else cam.goal = { target: back.target.clone(), theta: back.theta, phi: back.phi, r: back.r };
  cam.subject = S.cam.subject;
  VIEW.done = cam.goal;
  VIEW.slow = 0;
  if (VIEW.H === S.band.H) Object.assign(VIEW, { top: S.band.top, bottom: S.band.bottom, wait: 0 }); // the caption that comes back needs what it needed before
  ui.hint.textContent = S.hint;
  ui.prog.style.width = S.prog;
  showLine(S.displayedLine); // the lesson's caption again (a control that ended the replay then shows its own)
  ui.line.setAttribute('aria-live', 'polite'); // after the caption is back, so the line is not read out a second time
  poseUI.snapOnce = true; // the scene jumps back: lay the body out from scratch
  if (restore) {
    t = S.t;
    lineIdx = S.lineIdx; // no line is said twice, none is skipped
    playing = S.playing;
    finished = S.finished;
    if (S.busy && S.displayedLine && !quiet) {
      // the line the replay cut off, from its start (once)
      speak(S.displayedLine);
      lineTalk(S.displayedLine);
    }
    CU.live.textContent = 'Back to the lesson.';
    CU.said.at = performance.now(); // the close-up that comes back with the lesson is not announced over it
  }
  if (RP.panelWas && closeupPanel) closeupPanel.open(true, false);
  if (focusLost) {
    // back to what started the replay (the inset's picture is shown at once for that), else to the Gestures button
    if (restore && RP.opener && (CU.fig.contains(RP.opener) || CU.chip.contains(RP.opener))) closeupShowNow();
    (rpVisible(RP.opener) ? RP.opener : document.getElementById('gesturesToggle')).focus({ preventScroll: true });
  }
  RP.save = RP.opener = null;
  return true;
}
function closeupReplayEnd() {
  return rpStop(false);
}
// the keys only help where there is a keyboard: a touch screen gets the plain hint
const rpKeys = !window.matchMedia || matchMedia('(hover: hover) and (pointer: fine)').matches;
function rpCaption() {
  const g = RP.g;
  ui.line.textContent = `Slow replay ×${RP.rate} · ${g.title} · ${g.how}`;
  ui.line.lang = 'en';
  lineEn.textContent = '';
  lineEn.hidden = true;
  ui.hint.textContent = rpKeys ? 'Space: pause · 1 / 2: speed · ← →: step while paused · Esc: back to the lesson' : 'Drag to look around · Back to lesson returns to where you were';
}
function rpUI() {
  const g = RP.g;
  RP.playBtn.classList.toggle('is-paused', RP.paused);
  RP.playText.textContent = RP.paused ? 'Play' : 'Pause';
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
  rpJump(rpFrom(RP.g));
  RP.hold = 0;
  RP.paused = false;
  rpUI();
}
function rpStep(d) {
  if (!RP.on) return;
  RP.paused = true;
  RP.hold = 0;
  rpJump(Math.max(rpFrom(RP.g), Math.min(rpTo(RP.g), RP.t + d)));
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
for (const b of RP.camBtns) b.addEventListener('click', () => (RP.follow = false));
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
    if (!RP.on || e.ctrlKey || e.metaKey || e.altKey || !intro.el.hidden || fukusaReference.open) return;
    const k = e.key,
      inField = e.target.closest && e.target.closest('input,select,textarea');
    if (inField && k !== 'Escape') return;
    if (k === 'Escape' && !settingsPanel.hidden) return; // Escape closes the open settings first (53-settings)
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
// the shown close-up, or the gesture nearest to now (core ones first where two are as near)
function rpNearestGesture() {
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
// C: replay the close-up on show, or the nearest gesture of the step (during a replay: once more from the start)
addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || !intro.el.hidden || fukusaReference.open || e.repeat || e.key.toLowerCase() !== 'c') return;
  if (e.target.closest && e.target.closest('input,select,textarea')) return;
  if (RP.on) return rpAgain();
  const g = rpNearestGesture();
  if (g && rpPlay(g)) e.preventDefault();
});
closeupReplay = {
  play: rpPlay,
  stop: (quiet) => rpStop(true, quiet === true),
  active: () => RP.on,
  state: () => (RP.on ? { id: RP.g.id, t: +RP.t.toFixed(4), rate: RP.rate, paused: RP.paused, loop: RP.looping, alt: RP.altOn, hold: +RP.hold.toFixed(3), follow: RP.follow, from: rpFrom(RP.g), to: rpTo(RP.g), saved: { step: RP.save.step, t: RP.save.t, lineIdx: RP.save.lineIdx, busy: RP.save.busy } } : null),
};
