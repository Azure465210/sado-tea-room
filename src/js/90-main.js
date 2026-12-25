// ---------- main loop ----------
const clock = new THREE.Clock();
// Motion: 'pictures' = the host holds each key pose like a picture and switches to the next one in a blink;
// 'smooth' = continuous movement. Both play the same choreography; pictures only changes how time runs between its keys.
let motion = 'pictures',
  paused = false;
const SWITCH = 0.3; // seconds one picture takes to change into the next
function keyTimes(s) {
  if (s._kt) return s._kt;
  const set = new Set([0, s.dur]);
  for (const tr of s.tracks) {
    if (tr.osc) set.add(tr.osc.t0).add(tr.osc.t1);
    else for (const k of tr.k) set.add(k[0]);
  }
  for (const h of s.holds) set.add(h.t0).add(h.t1).add(h.t0 - BLEND_T).add(h.t1 + BLEND_T);
  return (s._kt = [...set].filter((x) => x >= 0 && x <= s.dur).sort((a, b) => a - b));
}
function poseTime(s, time) {
  if (s === STEPS[2] && ((time >= 9.1 && time <= 29.4) || (time >= 33.2 && time <= 39.5))) return time; // the folding runs in real time
  if (motion !== 'pictures' || s.interactive) return time;
  const K = keyTimes(s);
  let i = 0;
  while (i < K.length - 1 && K[i + 1] <= time) i++;
  if (i >= K.length - 1) return time;
  const a = K[i],
    b = K[i + 1],
    w = Math.min(SWITCH, b - a);
  return time < b - w ? a : a + (b - a) * ease((time - (b - w)) / w);
}
function frame() {
  advance(Math.min(clock.getDelta(), 0.05));
  // In first person, the viewer sees their hands, not the inside of their own head.
  const hideBody = masterView && AVATAR;
  if (hideBody) { AVATAR.headG.visible=false; AVATAR.trunkG.visible=false; }
  GUEST.fadeFor(camera); // the guest part is seen through the guest's own eyes (24-guest-body)
  renderer.render(scene, camera);
  GUEST.fadeFor(null);
  if (hideBody) { AVATAR.headG.visible=true; AVATAR.trunkG.visible=true; }
  // the gesture close-up: after the main pass and with her whole body visible (56-closeups)
  try {
    closeupFrame();
  } catch (e) {
    if (!frame.cuErr) console.error('close-up:', (frame.cuErr = e));
  }
  requestAnimationFrame(frame);
}
// one tick of everything except drawing
function advance(dt) {
  const s = STEPS[step];
  if (closeupReplayActive()) {
    // a slow replay (57-closeup-replay) runs its own clock: no lines are shown or said, and the voice does not hold time
    if (!paused) closeupReplayAdvance(dt);
  } else if (playing && !paused) {
    const d = s.dur;
    // Do not let a scheduled cue cancel a line still being synthesised or spoken.
    // Hold the lesson at the next cue (or its end) until the whole speech job ends.
    const boundary = lineIdx < s.lines.length ? s.lines[lineIdx][0] : d;
    t = voiceOn ? Math.min(t + dt, Math.max(t, boundary)) : t + dt;
    ui.prog.style.width = Math.min(100, (t / d) * 100) + '%';
    while (lineIdx < s.lines.length && t >= s.lines[lineIdx][0] && !(voiceOn && TTS.busy)) {
      const tl = teacherLines(step),
        u = tl[lineIdx][1]; // the teacher's words, at the times written in STEPS
      showLine(u);
      speak(u);
      // the next two lines are got ready while this one plays, so they start on time: a recording is decoded, a PC engine
      // (VOICEVOX / COEIROINK) makes the audio (06-tts caches)
      if (voiceOn && TTS.prefetch) for (const k of [1, 2]) if (tl[lineIdx + k]) TTS.prefetch(tl[lineIdx + k][1]);
      lineTalk(u);
      lineIdx++;
    }
    if (t >= d && lineIdx >= s.lines.length && !(voiceOn && TTS.busy)) {
      playing = false;
      finished = true;
      if (step < STEPS.length - 1) ui.next.classList.add('pulse');
      ui.hint.textContent = step < STEPS.length - 1 ? 'Press Next for the next step, or Repeat to watch again.' : '';
    }
  }
  const tt = Math.min(t, s.dur),
    tp = poseTime(s, tt),
    pictures = motion === 'pictures';
  poseTick(s, tt); // may draw one pose picture; it must come before the live scene is laid out below
  if (!s.interactive) {
    resetRest();
    applyInit(s);
    applyTracks(s.tracks, tp, pictures ? Math.floor(tt * 8) / 8 : tt);
    chasenTurn(s, tp, 0); // turn the whisk before the hand looks for its handle
  } else {
    armL.pos.set(...HL);
    armR.pos.set(...HR);
    torso.rotation.set(0, 0, 0);
    legsObj.position.x = 0;
  }
  hostUpdate(s, tp, dt, pictures || poseUI.snapOnce);
  poseUI.snapOnce = false;
  if (!s.interactive) {
    applyShortfall(s, tp);
    chasenTurn(s, tp, 1);
  }
  if (s.interactive && seqI >= 0) {
    poseT = Math.min(1, poseT + dt / 0.9);
    const u = ease(poseT);
    setTeaFill(sipFillFrom + (sipFillTo - sipFillFrom) * u);
    const L = (a, b) => a + (b - a) * u;
    O.bowl.position.y = L(poseFrom[0], pose[0]);
    O.bowl.rotation.x = L(poseFrom[1], pose[1]);
    O.bowl.rotation.y = Math.PI + L(poseFrom[2], pose[2]);
    if (DRINK[seqI] && DRINK[seqI].btn === 'Bow') {
      const bowU = Math.sin(Math.min(1, poseT) * Math.PI);
      cam.phi = Math.min(1.45, 1.3 + bowU * 0.12);
    }
  }
  runTweens(dt);
  GUEST.update(dt); // after everything the guest's hands may hold on to has moved
  O.kamaWater.scale.set(1 + Math.sin(performance.now() / 400) * 0.01, 1, 1 - Math.sin(performance.now() / 400) * 0.01);
  O.steam.children.forEach((p, i) => {
    const k = ((performance.now() / 1000) * 0.5 + p.userData.o) % 1;
    p.position.set(Math.sin(k * 6 + i) * 0.02, k * 0.25, 0);
    p.material.opacity = 0.25 * (1 - k);
    p.scale.setScalar(0.6 + k);
  });
  cuMainFollow(); // Close-up follows the gestures (56-closeups)
  viewTick(dt); // the free band above the caption box, and the view fitted into it (01-framing)
  if (cam.goal) {
    const g = cam.goal,
      k = 1 - Math.pow(VIEW.slow > 0 && (g === VIEW.done || CU.mainFold) ? 0.06 : 0.001, dt);
    cam.target.lerp(g.target, k);
    cam.theta += (g.theta - cam.theta) * k;
    cam.phi += (g.phi - cam.phi) * k;
    cam.r += (g.r - cam.r) * k;
    if (Math.abs(cam.r - g.r) < 0.002 && cam.target.distanceTo(g.target) < 0.002) cam.goal = null;
  }
  applyCam();
  // foam slowly settles while the guest is whisking, so it takes real strokes to finish
  if (s.interactive && phase === 2 && !game.done && game.meter > 0) {
    game.meter = Math.max(0, game.meter - dt * 0.025);
    ui.meterFill.style.width = (game.meter * 100).toFixed(0) + '%';
  }
  secondary(dt);
}
applyTeacher();
openIntro(); // the page opens on the choice of teacher
resize();
resetRest();
hostObstacles();
goCam('guest');
viewCut();
applyCam();
loadStep(0);
playing = false;
frame();
window.__sado = {
  // tools: choose the teacher (rebuilds the avatar, restarts at step 1). The address can also say #teacher=ifu.
  setTeacher: (id) => {
    setTeacher(id);
    if (!intro.el.hidden) pickTeacher(id);
    loadStep(0);
    return TEACHER.id;
  },
  teacher: () => TEACHER.id,
  teacherName: () => TEACHER.name,
  tts: TTS,
  clickableCount: () => clickable.length, // stays the same across teacher changes (dispose() removes the old head)
  go: (i, time) => {
    paused = false;
    loadStep(i);
    if (time != null) {
      t = time;
      lineIdx = STEPS[step].lines.filter((l) => l[0] < time).length;
      if (lineIdx) showLine(teacherLines(step)[lineIdx - 1][1]);
      warmNext();
    }
  },
  // the lesson's clock and caption (tests)
  now: () => ({ step, t, lineIdx, playing, paused, finished, motion, masterView, line: displayedLine, caption: ui.line.textContent }),
  // freeze the scene at an exact moment (for screenshots and checks)
  hold: (i, time) => {
    closeupReplayEnd();
    if (step !== i) loadStep(i);
    t = time;
    paused = true;
    playing = !STEPS[step].interactive;
    finished = false;
  },
  setMotion: (m) => (motion = m),
  // run the scene forward without drawing (tests use this: software rendering is slow)
  tick: (seconds) => {
    for (let i = 0; i < seconds / 0.05; i++) advance(0.05);
  },
  // compute the scene at an exact moment without waiting for a frame, and return the skeleton numbers
  sample: (i, time, dt) => {
    closeupReplayEnd();
    if (step !== i) loadStep(i);
    t = time;
    paused = true;
    playing = !STEPS[step].interactive;
    finished = false;
    advance(dt || 0);
    return window.__sado.body();
  },
  cam,
  // the framing (01-framing): the free band in CSS pixels, where the target stands on the canvas, and a point of the scene on
  // the screen (stage coordinates or an object) as the learner sees it
  view: () => ({ ...viewBand(), y: VIEW.y, lens: VIEW.lens, subject: !!cam.subject }),
  frameOn,
  onScreen: (p) => {
    const v = p.isObject3D ? p.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3(p[0] * MX, p[1], p[2]),
      r = canvas.getBoundingClientRect();
    camera.updateMatrixWorld(true);
    v.project(camera);
    return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height, behind: v.z > 1 };
  },
  closeup: CU_API, // the gesture close-ups: state(), stats(), gestures(step), play(id), stop(), setTier(tier), setOn(on), still(step, id), guestStages()
  dbg: () => ({ phase, busy, tw: tweens.length, sw: O.sweets[0].position.toArray(), ka: O.kaishi.position.toArray() }),
  rig: RIG,
  guest: GUEST, // the guest's body and hands (25-guest-hands): play, contact, check, reach ...
  O,
  STEPS,
  fukusaPlan: fukusaToolPlan, // the fukusa hands' current plans (contact checks)
  fukusaPerf: fukusaToolPerf, // milliseconds spent in the fukusa update and settle
  fukusaTarget: () => fukusaTarget, // the cloth's exact target (mesh-local), before the settle
  // skeleton numbers for the current frame: bone lengths, how far each hand is from where it should be, how deep an arm cuts into the body
  body: () => {
    const S = RIG.S,
      r = (v) => +v.toFixed(4),
      out = { legs: S.legs, pitch: r(S.pitch || 0), lean: S.lean.toArray().map(r) };
    for (const side of [1, -1]) {
      const a = S.arms[side],
        g = S.legsOut[side],
        k = side > 0 ? 'L' : 'R';
      out[k] = { upper: r(a.shoulder.distanceTo(a.elbow)), fore: r(a.elbow.distanceTo(a.wrist)), short: r(a.clamp), cut: r(a.pen || 0), swivel: r(a.swivel), thigh: r(g.hip.distanceTo(g.knee)), shin: r(g.knee.distanceTo(g.ankle)), grip: a.grip.toArray().map(r), wrist: a.wrist.toArray().map(r), elbow: a.elbow.toArray().map(r) };
    }
    return out;
  },
};
