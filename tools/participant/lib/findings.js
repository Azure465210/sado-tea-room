// Automatic findings from one run's log. Every finding states the threshold used (for this persona), the measured value,
// the time and a screenshot, so that it can be checked by hand. Nothing here is an opinion: a finding is a recorded fact
// that crossed a stated line.
const round = (x, n = 1) => (x == null || isNaN(x) ? null : Math.round(x * 10 ** n) / 10 ** n);
const countWords = (s) => (String(s).match(/[A-Za-zÀ-ÿ0-9'’-]+/g) || []).length;
const countJa = (s) => (String(s).match(/[\u3040-\u30ff\u4e00-\u9fff]/g) || []).length;
const q = (s) => '“' + String(s).replace(/\s+/g, ' ').trim() + '”';
const short = (s, n = 70) => (String(s).length > n ? String(s).slice(0, n - 1) + '…' : String(s));
const ORDER = ['critical', 'high', 'medium', 'low', 'info'];

// seconds this persona needs to read a text (the same model the participant uses while it waits)
function readNeed(text, persona) {
  const r = persona.reading,
    ja = countJa(text),
    w = countWords(text);
  const s = ja > w * 2 ? (r.caption === 'ja' ? (ja / r.cpm) * 60 : 0.3) : (w / r.wpm) * 60;
  return s + 0.4;
}
function readableOf(cap, persona) {
  const isJa = (s) => countJa(s) > countWords(s) * 2;
  if (persona.reading.caption === 'ja') return isJa(cap.text) ? cap.text : cap.companion && isJa(cap.companion) ? cap.companion : cap.text;
  return isJa(cap.text) && cap.companion ? cap.companion : cap.text;
}

// ---- how the test machine did. The lesson clock is compared with the wall clock in windows of about five seconds; a
// measured time is not to be trusted where the clock ran outside 90 to 110 % or the page stood still for more than
// half a second (HOLD_MS), and the whole run is not when the clock ran below 75 % over all or the page stood still
// for more than five seconds at one time.
const HOLD_MS = 500;
function machine(log) {
  const fr = (log.frames || []).slice(1), // the first window holds the start of the page
    rates = fr.map((f) => f.clockRate).filter((x) => x != null).sort((a, b) => a - b),
    gaps = fr.map((f) => f.maxGapMs || 0),
    load = ((log.machine && log.machine.load) || []).map((x) => x.load1),
    drawn = fr.map((f) => f.drawnPerSecond).sort((a, b) => a - b);
  let sumR = 0,
    sumT = 0;
  for (const f of fr) {
    const dt = f.from == null ? 5 : f.t - f.from;
    if (f.clockRate != null) (sumR += f.clockRate * dt), (sumT += dt);
  }
  const m = {
    cpus: (log.machine && log.machine.cpus) || null,
    load: load.length ? { start: load[0], highest: Math.max(...load), mean: round(load.reduce((a, b) => a + b, 0) / load.length, 2) } : null,
    clock: rates.length ? { median: rates[rates.length >> 1], lowest: rates[0], highest: rates[rates.length - 1], overall: round(sumR / Math.max(0.01, sumT), 3) } : null,
    windows: fr.length,
    windowsOffPace: fr.filter((f) => f.clockRate != null && (f.clockRate < 0.9 || f.clockRate > 1.1)).length,
    windowsHeldUp: fr.filter((f) => (f.maxGapMs || 0) > HOLD_MS).length,
    longestHoldUpMs: gaps.length ? Math.max(...gaps) : null,
    drawnPerSecond: drawn.length ? { median: drawn[drawn.length >> 1], lowest: drawn[0], highest: drawn[drawn.length - 1] } : null,
    tooSlow: null,
  };
  if (log.meta.pacer !== 'off' && m.clock && m.clock.overall < 0.75) m.tooSlow = `the lesson clock ran at ${Math.round(m.clock.overall * 100)} % of real time over the whole run`;
  else if (m.longestHoldUpMs != null && m.longestHoldUpMs > 5000) m.tooSlow = `the page stood still for ${round(m.longestHoldUpMs / 1000)} s at one time`;
  const pct = (x) => Math.round(x * 100) + ' %';
  m.sentence =
    (m.cpus ? `The test machine has ${m.cpus} processor cores` : 'The test machine') +
    (m.load ? `; its load average (1 minute) was ${m.load.start} at the start and at most ${m.load.highest} during the run${m.cpus && m.load.highest > m.cpus ? ', which is more than it has cores' : ''}` : '') +
    '. ' +
    (m.clock ? `The lesson clock ran at ${pct(m.clock.lowest)} to ${pct(m.clock.highest)} of real time (typically ${pct(m.clock.median)}), and the page stood still for up to ${round(m.longestHoldUpMs / 1000, 2)} s at a time` : 'The pace of the lesson clock was not measured (the run was too short)') +
    (m.drawnPerSecond ? `; the picture was drawn ${m.drawnPerSecond.lowest} to ${m.drawnPerSecond.highest} times a second.` : '.');
  return m;
}
// the pace of the machine around one measurement that ran from t0 to t1 (seconds into the run)
function paceAround(log, t0, t1) {
  if (t0 == null) return null;
  if (t1 == null || t1 < t0) t1 = t0;
  const near = (log.frames || []).filter((f, i) => i > 0 && f.t >= t0 - 0.5 && (f.from == null ? f.t - 5 : f.from) <= t1 + 0.5);
  if (!near.length) return null;
  const rates = near.map((f) => f.clockRate).filter((x) => x != null),
    lo = Math.min(...rates),
    hi = Math.max(...rates),
    hold = Math.max(...near.map((f) => f.maxGapMs || 0)),
    why = [];
  if (lo < 0.9 || hi > 1.1) why.push(`the lesson clock ran at ${Math.round(lo * 100)} to ${Math.round(hi * 100)} % of real time`);
  if (hold > HOLD_MS) why.push(`the page stood still for ${round(hold / 1000, 2)} s`);
  return { clockRate: [lo, hi], holdUpMs: hold, reliable: !why.length, why: why.join(' and ') };
}
// how the run ended: one word for scripts (and an exit code), one sentence for people
function outcomeOf(log) {
  const m = log.meta,
    mach = machine(log);
  if (m.toolError) return { id: 'tool-error', exit: 4, text: 'The tool itself failed, so this run allows no conclusion about the page.' };
  if (mach.tooSlow) return { id: 'machine-too-slow', exit: 5, text: `The test machine was too slow (${mach.tooSlow}), so this run allows no conclusion about the page.` };
  if (m.gaveUp) return { id: 'gave-up', exit: 2, text: `The participant gave up in step ${m.gaveUp.step}.` };
  if (m.timeUp) return { id: 'time-limit', exit: 3, text: `The run was cut short by its own time limit of ${m.maxMinutes} minutes${m.endCardAt != null ? ', after the end card had been reached' : ', before the end card'}. That is no conclusion about the page: look at what the participant was doing when the time ran out, and run again with a longer limit.` };
  if (m.endCardAt == null) return { id: 'tool-error', exit: 4, text: 'The run ended before the end card without a reason on record. That is a fault of the tool, not a finding about the page.' };
  return { id: 'finished', exit: 0, text: 'The participant went through the lesson to the end card.' };
}

function findings(log, persona) {
  const F = [],
    fast = !!log.meta.fast,
    shots = log.shots || [],
    mach = machine(log),
    outcome = outcomeOf(log),
    cutShort = outcome.id === 'time-limit' || outcome.id === 'tool-error' || outcome.id === 'machine-too-slow';
  // a finding that rests on a measured time: was the machine keeping pace around it?
  const timed = (f, t0, t1) => {
    f.timeBased = true;
    const p = paceAround(log, t0, t1);
    if (!p) return f;
    f.timing = { clockRate: p.clockRate, holdUpMs: p.holdUpMs };
    if (!p.reliable) f.unreliable = `not reliable on this machine: around this measurement ${p.why}`;
    return f;
  };
  const shotAt = (t) => {
    if (t == null || !shots.length) return null;
    // the screenshot taken closest to that moment (prefer one taken just after it)
    let best = null,
      bestD = Infinity;
    for (const s of shots) {
      const d = s.t >= t ? s.t - t : (t - s.t) * 1.5;
      if (d < bestD) (bestD = d), (best = s);
    }
    return best ? best.n : null;
  };
  const add = (f) => {
    f.id = f.type + '-' + (F.filter((x) => x.type === f.type).length + 1);
    if (f.shot == null && f.t != null) f.shot = shotAt(f.t);
    if (f.shot != null) f.screenshot = 'shots/' + String(f.shot).padStart(3, '0') + '.png';
    F.push(f);
  };
  // for a figure taken over many lines (a median): not reliable when the machine was out of pace in more than half of
  // the windows it was taken in
  const timedOverRun = (f) => {
    f.timeBased = true;
    if (mach.windows && Math.max(mach.windowsOffPace, mach.windowsHeldUp) > mach.windows / 2) f.unreliable = `not reliable on this machine: in ${Math.max(mach.windowsOffPace, mach.windowsHeldUp)} of ${mach.windows} five-second windows the lesson clock was off pace or the page stood still for more than ${HOLD_MS / 1000} s`;
    return f;
  };
  const ev = (type) => (log.events || []).filter((e) => e.type === type);
  const mainSteps = (log.steps || []).filter((s) => (s.mode || 'main') === 'main');
  const expected = (log.meta.truthSteps || []).length || Math.max(9, ...mainSteps.map((s) => s.n));
  const reachedSet = [...new Set(mainSteps.map((s) => s.n))].sort((a, b) => a - b);
  const lastStep = reachedSet.length ? reachedSet[reachedSet.length - 1] : 0;
  const endCard = log.meta.endCardAt != null;

  // ---- 1. did the participant get through?
  if (log.meta.gaveUp) add({ type: 'gave-up', severity: 'critical', title: `Gave up in step ${log.meta.gaveUp.step}`, detail: `The participant stopped the visit: ${log.meta.gaveUp.reason}.`, threshold: `patience ${persona.patience.seconds} s, then at most six controls tried${persona.patience.giveUp ? `, giving up after ${persona.patience.giveUp} s` : ''}; a task that cannot be done by any way the page names ends the visit at once`, measured: `gave up at ${round(log.meta.gaveUp.t)} s`, t: log.meta.gaveUp.t, step: log.meta.gaveUp.step });
  // a run that was cut short (its own time limit, a fault of the tool, a machine that was too slow) is no finding about
  // the page: it is said once, as such
  if (outcome.id === 'time-limit') add({ type: 'run-cut-short', severity: 'info', title: `The run was cut short by its own time limit (${log.meta.maxMinutes} minutes): no conclusion`, detail: `It stopped in step ${lastStep}${endCard ? ', after the end card' : ', before the end card'}. This says nothing about the page by itself: read the last entries of the time line to see what the participant was doing, and run again with a longer --max-minutes.`, threshold: 'the run ends by itself (end card, or the participant gives up)', measured: `stopped at ${round(log.meta.seconds)} s`, t: log.meta.seconds, step: lastStep });
  else if (outcome.id === 'tool-error' && !ev('tool-error').length) add({ type: 'tool-error', severity: 'info', title: 'The run ended before the end card without a reason on record', detail: outcome.text, threshold: '-', measured: '-', t: log.meta.seconds, step: lastStep });
  const missed = [];
  for (let n = 1; n <= expected; n++) if (!reachedSet.includes(n)) missed.push(n);
  if (missed.length && reachedSet.length) add({ type: 'step-not-reached', severity: cutShort ? 'info' : missed.some((n) => n < lastStep) ? 'medium' : 'high', title: `Step${missed.length > 1 ? 's' : ''} ${missed.join(', ')} not reached`, detail: cutShort ? 'The run was cut short before these steps (no conclusion about the page).' : missed.some((n) => n < lastStep) ? 'The participant jumped over these steps.' : 'The visit ended before these steps.', threshold: `${expected} steps`, measured: `reached: ${reachedSet.join(', ')}`, t: log.meta.seconds, step: lastStep });

  // ---- 2. stuck moments and dead clicks
  for (const k of log.stuck || []) {
    const n = k.tried.length,
      tries = !n ? 'no control was tried' : n === 1 && !k.dead ? (k.resolved ? 'the first control I tried got me going again' : 'one control tried') : `${k.dead} of the ${n} controls I tried did nothing`;
    add(timed({ type: 'stuck', severity: k.gaveUp ? 'critical' : 'high', title: `Stuck in step ${k.step}: nothing told me what to do`, detail: `${k.reason}. Waited from ${k.from} s; then tried: ${n ? k.tried.map(q).join(', ') : 'nothing'}${k.resolved ? `; got going again at ${k.resolved} s` : k.gaveUp ? '; gave up' : ''}.`, threshold: `no cue for what to do next for ${fast ? 'the quick-run patience (at most 8 s)' : persona.patience.seconds + ' s (this persona’s patience)'}`, measured: `${round(k.noticed - k.from)} s without a cue${k.seconds ? `, ${k.seconds} s until it went on` : ''}; ${tries}`, t: k.noticed, step: k.step, shot: k.shot }, k.from, k.noticed));
  }
  for (const a of (log.actions || []).filter((x) => x.dead)) {
    const w = a.waited == null ? 1.8 : a.waited;
    add(timed({ type: 'dead-click', severity: 'medium', title: `Nothing happened after I ${a.verb} ${a.label ? q(short(a.label, 40)) : ''}`.trim(), detail: `Within ${w} s nothing happened that could be tied to it: no change of the control itself, of its panel, of a window, of the step or of the task, and no speech that began or stopped. (Caption lines and progress bars that were running anyway are not counted.) Why I did it: ${a.why}.`, threshold: `an effect that can be tied to the click, tap or key press within ${w} s (the wait used here; it is 1.8 s, 1.2 s in a quick run, and longer when the machine holds the page up)`, measured: `no such effect within ${w} s`, t: a.t, step: a.step, shot: a.shot }, a.t, a.effectAt));
  }
  const movedAway = ev('moved');
  if (movedAway.length) add({ type: 'control-moved-before-press', severity: 'low', title: `${movedAway.length} time${movedAway.length > 1 ? 's' : ''} a control moved or went away just as I was about to press it`, detail: `${movedAway[0].what.charAt(0).toUpperCase() + movedAway[0].what.slice(1)}. (The tool takes a screenshot before each press, about a second on this machine; a learner needs a moment to move the hand, too. Nothing was pressed.)`, threshold: 'a control stays where it is between aiming and pressing', measured: `${movedAway.length} time(s)`, t: movedAway[0].t, step: movedAway[0].step, shot: movedAway[0].shot, items: movedAway.map((e) => ({ t: e.t, step: e.step, what: e.what })) });

  // ---- 3. the interactive stages
  const stages = (log.stages || []).map((s) => {
    const p = paceAround(log, s.from, s.doneAt == null ? s.from : s.doneAt);
    return { n: s.n, step: s.step, instruction: s.instruction, readable: s.readable || s.instruction, how: s.how.join(' + ') || 'nothing', secondsToFirstAction: s.firstActionAt == null ? null : round(s.firstActionAt - s.from), seconds: s.seconds == null ? null : s.seconds, actions: s.actions, strokes: s.strokes || undefined, strokesOffTheBowl: s.strokesOffTheBowl || undefined, wrongAttempts: s.wrong, buttons: s.buttons, done: s.doneAt != null, blocked: s.blocked || undefined, timeUnreliable: p && !p.reliable ? p.why : undefined };
  });
  for (const s of log.stages || []) {
    if (s.wrong > 0) add({ type: 'wrong-attempts', severity: 'medium', title: `${s.wrong} attempt${s.wrong > 1 ? 's' : ''} without effect at the task ${q(short(s.readable || s.instruction, 60))}`, detail: `From the instruction appearing to the task being done: ${s.seconds == null ? 'not done' : s.seconds + ' s'}; ${s.actions} actions (${s.how.join(' + ')}). Counted: presses without effect, strokes on the place the instruction pointed to that did nothing, and controls tried while stuck.${s.workedOff ? ` It worked when I moved to ${s.workedOff}.` : ''}`, threshold: 'no attempt without effect', measured: `${s.wrong} without effect of ${s.actions}`, t: s.from, step: s.step });
    if (s.doneAt == null && !endCard) add({ type: 'task-not-done', severity: cutShort ? 'info' : 'high', title: `Task ${cutShort ? 'open when the run was cut short' : 'not completed'}: ${q(short(s.readable || s.instruction, 60))}`, detail: cutShort ? 'The run was cut short while this task was still open (no conclusion about the page).' : 'The visit ended while this task was still open.', threshold: 'every task of “Your turn” is completed', measured: `${s.actions} actions, not completed`, t: s.from, step: s.step });
    if (s.blocked) add({ type: 'task-blocked', severity: 'critical', title: `The task could not be done by any way the page names: ${q(short(s.readable || s.instruction, 60))}`, detail: `${s.blocked.charAt(0).toUpperCase() + s.blocked.slice(1)}. ${s.strokes ? s.strokes + ' strokes were made. ' : ''}No unrelated control was pressed to get out of it.`, threshold: 'a task can be done the way its instruction says', measured: `${s.actions} actions, blocked`, t: s.from, step: s.step });
  }

  // ---- 4. captions: time on screen against the time this persona needs to read them
  const caps = (log.captions || []).filter((c) => c.to != null && c.endedBy === 'page');
  const shortCaps = [],
    withVoice = []; // lines that stayed until their speech had ended: they follow the voice
  for (const c of caps) {
    const text = readableOf(c, persona),
      need = readNeed(text, persona);
    if (c.seconds >= need * 0.9) continue;
    const p = paceAround(log, c.from, c.to),
      item = { n: c.n, step: c.step, text, onScreen: c.seconds, need: round(need), ratio: round(c.seconds / need, 2), t: c.from, unreliable: p && !p.reliable ? p.why : undefined },
      spoken = (log.narration || []).filter((l) => l.caption === c.n && l.start != null && l.end != null && !l.cut),
      speechEnd = spoken.length ? Math.max(...spoken.map((l) => l.end)) : null;
    if (persona.voice && speechEnd != null && c.to >= speechEnd - 0.3) withVoice.push(Object.assign(item, { speech: round(speechEnd - Math.min(...spoken.map((l) => l.start))) }));
    else shortCaps.push(item);
  }
  const byStep = new Map();
  for (const c of shortCaps) byStep.set(c.step, (byStep.get(c.step) || []).concat(c));
  const readLine = `on screen for at least 90 % of this persona's reading time (${persona.reading.caption === 'ja' ? persona.reading.cpm + ' characters' : persona.reading.wpm + ' words'} a minute, plus 0.4 s)`;
  for (const [step, list] of byStep) {
    // decided by the lines measured while the machine kept pace, when there are any
    const sound = list.filter((x) => !x.unreliable),
      worst = (sound.length ? sound : list).slice().sort((a, b) => a.ratio - b.ratio)[0];
    const f = { type: 'caption-too-short', severity: worst.ratio < 0.5 ? 'high' : worst.ratio < 0.75 ? 'medium' : 'low', title: `Step ${step}: ${list.length} caption line${list.length > 1 ? 's' : ''} gone before I could read ${list.length > 1 ? 'them' : 'it'}`, detail: `Shortest: ${q(short(worst.text, 80))} was on screen ${worst.onScreen} s; reading it takes me about ${worst.need} s.${persona.voice ? ' The line left before its speech had ended, or was not spoken.' : ' This persona has the voice off and reads only.'}`, threshold: readLine, measured: `${worst.onScreen} s on screen against ${worst.need} s needed (${Math.round(worst.ratio * 100)} %)`, t: worst.t, step, items: list, timeBased: true };
    if (!sound.length) f.unreliable = `not reliable on this machine: around this measurement ${worst.unreliable}`;
    add(f);
  }
  if (withVoice.length) {
    // said once for the whole visit: the caption stays exactly as long as its speech, which is shorter than this persona's
    // reading time. A learner who listens is served; one who only reads at this speed is not.
    const sound = withVoice.filter((x) => !x.unreliable),
      worst = (sound.length ? sound : withVoice).slice().sort((a, b) => a.ratio - b.ratio)[0];
    const f = { type: 'captions-follow-voice', severity: 'low', title: `Captions follow the voice and are too quick to read alone (${withVoice.length} of ${caps.length} lines)`, detail: `These lines stayed until their speech had ended, and that was shorter than this persona's reading time. For example ${q(short(worst.text, 80))}: on screen ${worst.onScreen} s, speech ${worst.speech} s, reading it takes about ${worst.need} s. A learner who listens gets every line; one who reads without the sound at this speed does not.`, threshold: readLine + '; reported once, as low, when the line stayed until its speech had ended', measured: `${withVoice.length} lines; shortest ${worst.onScreen} s against ${worst.need} s needed (${Math.round(worst.ratio * 100)} %)`, t: worst.t, step: worst.step, items: withVoice, timeBased: true };
    if (!sound.length) f.unreliable = `not reliable on this machine: around this measurement ${worst.unreliable}`;
    add(f);
  }

  // ---- 5. narration
  const lines = (log.narration || []).filter((l) => l.start != null || l.never || /^refused/.test(l.how || ''));
  const started = lines.filter((l) => l.start != null);
  const cutByMe = started.filter((l) => l.cut && l.cutBy),
    cutByPage = started.filter((l) => l.cut && !l.cutBy);
  const actionOf = (n) => (log.actions || []).find((a) => a.n === n) || {};
  if (!fast && cutByMe.length) {
    const groups = new Map();
    for (const l of cutByMe) {
      const a = actionOf(l.cutBy),
        key = /^next$/i.test(a.label) ? 'pressing Next' : /\?$/.test(a.label) ? 'asking a question' : `when I ${a.verb} ${q(short(a.label, 30))}`;
      groups.set(key, (groups.get(key) || []).concat(l));
    }
    for (const [key, list] of groups) {
      const l = list[0];
      add(timed({ type: 'speech-cut-by-my-action', severity: persona.next.waitForSpeech ? 'medium' : 'low', title: `Speech was cut off ${list.length} time${list.length > 1 ? 's' : ''} ${/^when/.test(key) ? key : 'by ' + key}`, detail: `For example ${l.captionText ? 'the line ' + q(short(l.captionText, 70)) : l.text ? q(short(l.text, 70)) : 'a line'} stopped after ${round(l.end - l.start)} s of ${l.full} s. ${persona.next.waitForSpeech ? 'This persona waits for a line to finish before acting, so either the page asked for the action while speech was still running, or the speech began while the participant was already acting.' : 'This persona does not wait for speech.'}`, threshold: 'a spoken line plays to its end when the participant behaves as the persona normally does', measured: `${list.length} line(s) cut; first: ${round(l.end - l.start)} s of ${l.full} s`, t: l.end, step: l.step, items: list.map((x) => ({ t: x.end, step: x.step, line: x.captionText || x.text || '', played: round(x.end - x.start), full: x.full })) }, l.start, l.end));
    }
  }
  if (cutByPage.length) {
    const l = cutByPage[0];
    add({ type: 'speech-cut-by-page', severity: 'medium', title: `The page cut off its own speech ${cutByPage.length} time${cutByPage.length > 1 ? 's' : ''}`, detail: `No action of mine was near. First: ${l.captionText ? 'the line ' + q(short(l.captionText, 70)) : l.after ? `the speech that followed when I ${l.after.verb} ${q(short(l.after.label, 40))}` : l.text ? q(short(l.text, 70)) : 'a line'} stopped after ${round(l.end - l.start)} s of ${l.full} s${l.emulated ? ' (browser voice: its length here is nominal)' : ''}.`, threshold: 'a spoken line plays to its end unless the participant interrupts it', measured: `${cutByPage.length} line(s) cut by the page`, t: l.end, step: l.step, items: cutByPage.map((x) => ({ t: x.end, step: x.step, line: x.captionText || x.text || (x.after ? 'after ' + x.after.label : ''), played: round(x.end - x.start), full: x.full })) });
  }
  if (persona.voice) {
    const spoken = new Set(started.map((l) => l.caption).filter((n) => n != null));
    // (a line that only came back when a window over it was closed is not a new line: it needs no second reading)
    const silentCaps = (log.captions || []).filter((c) => !c.back && !spoken.has(c.n) && (c.to == null ? log.meta.seconds - c.from : c.seconds) >= 1.5 && !(c.endedBy === 'me' && c.seconds < 2.5));
    if (silentCaps.length) {
      const c = silentCaps[0];
      add(timed({ type: 'line-not-spoken', severity: 'high', title: `${silentCaps.length} caption line${silentCaps.length > 1 ? 's were' : ' was'} never spoken`, detail: `The voice was on, and no speech started with these captions. First: ${q(short(c.text, 80))} (step ${c.step}).`, threshold: 'with the voice on, speech starts within 0.7 s of every caption line', measured: `${silentCaps.length} of ${(log.captions || []).length} caption lines without speech`, t: c.from, step: c.step, items: silentCaps.map((x) => ({ t: x.from, step: x.step, text: x.text })) }, c.from, c.from + 1.5));
    }
  } else if (started.length) {
    const l = started[0];
    add({ type: 'speech-with-voice-off', severity: 'medium', title: `Speech was played ${started.length} time${started.length > 1 ? 's' : ''} although the voice was switched off`, detail: `First at ${l.start} s${l.captionText ? ' with the caption ' + q(short(l.captionText, 60)) : ''}.`, threshold: 'no speech when the participant has switched the voice off', measured: `${started.length} line(s)`, t: l.start, step: l.step });
  }
  const refused = (log.narration || []).filter((l) => l.never || /^refused|^failed/.test(l.how || ''));
  if (refused.length) add({ type: 'speech-failed', severity: 'high', title: `${refused.length} line${refused.length > 1 ? 's' : ''} could not be played`, detail: `The browser refused or failed: ${[...new Set(refused.map((l) => l.how))].join('; ')}.`, threshold: 'every line the page starts is played', measured: `${refused.length} failed`, t: refused[0].requested, step: refused[0].step });
  const sorted = started.slice().sort((a, b) => a.start - b.start);
  const overlaps = [];
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1],
      b = sorted[i];
    if (a.end != null && b.start < a.end - 0.15) overlaps.push({ t: b.start, step: b.step, seconds: round(Math.min(a.end, b.end == null ? a.end : b.end) - b.start, 2), first: a.captionText || a.text || '', second: b.captionText || b.text || '' });
  }
  if (overlaps.length) add(timed({ type: 'overlapping-speech', severity: 'medium', title: `Two voices at once, ${overlaps.length} time${overlaps.length > 1 ? 's' : ''}`, detail: `First: ${q(short(overlaps[0].second, 60))} began ${overlaps[0].seconds} s before ${q(short(overlaps[0].first, 60))} had ended.`, threshold: 'no two spoken lines overlap by more than 0.15 s', measured: `${overlaps.length} overlaps, longest ${Math.max(...overlaps.map((o) => o.seconds))} s`, t: overlaps[0].t, step: overlaps[0].step, items: overlaps }, overlaps[0].t, overlaps[0].t + overlaps[0].seconds));
  // (a line stopped within its first second has not reached its first sound yet: that is a cut, not silence)
  const silent = started.filter((l) => l.clipSilent || (l.outputSilent && l.end != null && l.end - l.start >= 1));
  if (silent.length) add({ type: 'silent-narration', severity: 'high', title: `${silent.length} spoken line${silent.length > 1 ? 's' : ''} carried no sound`, detail: `The page started ${silent.length} of ${started.length} recorded lines, and ${silent.some((l) => l.clipSilent) ? 'the clips contain only silence' : 'nothing above −74 dBFS reached the audio output'}. First: ${q(short(silent[0].captionText || '', 70))}.`, threshold: 'a started line reaches the output above −60 LUFS', measured: `${silent.length} silent of ${started.length}`, t: silent[0].start, step: silent[0].step });

  // ---- 6. loudness and delay of the recorded voice
  const A = (log.audio && log.audio.facts) || {},
    S = A.summary || {};
  if (S.recordedLines && S.playedLufsMedian != null && !silent.length) {
    const d = S.playedLufsMedian - A.reference.lufs;
    const firstRec = started.find((l) => l.api !== 'speech-synthesis') || started[0];
    if (d <= -4) add({ type: 'voice-too-quiet', severity: d <= -8 ? 'high' : 'medium', title: `The recorded voice is about ${Math.abs(Math.round(d))} dB quieter than normal speech level`, detail: (A.plain || []).slice(0, 2).join(' '), threshold: `within 4 dB of ${A.reference.lufs} LUFS (${A.reference.why})`, measured: `${S.playedLufsMedian} LUFS as played (clip files: ${S.clipLufsMedian} LUFS)`, t: firstRec.start, step: firstRec.step });
    if (S.playedLufsRange && S.playedLufsRange[1] - S.playedLufsRange[0] > 6) add({ type: 'voice-uneven', severity: 'medium', title: 'The spoken lines differ in loudness', detail: `From ${S.playedLufsRange[0]} to ${S.playedLufsRange[1]} LUFS between lines.`, threshold: 'all lines within 6 dB of each other', measured: `${round(S.playedLufsRange[1] - S.playedLufsRange[0])} dB spread`, t: firstRec.start, step: firstRec.step });
    if (S.bitrateKbps && S.bitrateKbps < 48) add({ type: 'voice-low-bitrate', severity: 'medium', title: `The voice clips are only ${S.bitrateKbps} kbit/s`, detail: `MP3 speech below about 48 kbit/s sounds rough (${S.codec}, ${S.sampleRate} Hz, ${S.channels === 1 ? 'mono' : 'stereo'}).`, threshold: '48 kbit/s or more', measured: `${S.bitrateKbps} kbit/s`, t: firstRec.start, step: firstRec.step });
    if (S.captionToSoundMedian != null && S.captionToSoundMedian > 0.7) add(timedOverRun({ type: 'voice-late', severity: 'medium', title: `Sound begins ${S.captionToSoundMedian} s after the caption`, detail: `Typical line; the longest wait was ${S.captionToSoundMax} s. The clips start with ${S.leadSilenceMedian} s of silence.`, threshold: 'sound within 0.7 s of the caption', measured: `${S.captionToSoundMedian} s (median)`, t: firstRec.start, step: firstRec.step }));
  }

  // ---- 7. text size and contrast
  const texts = Object.entries(log.seenTexts || {}).map(([text, v]) => Object.assign({ text }, v));
  const small = texts.filter((x) => x.fontPx < 12 && x.text.replace(/\s/g, '').length >= 2).sort((a, b) => a.fontPx - b.fontPx);
  if (small.length) add({ type: 'small-text', severity: small.some((x) => x.fontPx < 10) ? 'medium' : 'low', title: `${small.length} piece${small.length > 1 ? 's' : ''} of text smaller than 12 px`, detail: `Smallest: ${q(short(small[0].text, 60))} at ${small[0].fontPx} px${persona.device.zoom ? ` (CSS pixels; this persona zooms to ${persona.device.zoom * 100} %, so ${round(small[0].fontPx * persona.device.zoom)} px on the screen)` : ''}.`, threshold: 'text of 12 CSS px or more', measured: `${small[0].fontPx} px (smallest)`, t: small[0].first, step: small[0].step, items: small.slice(0, 25).map((x) => ({ text: short(x.text, 80), px: x.fontPx, step: x.step, where: x.region || '' })) });
  const capContrast = (log.captions || []).filter((c) => c.contrast);
  const lowCaps = capContrast.filter((c) => c.contrast.median < 4.5);
  if (lowCaps.length) {
    const w = lowCaps.slice().sort((a, b) => a.contrast.median - b.contrast.median)[0];
    add({ type: 'caption-contrast', severity: 'high', title: `Caption contrast below 4.5:1 (${lowCaps.length} of ${capContrast.length} lines measured)`, detail: `Lowest: ${q(short(w.text, 70))} at ${w.contrast.median}:1: text colour rgb(${w.contrast.text.join(', ')}) on a measured background of rgb(${(w.contrast.background || []).join(', ')}).`, threshold: '4.5:1 between the caption text and the pixels drawn behind it (WCAG AA for normal text)', measured: `${w.contrast.median}:1`, t: w.from, step: w.step, shot: w.contrast.shot, items: lowCaps.slice(0, 20).map((c) => ({ text: short(c.text, 80), contrast: c.contrast.median, lowest: c.contrast.lowest, step: c.step })) });
  }
  const lowTexts = texts.filter((x) => x.contrast && (x.contrast.median < 4.5 || (x.contrast.lowest < 3 && x.contrast.partsBelow / x.contrast.parts >= 0.25)) && !(log.captions || []).some((c) => c.text === x.text)).sort((a, b) => a.contrast.lowest - b.contrast.lowest);
  if (lowTexts.length) {
    const w = lowTexts[0];
    add({ type: 'low-contrast-text', severity: 'medium', title: `${lowTexts.length} hint${lowTexts.length > 1 ? 's' : ''} or label${lowTexts.length > 1 ? 's' : ''} hard to read against the background`, detail: `Worst: ${q(short(w.text, 70))}: ${w.contrast.median}:1 over most of its length and ${w.contrast.lowest}:1 at its worst part (${w.contrast.partsBelow} of ${w.contrast.parts} parts below 4.5:1). Text that lies directly on the 3D picture changes contrast with whatever is behind it.`, threshold: '4.5:1 over the text, and no quarter of it below 3:1', measured: `${w.contrast.median}:1 typical, ${w.contrast.lowest}:1 worst part`, t: w.first, step: w.step, shot: w.contrast.shot, items: lowTexts.slice(0, 20).map((x) => ({ text: short(x.text, 80), contrast: x.contrast.median, lowest: x.contrast.lowest, step: x.step })) });
  }
  const cut = texts.filter((x) => x.clipped || x.offscreen);
  if (cut.length) add({ type: 'text-cut-off', severity: 'low', title: `${cut.length} piece${cut.length > 1 ? 's' : ''} of text cut off at the side of its box or of the screen`, detail: `For example ${q(short(cut[0].text, 70))}.`, threshold: 'all of a text is inside its box and the screen', measured: `${cut.length} cut off`, t: cut[0].first, step: cut[0].step, items: cut.slice(0, 15).map((x) => ({ text: short(x.text, 80), step: x.step })) });
  // text cut off below or above by a box that clips or scrolls: answers the participant asked for first
  const cutAnswers = log.cutAnswers || [];
  if (cutAnswers.length) {
    const w = cutAnswers.slice().sort((a, b) => b.hiddenLines - a.hiddenLines)[0];
    add({ type: 'answer-cut-off', severity: 'medium', title: `${cutAnswers.length} answer${cutAnswers.length > 1 ? 's were' : ' was'} cut off by the box ${cutAnswers.length > 1 ? 'they appear' : 'it appears'} in`, detail: `After ${q(short(w.question, 50))}, ${w.hiddenLines} of ${w.lines} lines of ${w.under ? 'the text in the answer’s column (the answer and what stands under it)' : 'the answer'} were hidden below the edge of a box ${w.boxHeight} px high. I could read ${q(short(w.visible, 110))} and then ${w.scrolled || 'did not scroll'}${w.afterScroll ? `; after that I could read ${q(short(w.afterScroll, 110))}` : ''}. Nothing on screen says that the box scrolls.`, threshold: 'an answer is readable in full without scrolling inside a box', measured: `${w.hiddenLines} of ${w.lines} lines hidden in a box ${w.boxHeight} px high`, t: w.t, step: w.step, items: cutAnswers.map((x) => ({ question: x.question, step: x.step, hiddenLines: x.hiddenLines, lines: x.lines, boxHeight: x.boxHeight, scrolled: x.scrolled, visible: short(x.visible, 120) })) });
  }
  const cutOther = (log.cutTexts || []).filter((x) => !cutAnswers.some((a) => a.step === x.step && (a.visible || '').includes(x.visible.slice(0, 40))));
  if (cutOther.length) {
    const w = cutOther.slice().sort((a, b) => b.hiddenLines - a.hiddenLines)[0];
    add({ type: 'text-cut-off-in-box', severity: 'low', title: `${cutOther.length} piece${cutOther.length > 1 ? 's' : ''} of text cut off below or above by the box ${cutOther.length > 1 ? 'they are' : 'it is'} in`, detail: `For example ${q(short(w.visible, 80))}: ${w.hiddenLines} of ${w.lines} lines were outside a box ${w.boxHeight} px high${w.scrolls ? ' that scrolls' : ' that does not scroll'}${w.region ? ` (in the panel ${q(w.region)})` : ''}. Only the visible lines were read.`, threshold: 'all lines of a text are inside its box', measured: `${w.hiddenLines} of ${w.lines} lines hidden`, t: w.t, step: w.step, items: cutOther.slice(0, 15).map((x) => ({ text: short(x.visible, 80), step: x.step, hiddenLines: x.hiddenLines, lines: x.lines, boxHeight: x.boxHeight, scrolls: x.scrolls })) });
  }

  // ---- 8. touch targets (the size is that of the area a finger can use: a tick box counts with its label)
  const controls = Object.values(log.seenControls || {}).filter((c) => c.usable);
  if (persona.device.touch) {
    const least = (c) => Math.min(c.width, c.height),
      size = (c) => `${Math.round(c.width)} × ${Math.round(c.height)} px`,
      sortSmall = (a, b) => (b.used > 0 ? 1 : 0) - (a.used > 0 ? 1 : 0) || least(a) - least(b),
      name = (c) => c.shown || c.name,
      item = (c) => ({ name: short(name(c), 60), width: Math.round(c.width), height: Math.round(c.height), used: c.used, where: c.region || c.group || '', leavesTheLesson: c.leaves ? true : undefined });
    const under24 = controls.filter((c) => least(c) < 24).sort(sortSmall),
      under44 = controls.filter((c) => least(c) >= 24 && least(c) < 44).sort(sortSmall);
    if (under24.length) {
      const used = under24.filter((c) => c.used > 0),
        w = under24[0];
      add({ type: 'small-touch-target', severity: used.length ? 'high' : 'medium', title: `${under24.length} touch target${under24.length > 1 ? 's' : ''} smaller than 24 px${used.length ? `, ${used.length} of them needed to get through` : ''}`, detail: `${used.length ? 'Smallest that I needed' : 'Smallest'}: ${q(short(name(w), 40))} at ${size(w)}.${used.length > 1 ? ' Also needed: ' + used.slice(1).map((c) => `${q(short(name(c), 30))} ${size(c)}`).join(', ') + '.' : ''}`, threshold: 'at least 24 × 24 CSS px: the minimum of WCAG 2.2, success criterion 2.5.8 Target Size (Minimum), level AA', measured: `${size(w)}`, t: w.first, step: w.step, items: under24.slice(0, 40).map(item) });
    }
    if (under44.length) {
      const used = under44.filter((c) => c.used > 0),
        w = under44[0];
      add({ type: 'touch-target-under-44', severity: used.length ? 'medium' : 'low', title: `${under44.length} touch target${under44.length > 1 ? 's' : ''} between 24 and 44 px${used.length ? `, ${used.length} of them needed to get through` : ''}`, detail: `${used.length ? 'Smallest that I needed' : 'Smallest'}: ${q(short(name(w), 40))} at ${size(w)}.${used.length > 1 ? ' Also needed: ' + used.slice(1).map((c) => `${q(short(name(c), 30))} ${size(c)}`).join(', ') + '.' : ''} These pass the minimum (24 px) and miss the recommended size.`, threshold: '44 × 44 CSS px is recommended, not required: WCAG 2.2, success criterion 2.5.5 Target Size (Enhanced), level AAA, and the 44 pt of Apple’s Human Interface Guidelines', measured: `${size(w)}`, t: w.first, step: w.step, items: under44.slice(0, 40).map(item) });
    }
  }

  // ---- 9. keyboard
  if (persona.input === 'keyboard') {
    const unreachable = new Map();
    for (const a of log.tabAudits || []) for (const n of a.unreachable) unreachable.set(n, a);
    for (const u of log.keyboardUnreachable || []) unreachable.set(u.name, { where: `step ${u.step}`, t: u.t, step: u.step, needed: u.needed });
    if (unreachable.size) {
      const first = [...unreachable.values()][0];
      add({ type: 'keyboard-unreachable', severity: [...unreachable.values()].some((x) => x.needed) ? 'critical' : 'high', title: `${unreachable.size} control${unreachable.size > 1 ? 's' : ''} cannot be reached with the Tab key`, detail: [...unreachable].map(([n, a]) => `${q(short(n, 40))} (${a.where})`).join('; ') + '.', threshold: 'every visible control is reached by pressing Tab', measured: `${unreachable.size} never focused`, t: first.t, step: first.step, items: [...unreachable].map(([n, a]) => ({ name: n, where: a.where })) });
    }
    const noMark = Object.values(log.focus || {}).filter((f) => f.visibleMark === false);
    if (noMark.length) add({ type: 'no-focus-mark', severity: 'high', title: `${noMark.length} control${noMark.length > 1 ? 's' : ''} show no visible mark when they have keyboard focus`, detail: noMark.map((f) => q(short(f.name || `(unnamed ${f.kind})`, 40))).join(', ') + '.', threshold: 'a focused control shows an outline or a shadow, or is drawn differently from when it has no focus', measured: `${noMark.length} without a mark of ${Object.keys(log.focus || {}).length} focused`, t: noMark[0].first, step: noMark[0].step, items: noMark.map((f) => ({ name: f.name, kind: f.kind })) });
    const unnamed = Object.values(log.focus || {}).filter((f) => !f.name);
    if (unnamed.length) add({ type: 'unnamed-control', severity: 'medium', title: `${unnamed.length} focusable control${unnamed.length > 1 ? 's have' : ' has'} no name`, detail: `A ${unnamed[0].kind} without text or label takes keyboard focus.`, threshold: 'every control has a readable name', measured: `${unnamed.length} unnamed`, t: unnamed[0].first, step: unnamed[0].step });
  }

  // ---- 10. layout: covered or blocked controls, sideways scrolling
  for (const l of log.layout || []) {
    if (l.kind === 'sideways-scroll') add({ type: 'sideways-scroll', severity: 'medium', title: 'The page is wider than the screen', detail: `The page is ${l.pageWidth} px wide in a ${l.viewport} px window, so it scrolls sideways.`, threshold: 'no horizontal scrolling', measured: `${l.pageWidth - l.viewport} px too wide`, t: l.first, step: l.step });
    else if (l.kind === 'blocked') add({ type: 'control-blocked', severity: 'high', title: `${q(short(l.name, 40))} can be seen but not pressed`, detail: `Something invisible lies over it and takes the click or tap: ${l.by}. Seen at ${l.looks} looks from ${round(l.first)} s to ${round(l.last)} s.`, threshold: 'a visible control receives the click at its own position', measured: 'click lands on another element', t: l.first, step: l.step });
    else if (l.kind === 'covered') add({ type: 'control-covered', severity: 'high', title: `${q(short(l.name, 40))} is hidden behind something else`, detail: `Covered by ${l.by} while the controls around it were free. Seen at ${l.looks} looks from ${round(l.first)} s to ${round(l.last)} s.`, threshold: 'no control is covered by another element', measured: 'covered at all five points checked', t: l.first, step: l.step });
    else if (l.kind === 'partly-covered' && l.looks >= 3) add({ type: 'control-partly-covered', severity: 'medium', title: `${q(short(l.name, 40))} is partly covered`, detail: `Part of it lies under ${l.by}. Seen at ${l.looks} looks from ${round(l.first)} s to ${round(l.last)} s.`, threshold: 'no control is partly covered', measured: 'one or more of five points covered', t: l.first, step: l.step });
    else if (l.kind === 'off-screen-sideways') add({ type: 'control-off-screen', severity: 'medium', title: `${q(short(l.name, 40))} reaches past the edge of the screen`, detail: `Its box runs from x = ${Math.round(l.rect.x)} to ${Math.round(l.rect.x + l.rect.width)} px.`, threshold: 'controls lie inside the screen', measured: `${Math.round(l.rect.width)} px wide at x = ${Math.round(l.rect.x)}`, t: l.first, step: l.step });
  }

  // controls the participant had to scroll for
  const scrolled = new Map();
  for (const x of log.scrolledFor || []) if (!scrolled.has(x.name)) scrolled.set(x.name, x);
  if (scrolled.size) {
    const first = [...scrolled.values()][0];
    const inLesson = [...scrolled.values()].filter((x) => x.step > 0);
    add({ type: 'control-out-of-view', severity: inLesson.length ? 'medium' : 'low', title: `${scrolled.size} control${scrolled.size > 1 ? 's' : ''} had to be scrolled into view before use`, detail: `Not in view at ${persona.device.viewport.width} × ${persona.device.viewport.height}${persona.device.zoom ? ` (${persona.device.zoom * 100} % zoom)` : ''}: ${[...scrolled.values()].map((x) => `${q(short(x.name, 40))}${x.step ? ` (step ${x.step})` : ' (before the lesson)'}`).join(', ')}.`, threshold: 'controls the participant needs are in view without scrolling', measured: `${scrolled.size} scrolled for`, t: first.t, step: first.step, shot: first.shot, items: [...scrolled.values()].map((x) => ({ name: x.name, step: x.step })) });
  }

  // ---- 11. the instructor's hands and the utensil in use, against captions and panels (from the page's debug hook)
  const truth = (log.truth || []).filter((s) => log.meta.endCardAt == null || s.t < log.meta.endCardAt);
  const coverage = { hands: [], items: [], samplesLeftOut: truth.filter((s) => s.own).length };
  if (truth.length) {
    const cov = (p) => Array.isArray(p) && p.length > 2;
    const top = (m) => ([...m].sort((a, b) => b[1] - a[1])[0] || ['a panel'])[0];
    const hands = new Map(), // step -> { n, covered, by, first }
      items = new Map(); // "step|item" -> the same
    const count = (map, key, covered, by, t) => {
      const e = map.get(key) || { n: 0, covered: 0, by: new Map(), first: null };
      e.n++;
      if (covered) {
        e.covered++;
        e.by.set(by, (e.by.get(by) || 0) + 1);
        if (e.first == null) e.first = t;
      }
      map.set(key, e);
    };
    for (const s of truth) {
      if (!s.step || !s.points) continue;
      if (s.own) continue; // a window or panel that I had opened myself was in front: that says nothing about the page
      const L = s.points.leftHand,
        R = s.points.rightHand,
        watching = s.guestPhase == null || s.guestPhase < 0;
      if (watching && (L || R)) count(hands, s.step, cov(L) || cov(R), (cov(L) ? L : cov(R) ? R : [])[2], s.t);
      // "Your turn": the thing the guest is asked to use (the fan, the sweet, then the bowl)
      if (!watching) {
        const name = s.guestPhase === 0 ? 'sensu' : s.guestPhase === 1 ? 'sweet' : 'bowl',
          p = s.points[name];
        // (of the sweets only the first one on the dish is followed, so "outside the picture" is not known for the others)
        if (p && !(s.guestPhase === 1 && s.busy)) count(items, s.step + '|' + { sensu: 'the fan', sweet: 'the sweet', bowl: 'the bowl' }[name], cov(p) || p === 'off' || p === 'behind', cov(p) ? 'under ' + p[2] : name === 'sweet' ? 'not in the picture where the tool looked (it follows the first sweet on the dish only)' : 'outside the picture', s.t);
      }
    }
    coverage.hands = [...hands].map(([step, e]) => ({ step, samples: e.n, covered: e.covered, by: e.covered ? top(e.by) : null }));
    coverage.items = [...items].map(([key, e]) => ({ step: Number(key.split('|')[0]), item: key.split('|')[1], samples: e.n, notVisible: e.covered, how: e.covered ? top(e.by) : null }));
    for (const [step, e] of hands) {
      const share = e.covered / e.n;
      if (share >= 0.25 && e.covered >= 3) add({ type: 'hands-covered', severity: share >= 0.6 ? 'high' : 'medium', title: `Step ${step}: the instructor's hands were behind a panel for ${Math.round(share * 100)} % of the time`, detail: `In ${e.covered} of ${e.n} one-second samples at least one hand lay under ${top(e.by)}. (Positions come from the page's own debug hook, projected through the camera; a person would simply see the hands disappear behind the panel.)`, threshold: 'hands covered in fewer than 25 % of samples in a step', measured: `${e.covered} of ${e.n} samples (${Math.round(share * 100)} %)`, t: e.first, step, truth: true });
    }
    for (const [key, e] of items) {
      const [step, name] = key.split('|'),
        share = e.covered / e.n;
      if (share >= 0.25 && e.covered >= 2) add({ type: 'item-covered', severity: share >= 0.6 ? 'high' : 'medium', title: `Step ${step}: ${name} the guest is asked to use was not visible (covered or outside the picture) for ${Math.round(share * 100)} % of its task`, detail: `In ${e.covered} of ${e.n} one-second samples ${name} was ${top(e.by)}. (From the page's debug hook.)`, threshold: 'the item in use is visible in at least 75 % of samples', measured: `${e.covered} of ${e.n} samples`, t: e.first, step: Number(step), truth: true });
    }
  }

  // ---- 12. what the participant noted on the way
  for (const e of ev('missing')) add({ type: 'missing-control', severity: 'high', title: short(e.what, 90), detail: e.what, threshold: 'a control the page names is on screen and usable', measured: 'not found', t: e.t, step: e.step });
  for (const e of ev('aid-missing')) add({ type: 'aid-not-offered', severity: 'low', title: short(e.what, 90), detail: e.what + ' (This persona looks for this aid; the page does not offer it here.)', threshold: 'the aids this persona uses are offered', measured: 'not found', t: e.t, step: e.step });
  // (a question that did nothing at all is already listed as a dead click)
  const deadAsked = new Set((log.actions || []).filter((x) => x.dead).map((x) => x.name));
  for (const e of ev('no-answer').filter((x) => !deadAsked.has(x.question))) add({ type: 'question-without-answer', severity: 'medium', title: short(e.what, 90), detail: e.what, threshold: 'an answer appears when a question is tapped', measured: 'no new text', t: e.t, step: e.step });
  for (const e of ev('silent')) add(timed({ type: 'no-speech-on-request', severity: 'medium', title: short(e.what, 90), detail: e.what, threshold: 'speech starts within 5 s of asking for it', measured: 'no speech', t: e.t, step: e.step }, e.t - 5, e.t));
  for (const e of ev('two-main-buttons')) add({ type: 'two-main-buttons', severity: 'low', title: 'Two buttons look like the main one', detail: e.what + '. The hint says “use the button” without saying which.', threshold: 'one main button at a time', measured: `${e.names.length} filled buttons`, t: e.t, step: e.step });
  for (const e of ev('same-label-behind')) add({ type: 'same-label-behind-window', severity: 'low', title: `A second ${e.names.map(q).join(', ')} shows through behind the window`, detail: e.what + '.', threshold: 'controls that do nothing are not shown beside working ones of the same name', measured: `${e.names.length} label(s) twice on screen`, t: e.t, step: e.step });
  for (const e of ev('wording')) add({ type: 'wording-not-for-touch', severity: 'medium', title: 'The instruction speaks of a pointer or of keys on a touch screen', detail: e.what, threshold: 'instructions name an input this participant has', measured: q(short(e.text, 90)), t: e.t, step: e.step });
  for (const e of ev('blocked-spot')) add({ type: 'target-under-invisible-layer', severity: e.freePart ? 'medium' : 'high', title: `Something lies on ${Math.round(e.share * 100)} % of the tea in the bowl I am told to whisk over`, detail: e.what.charAt(0).toUpperCase() + e.what.slice(1) + `. Strokes on that part never reach the 3D picture${e.freePart ? '; I whisked on the part that was free' : ', and no part of the tea was free (the rim of the bowl above it may be: see the task)'}. The bowl was found in the screenshot by the colour of its tea, so the share is that of the visible tea, not of the whole bowl; what a press there reaches was read from the page layout.`, threshold: 'a click or touch anywhere on the tea in the bowl reaches the 3D picture', measured: `${Math.round(e.share * 100)} % of the bowl's visible tea; there the page gives the press to ${e.by}`, t: e.t, step: e.step });
  for (const e of ev('no-video')) add({ type: 'video-window-without-video', severity: 'medium', title: `${q(e.control)} opens a window without a video`, detail: e.what.charAt(0).toUpperCase() + e.what.slice(1) + '. The participant did not follow the link: it stays in the lesson.', threshold: 'a window opened by a button that says “video” shows a video', measured: `no video in the window; ${(e.links || []).length} link(s) that leave the lesson`, t: e.t, step: e.step, shot: e.shot });
  for (const e of ev('video-failed')) add({ type: 'video-not-playable', severity: 'medium', title: `The video offered by ${q(e.control)} could not be played`, detail: e.what.charAt(0).toUpperCase() + e.what.slice(1) + '.', threshold: 'a video that is offered plays', measured: 'did not play', t: e.t, step: e.step, shot: e.shot });
  const outside = log.outsideLinks || [];
  if (outside.length) add({ type: 'link-leaves-lesson', severity: 'info', title: `${outside.length} link${outside.length > 1 ? 's leave' : ' leaves'} the lesson`, detail: outside.map((x) => `${q(short(x.shown || x.name, 60))} (${Math.round(x.width)} × ${Math.round(x.height)} px): ${x.why}`).join('; ') + '. Seen and measured, never followed: what is behind such a link is not part of this test.', threshold: '-', measured: `${outside.length} link(s)`, t: outside[0].t, step: outside[0].step, items: outside.map((x) => ({ name: x.shown || x.name, why: x.why, width: Math.round(x.width), height: Math.round(x.height), step: x.step, where: x.region })) });
  for (const e of ev('tool-error')) add({ type: 'tool-error', severity: 'info', title: 'The tool itself failed at this point', detail: e.what, threshold: '-', measured: '-', t: e.t, step: e.step });
  const strays = (log.guard && log.guard.blocked) || [];
  if (strays.length || (log.guard && log.guard.newPages)) add({ type: 'left-the-lesson', severity: 'info', title: 'Something tried to leave the lesson and was stopped by the tool', detail: `${strays.length ? `Requests to other sites were refused: ${strays.map((x) => `${x.host} (${x.count}×, first at ${x.t} s)`).join(', ')}. ` : ''}${log.guard.newPages ? `${log.guard.newPages} new tab(s) or window(s) were closed at once. ` : ''}The participant never follows a link out of the lesson; this is the second lock behind that rule.`, threshold: '-', measured: `${strays.length} host(s) refused, ${log.guard.newPages || 0} new page(s) closed`, t: strays.length ? strays[0].t : 0, step: null });

  // ---- 13. errors in the page, and the pace of the test machine
  const errs = new Map();
  for (const e of log.errors || []) errs.set(e.text, (errs.get(e.text) || []).concat(e));
  for (const [text, list] of errs) add({ type: 'console-error', severity: 'medium', title: `Error in the page: ${short(text, 70)}`, detail: `${list.length} time${list.length > 1 ? 's' : ''}, first at ${list[0].t} s. ${text}`, threshold: 'no errors in the browser console', measured: `${list.length}×`, t: list[0].t, step: null });
  const rate = mach.clock ? mach.clock.median : null;
  const timedF = F.filter((f) => f.timeBased),
    shaky = timedF.filter((f) => f.unreliable);
  if (mach.tooSlow || mach.windowsOffPace || mach.windowsHeldUp || (rate != null && rate < 0.9))
    add({ type: 'slow-test-machine', severity: 'info', title: mach.tooSlow ? `The test machine was too slow for this run: ${mach.tooSlow}` : `The test machine did not keep pace all the time (${mach.windowsOffPace + mach.windowsHeldUp > mach.windows ? mach.windows : Math.max(mach.windowsOffPace, mach.windowsHeldUp)} of ${mach.windows} five-second windows)`, detail: `${mach.sentence} In ${mach.windowsOffPace} of ${mach.windows} windows the clock was outside 90 to 110 %, and in ${mach.windowsHeldUp} the page stood still for more than ${HOLD_MS / 1000} s. ${shaky.length} of the ${timedF.length} findings that rest on a measured time fall into such windows and are marked “not reliable on this machine”. Run again on a quieter machine before treating one of those as a problem.`, threshold: `lesson clock within 90 to 110 % of the wall clock and no hold-up longer than ${HOLD_MS / 1000} s, per five-second window`, measured: mach.clock ? `clock ${Math.round(mach.clock.lowest * 100)} to ${Math.round(mach.clock.highest * 100)} %, longest hold-up ${round(mach.longestHoldUpMs / 1000, 2)} s` : 'not measured', t: 0, step: null });

  F.sort((a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity) || (a.t || 0) - (b.t || 0));
  const count = (s) => F.filter((f) => f.severity === s).length;
  const summary = {
    persona: persona.id,
    mode: log.meta.mode,
    outcome: outcome.id,
    outcomeText: outcome.text,
    exitCode: outcome.exit,
    reached: `${endCard ? 'reached the end card' : log.meta.gaveUp ? 'gave up in step ' + log.meta.gaveUp.step : outcome.id === 'time-limit' ? 'cut short by the time limit in step ' + lastStep : 'stopped in step ' + lastStep}; steps seen: ${reachedSet.join(', ') || 'none'} of ${expected}`,
    endCardReached: endCard,
    stepsReached: reachedSet,
    stepsExpected: expected,
    totalSeconds: log.meta.seconds,
    endCardAtSeconds: log.meta.endCardAt == null ? null : round(log.meta.endCardAt),
    actions: (log.actions || []).length,
    deadClicks: (log.actions || []).filter((a) => a.dead).length,
    stuckMoments: (log.stuck || []).length,
    captionLines: (log.captions || []).length,
    spokenLines: started.length,
    stages,
    lessonClockRate: rate,
    drawnFramesPerSecond: mach.drawnPerSecond ? mach.drawnPerSecond.median : null,
    machine: mach,
    timedFindings: timedF.length,
    timedFindingsNotReliable: shaky.length,
    machineSentence: `${mach.sentence} ${shaky.length ? `${shaky.length} of the ${timedF.length} findings that rest on a measured time fall into moments when the machine did not keep pace; they are marked “not reliable on this machine”.` : timedF.length ? `None of the ${timedF.length} findings that rest on a measured time falls into a moment when the machine did not keep pace.` : 'No finding of this run rests on a measured time.'}`,
    demonstrations: log.demonstrations || [],
    coverage,
    reaimed: (log.actions || []).filter((a) => a.reaimed).length,
    audio: (A.plain || []).slice(),
    groundTruth: (log.truth || []).length ? `${(log.truth || []).length} samples from the page's debug hook (logged beside the learner's view, never used to act)` : 'the page has no debug hook: hands-and-panels checks were not possible',
    counts: Object.fromEntries(ORDER.map((s) => [s, count(s)])),
    note: fast ? 'Quick run: waits were shortened, so findings about speech cut off by the participant are left out and times are not a learner’s times.' : 'Real-time run.',
    honesty: log.meta.honesty,
  };
  return { summary, findings: F };
}

module.exports = { findings, readNeed, readableOf, machine, outcomeOf, paceAround, HOLD_MS };
