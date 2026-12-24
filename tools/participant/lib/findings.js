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

function findings(log, persona) {
  const F = [],
    fast = !!log.meta.fast,
    shots = log.shots || [];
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
  const ev = (type) => (log.events || []).filter((e) => e.type === type);
  const mainSteps = (log.steps || []).filter((s) => (s.mode || 'main') === 'main');
  const expected = (log.meta.truthSteps || []).length || Math.max(9, ...mainSteps.map((s) => s.n));
  const reachedSet = [...new Set(mainSteps.map((s) => s.n))].sort((a, b) => a - b);
  const lastStep = reachedSet.length ? reachedSet[reachedSet.length - 1] : 0;
  const endCard = log.meta.endCardAt != null;

  // ---- 1. did the participant get through?
  if (log.meta.gaveUp) add({ type: 'gave-up', severity: 'critical', title: `Gave up in step ${log.meta.gaveUp.step}`, detail: `The participant stopped the visit: ${log.meta.gaveUp.reason}.`, threshold: `patience ${persona.patience.seconds} s, then at most six controls tried${persona.patience.giveUp ? `, giving up after ${persona.patience.giveUp} s` : ''}`, measured: `gave up at ${round(log.meta.gaveUp.t)} s`, t: log.meta.gaveUp.t, step: log.meta.gaveUp.step });
  if (!endCard && !log.meta.gaveUp) add({ type: 'end-not-reached', severity: 'critical', title: 'The end card was not reached', detail: log.meta.timeUp ? `The visit was stopped after ${log.meta.maxMinutes} minutes in step ${lastStep}.` : `The visit ended in step ${lastStep} of ${expected} without the end card.`, threshold: 'every step and the end card are reached', measured: `last step reached: ${lastStep} of ${expected}`, t: log.meta.seconds, step: lastStep });
  const missed = [];
  for (let n = 1; n <= expected; n++) if (!reachedSet.includes(n)) missed.push(n);
  if (missed.length && reachedSet.length) add({ type: 'step-not-reached', severity: missed.some((n) => n < lastStep) ? 'medium' : 'high', title: `Step${missed.length > 1 ? 's' : ''} ${missed.join(', ')} not reached`, detail: missed.some((n) => n < lastStep) ? 'The participant jumped over these steps.' : 'The visit ended before these steps.', threshold: `${expected} steps`, measured: `reached: ${reachedSet.join(', ')}`, t: log.meta.seconds, step: lastStep });

  // ---- 2. stuck moments and dead clicks
  for (const k of log.stuck || [])
    add({ type: 'stuck', severity: k.gaveUp ? 'critical' : 'high', title: `Stuck in step ${k.step}: nothing told me what to do`, detail: `${k.reason}. Waited from ${k.from} s; then tried: ${k.tried.length ? k.tried.map(q).join(', ') : 'nothing'}${k.resolved ? `; got going again at ${k.resolved} s` : k.gaveUp ? '; gave up' : ''}.`, threshold: `no cue for what to do next for ${fast ? 'the quick-run patience (at most 8 s)' : persona.patience.seconds + ' s (this persona’s patience)'}`, measured: `${round(k.noticed - k.from)} s without a cue${k.seconds ? `, ${k.seconds} s until it went on` : ''}; ${k.dead} of ${k.tried.length} tries changed nothing`, t: k.noticed, step: k.step, shot: k.shot });
  for (const a of (log.actions || []).filter((x) => x.dead))
    add({ type: 'dead-click', severity: 'medium', title: `Nothing happened after I ${a.verb} ${a.label ? q(short(a.label, 40)) : ''}`.trim(), detail: `Nothing visible changed within 1.8 s (no text, no control, no progress bar). Why I did it: ${a.why}.`, threshold: 'a visible change within 1.8 s of a click, tap or key press', measured: 'no visible change', t: a.t, step: a.step, shot: a.shot });

  // ---- 3. the interactive stages
  const stages = (log.stages || []).map((s) => ({ n: s.n, step: s.step, instruction: s.instruction, readable: s.readable || s.instruction, how: s.how.join(' + ') || 'nothing', secondsToFirstAction: s.firstActionAt == null ? null : round(s.firstActionAt - s.from), seconds: s.seconds == null ? null : s.seconds, actions: s.actions, strokes: s.strokes || undefined, wrongAttempts: s.wrong, buttons: s.buttons, done: s.doneAt != null }));
  for (const s of log.stages || []) {
    if (s.wrong > 0) add({ type: 'wrong-attempts', severity: 'medium', title: `${s.wrong} wrong attempt${s.wrong > 1 ? 's' : ''} at the task ${q(short(s.readable || s.instruction, 60))}`, detail: `From the instruction appearing to the task being done: ${s.seconds == null ? 'not done' : s.seconds + ' s'}; ${s.actions} actions (${s.how.join(' + ')}).`, threshold: 'no attempt without effect', measured: `${s.wrong} wrong of ${s.actions}`, t: s.from, step: s.step });
    if (s.doneAt == null && !endCard) add({ type: 'task-not-done', severity: 'high', title: `Task not completed: ${q(short(s.readable || s.instruction, 60))}`, detail: 'The visit ended while this task was still open.', threshold: 'every task of “Your turn” is completed', measured: `${s.actions} actions, not completed`, t: s.from, step: s.step });
  }

  // ---- 4. captions: time on screen against the time this persona needs to read them
  const caps = (log.captions || []).filter((c) => c.to != null && c.endedBy === 'page');
  const shortCaps = [];
  for (const c of caps) {
    const text = readableOf(c, persona),
      need = readNeed(text, persona);
    if (c.seconds < need * 0.9) shortCaps.push({ n: c.n, step: c.step, text, onScreen: c.seconds, need: round(need), ratio: round(c.seconds / need, 2), t: c.from });
  }
  const byStep = new Map();
  for (const c of shortCaps) byStep.set(c.step, (byStep.get(c.step) || []).concat(c));
  for (const [step, list] of byStep) {
    const worst = list.slice().sort((a, b) => a.ratio - b.ratio)[0];
    add({ type: 'caption-too-short', severity: worst.ratio < 0.5 ? 'high' : worst.ratio < 0.75 ? 'medium' : 'low', title: `Step ${step}: ${list.length} caption line${list.length > 1 ? 's' : ''} gone before I could read ${list.length > 1 ? 'them' : 'it'}`, detail: `Shortest: ${q(short(worst.text, 80))} was on screen ${worst.onScreen} s; reading it takes me about ${worst.need} s.`, threshold: `on screen for at least 90 % of this persona's reading time (${persona.reading.caption === 'ja' ? persona.reading.cpm + ' characters' : persona.reading.wpm + ' words'} a minute, plus 0.4 s)`, measured: `${worst.onScreen} s on screen against ${worst.need} s needed (${Math.round(worst.ratio * 100)} %)`, t: worst.t, step, items: list });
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
      add({ type: 'speech-cut-by-my-action', severity: persona.next.waitForSpeech ? 'medium' : 'low', title: `Speech was cut off ${list.length} time${list.length > 1 ? 's' : ''} ${/^when/.test(key) ? key : 'by ' + key}`, detail: `For example ${l.captionText ? 'the line ' + q(short(l.captionText, 70)) : l.text ? q(short(l.text, 70)) : 'a line'} stopped after ${round(l.end - l.start)} s of ${l.full} s. ${persona.next.waitForSpeech ? 'This persona waits for a line to finish before acting, so either the page asked for the action while speech was still running, or the speech began while the participant was already acting.' : 'This persona does not wait for speech.'}`, threshold: 'a spoken line plays to its end when the participant behaves as the persona normally does', measured: `${list.length} line(s) cut; first: ${round(l.end - l.start)} s of ${l.full} s`, t: l.end, step: l.step, items: list.map((x) => ({ t: x.end, step: x.step, line: x.captionText || x.text || '', played: round(x.end - x.start), full: x.full })) });
    }
  }
  if (cutByPage.length) {
    const l = cutByPage[0];
    add({ type: 'speech-cut-by-page', severity: 'medium', title: `The page cut off its own speech ${cutByPage.length} time${cutByPage.length > 1 ? 's' : ''}`, detail: `No action of mine was near. First: ${l.captionText ? 'the line ' + q(short(l.captionText, 70)) : l.after ? `the speech that followed when I ${l.after.verb} ${q(short(l.after.label, 40))}` : l.text ? q(short(l.text, 70)) : 'a line'} stopped after ${round(l.end - l.start)} s of ${l.full} s${l.emulated ? ' (browser voice: its length here is nominal)' : ''}.`, threshold: 'a spoken line plays to its end unless the participant interrupts it', measured: `${cutByPage.length} line(s) cut by the page`, t: l.end, step: l.step, items: cutByPage.map((x) => ({ t: x.end, step: x.step, line: x.captionText || x.text || (x.after ? 'after ' + x.after.label : ''), played: round(x.end - x.start), full: x.full })) });
  }
  if (persona.voice) {
    const spoken = new Set(started.map((l) => l.caption).filter((n) => n != null));
    const silentCaps = (log.captions || []).filter((c) => !spoken.has(c.n) && (c.to == null ? log.meta.seconds - c.from : c.seconds) >= 1.5 && !(c.endedBy === 'me' && c.seconds < 2.5));
    if (silentCaps.length) {
      const c = silentCaps[0];
      add({ type: 'line-not-spoken', severity: 'high', title: `${silentCaps.length} caption line${silentCaps.length > 1 ? 's were' : ' was'} never spoken`, detail: `The voice was on, and no speech started with these captions. First: ${q(short(c.text, 80))} (step ${c.step}).`, threshold: 'with the voice on, speech starts within 0.7 s of every caption line', measured: `${silentCaps.length} of ${(log.captions || []).length} caption lines without speech`, t: c.from, step: c.step, items: silentCaps.map((x) => ({ t: x.from, step: x.step, text: x.text })) });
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
  if (overlaps.length) add({ type: 'overlapping-speech', severity: 'medium', title: `Two voices at once, ${overlaps.length} time${overlaps.length > 1 ? 's' : ''}`, detail: `First: ${q(short(overlaps[0].second, 60))} began ${overlaps[0].seconds} s before ${q(short(overlaps[0].first, 60))} had ended.`, threshold: 'no two spoken lines overlap by more than 0.15 s', measured: `${overlaps.length} overlaps, longest ${Math.max(...overlaps.map((o) => o.seconds))} s`, t: overlaps[0].t, step: overlaps[0].step, items: overlaps });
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
    if (S.captionToSoundMedian != null && S.captionToSoundMedian > 0.7) add({ type: 'voice-late', severity: 'medium', title: `Sound begins ${S.captionToSoundMedian} s after the caption`, detail: `Typical line; the longest wait was ${S.captionToSoundMax} s. The clips start with ${S.leadSilenceMedian} s of silence.`, threshold: 'sound within 0.7 s of the caption', measured: `${S.captionToSoundMedian} s (median)`, t: firstRec.start, step: firstRec.step });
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
  if (cut.length) add({ type: 'text-cut-off', severity: 'low', title: `${cut.length} piece${cut.length > 1 ? 's' : ''} of text cut off at the edge of its box or of the screen`, detail: `For example ${q(short(cut[0].text, 70))}.`, threshold: 'all of a text is inside its box and the screen', measured: `${cut.length} cut off`, t: cut[0].first, step: cut[0].step, items: cut.slice(0, 15).map((x) => ({ text: short(x.text, 80), step: x.step })) });

  // ---- 8. touch targets
  const controls = Object.values(log.seenControls || {}).filter((c) => c.usable);
  if (persona.device.touch) {
    const tiny = controls.filter((c) => Math.min(c.width, c.height) < 44).sort((a, b) => Math.min(a.width, a.height) - Math.min(b.width, b.height));
    if (tiny.length) {
      const used = tiny.filter((c) => c.used > 0);
      const w = tiny[0];
      add({ type: 'small-touch-target', severity: used.length ? 'high' : 'medium', title: `${tiny.length} touch target${tiny.length > 1 ? 's' : ''} smaller than 44 px${used.length ? `, ${used.length} of them needed to get through` : ''}`, detail: `Smallest: ${q(short(w.name, 40))} at ${Math.round(w.width)} × ${Math.round(w.height)} px.${used.length ? ' Needed: ' + used.map((c) => `${q(short(c.name, 30))} ${Math.round(c.width)} × ${Math.round(c.height)}`).join(', ') + '.' : ''}`, threshold: 'every control at least 44 × 44 CSS px (touch)', measured: `${Math.round(w.width)} × ${Math.round(w.height)} px (smallest)`, t: w.first, step: w.step, items: tiny.slice(0, 40).map((c) => ({ name: short(c.name, 60), width: Math.round(c.width), height: Math.round(c.height), used: c.used, where: c.region || c.group || '' })) });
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
      const L = s.points.leftHand,
        R = s.points.rightHand,
        watching = s.guestPhase == null || s.guestPhase < 0;
      if (watching && (L || R)) count(hands, s.step, cov(L) || cov(R), (cov(L) ? L : cov(R) ? R : [])[2], s.t);
      // "Your turn": the thing the guest is asked to use (the fan, the sweet, then the bowl)
      if (!watching) {
        const name = s.guestPhase === 0 ? 'sensu' : s.guestPhase === 1 ? 'sweet' : 'bowl',
          p = s.points[name];
        if (p && !(s.guestPhase === 1 && s.busy)) count(items, s.step + '|' + { sensu: 'the fan', sweet: 'the sweet', bowl: 'the bowl' }[name], cov(p) || p === 'off' || p === 'behind', cov(p) ? 'under ' + p[2] : 'outside the picture', s.t);
      }
    }
    for (const [step, e] of hands) {
      const share = e.covered / e.n;
      if (share >= 0.25 && e.covered >= 3) add({ type: 'hands-covered', severity: share >= 0.6 ? 'high' : 'medium', title: `Step ${step}: the instructor's hands were behind a panel for ${Math.round(share * 100)} % of the time`, detail: `In ${e.covered} of ${e.n} one-second samples at least one hand lay under ${top(e.by)}. (Positions come from the page's own debug hook, projected through the camera; a person would simply see the hands disappear behind the panel.)`, threshold: 'hands covered in fewer than 25 % of samples in a step', measured: `${e.covered} of ${e.n} samples (${Math.round(share * 100)} %)`, t: e.first, step, truth: true });
    }
    for (const [key, e] of items) {
      const [step, name] = key.split('|'),
        share = e.covered / e.n;
      if (share >= 0.25 && e.covered >= 2) add({ type: 'item-covered', severity: share >= 0.6 ? 'high' : 'medium', title: `Step ${step}: ${name} the guest is asked to use was covered or outside the picture for ${Math.round(share * 100)} % of its task`, detail: `In ${e.covered} of ${e.n} one-second samples ${name} was ${top(e.by)}. (From the page's debug hook.)`, threshold: 'the item in use is visible in at least 75 % of samples', measured: `${e.covered} of ${e.n} samples`, t: e.first, step: Number(step), truth: true });
    }
  }

  // ---- 12. what the participant noted on the way
  for (const e of ev('missing')) add({ type: 'missing-control', severity: 'high', title: short(e.what, 90), detail: e.what, threshold: 'a control the page names is on screen and usable', measured: 'not found', t: e.t, step: e.step });
  for (const e of ev('aid-missing')) add({ type: 'aid-not-offered', severity: 'low', title: short(e.what, 90), detail: e.what + ' (This persona looks for this aid; the page does not offer it here.)', threshold: 'the aids this persona uses are offered', measured: 'not found', t: e.t, step: e.step });
  for (const e of ev('no-answer')) add({ type: 'question-without-answer', severity: 'medium', title: short(e.what, 90), detail: e.what, threshold: 'an answer appears when a question is tapped', measured: 'no new text', t: e.t, step: e.step });
  for (const e of ev('silent')) add({ type: 'no-speech-on-request', severity: 'medium', title: short(e.what, 90), detail: e.what, threshold: 'speech starts within 5 s of asking for it', measured: 'no speech', t: e.t, step: e.step });
  for (const e of ev('two-main-buttons')) add({ type: 'two-main-buttons', severity: 'low', title: 'Two buttons look like the main one', detail: e.what + '. The hint says “use the button” without saying which.', threshold: 'one main button at a time', measured: `${e.names.length} filled buttons`, t: e.t, step: e.step });
  for (const e of ev('same-label-behind')) add({ type: 'same-label-behind-window', severity: 'low', title: `A second ${e.names.map(q).join(', ')} shows through behind the window`, detail: e.what + '.', threshold: 'controls that do nothing are not shown beside working ones of the same name', measured: `${e.names.length} label(s) twice on screen`, t: e.t, step: e.step });
  for (const e of ev('wording')) add({ type: 'wording-not-for-touch', severity: 'medium', title: 'The instruction speaks of a pointer or of keys on a touch screen', detail: e.what, threshold: 'instructions name an input this participant has', measured: q(short(e.text, 90)), t: e.t, step: e.step });
  for (const e of ev('blocked-spot')) add({ type: 'target-under-invisible-layer', severity: 'high', title: 'The bowl I am told to whisk over is under an invisible box', detail: e.what.charAt(0).toUpperCase() + e.what.slice(1) + '. Strokes there never reach the 3D picture. The bowl was found in the screenshot by its colour; what a touch there reaches was read from the page layout.', threshold: 'a click or touch on the visible bowl reaches the 3D picture', measured: `at ${e.at.join(', ')} the page gives the touch to ${e.by}`, t: e.t, step: e.step });
  for (const e of ev('tool-error')) add({ type: 'tool-error', severity: 'info', title: 'The tool itself failed at this point', detail: e.what, threshold: '-', measured: '-', t: e.t, step: e.step });

  // ---- 13. errors in the page, and the pace of the test machine
  const errs = new Map();
  for (const e of log.errors || []) errs.set(e.text, (errs.get(e.text) || []).concat(e));
  for (const [text, list] of errs) add({ type: 'console-error', severity: 'medium', title: `Error in the page: ${short(text, 70)}`, detail: `${list.length} time${list.length > 1 ? 's' : ''}, first at ${list[0].t} s. ${text}`, threshold: 'no errors in the browser console', measured: `${list.length}×`, t: list[0].t, step: null });
  const rates = (log.frames || []).slice(1).map((f) => f.clockRate).filter((x) => x != null).sort((a, b) => a - b);
  const rate = rates.length ? rates[rates.length >> 1] : null;
  if (rate != null && rate < 0.9) add({ type: 'slow-test-machine', severity: 'info', title: `The lesson ran at ${Math.round(rate * 100)} % of real time on the test machine`, detail: 'Times measured in this run are longer than a learner would see. Run it again on a quieter machine before treating a timing as a problem.', threshold: 'lesson clock at 90 % of wall-clock time or more', measured: `${Math.round(rate * 100)} %`, t: 0, step: null });

  F.sort((a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity) || (a.t || 0) - (b.t || 0));
  const count = (s) => F.filter((f) => f.severity === s).length;
  const summary = {
    persona: persona.id,
    mode: log.meta.mode,
    reached: `${endCard ? 'reached the end card' : log.meta.gaveUp ? 'gave up in step ' + log.meta.gaveUp.step : 'stopped in step ' + lastStep}; steps seen: ${reachedSet.join(', ') || 'none'} of ${expected}`,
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
    drawnFramesPerSecond: (() => {
      const d = (log.frames || []).map((f) => f.drawnPerSecond).sort((a, b) => a - b);
      return d.length ? d[d.length >> 1] : null;
    })(),
    audio: (A.plain || []).slice(),
    groundTruth: (log.truth || []).length ? `${(log.truth || []).length} samples from the page's debug hook (logged beside the learner's view, never used to act)` : 'the page has no debug hook: hands-and-panels checks were not possible',
    counts: Object.fromEntries(ORDER.map((s) => [s, count(s)])),
    note: fast ? 'Quick run: waits were shortened, so findings about speech cut off by the participant are left out and times are not a learner’s times.' : 'Real-time run.',
    honesty: log.meta.honesty,
  };
  return { summary, findings: F };
}

module.exports = { findings, readNeed, readableOf };
