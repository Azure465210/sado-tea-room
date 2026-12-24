// Two documents from one run's log:
//   packet(): the visit told in the first person, in order, with its screenshots. It is ALL a persona reader will know,
//             so it holds only what a learner could see or what was measured, in plain words: no source code knowledge,
//             no element names, no file paths, nothing that says which version of the lesson this was.
//   html():   one self-contained page for this run: findings, stages, captions, sound, time line and every screenshot.
const { readNeed, readableOf } = require('./findings.js');
const { REFERENCE_LUFS } = require('./audio-facts.js');

const round = (x, n = 1) => (x == null || isNaN(x) ? null : Math.round(x * 10 ** n) / 10 ** n);
const q = (s) => '“' + String(s).replace(/\s+/g, ' ').trim() + '”';
const clock = (t) => {
  t = Math.max(0, Math.round(t || 0));
  return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0');
};
const isJa = (t) => (String(t).match(/[\u3040-\u30ff\u4e00-\u9fff]/g) || []).length > (String(t).match(/[A-Za-z]+/g) || []).length * 2;
const file = (n) => 'shots/' + String(n).padStart(3, '0') + '.png';
const escHtml = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function deviceWords(p) {
  const d = p.device,
    w = d.window || d.viewport;
  const input = { mouse: 'a mouse', touch: 'my finger on the touch screen', keyboard: 'the keyboard only' }[p.input];
  return `a ${d.name} (${w.width} × ${w.height}${d.zoom ? `, zoomed to ${d.zoom * 100} %` : ''}${d.reducedMotion ? ', with “reduce motion” switched on' : ''}), using ${input}`;
}

// ---- which screenshots go into the packet (about 40 to 70: every step, every instruction, every stuck moment)
function chooseShots(log, entries) {
  const shots = log.shots || [],
    must = new Set(),
    want = new Set();
  const byN = new Map(shots.map((s) => [s.n, s]));
  for (const s of shots) if (['first', 'last', 'window', 'stuck', 'answer', 'view', 'panel', 'layout', 'focus'].includes(s.kind)) must.add(s.n);
  // the first picture of every step visit
  for (const st of log.steps || []) {
    const s = shots.find((x) => x.t >= st.from - 0.2 && x.step === st.n && (x.kind === 'caption' || x.kind === 'step')) || shots.find((x) => x.t >= st.from);
    if (s) must.add(s.n);
  }
  // every task of "Your turn": the picture taken when I acted on it
  for (const g of log.stages || []) {
    const a = (log.actions || []).find((x) => x.t >= g.from && (g.doneAt == null || x.t <= g.doneAt + 0.5) && x.shot);
    if (a) must.add(a.shot);
    const c = shots.find((x) => x.kind === 'caption' && x.caption === g.captionN);
    if (c) want.add(c.n);
  }
  for (const a of log.actions || []) if (a.dead && a.shot) must.add(a.shot);
  for (const e of entries) if (e.shot && e.priority === 1) must.add(e.shot);
  let chosen = [...must].filter((n) => byN.has(n)).sort((a, b) => a - b);
  const MAX = 70,
    AIM = 60;
  if (chosen.length > MAX) {
    // keep the first and last, the stuck moments and an even spread of the rest
    const keep = new Set(shots.filter((s) => ['first', 'last', 'stuck'].includes(s.kind)).map((s) => s.n));
    const rest = chosen.filter((n) => !keep.has(n));
    const room = Math.max(0, MAX - keep.size);
    const spread = rest.filter((_, i) => Math.floor((i * room) / rest.length) !== Math.floor(((i - 1) * room) / rest.length) || i === 0);
    chosen = [...keep, ...spread.slice(0, room)].sort((a, b) => a - b);
  } else {
    // fill up with caption pictures (first those of the tasks), spread evenly, then with other action pictures
    const add = (list) => {
      const room = AIM - chosen.length;
      if (room <= 0 || !list.length) return;
      const step = Math.max(1, list.length / room);
      for (let i = 0; i < list.length && chosen.length < AIM; i += step) chosen.push(list[Math.floor(i)]);
      chosen = [...new Set(chosen)].sort((a, b) => a - b);
    };
    add([...want].filter((n) => !must.has(n)));
    add(shots.filter((s) => s.kind === 'caption' && !chosen.includes(s.n)).map((s) => s.n));
    add(shots.filter((s) => s.kind === 'action' && !chosen.includes(s.n)).map((s) => s.n));
    add(shots.filter((s) => !chosen.includes(s.n)).map((s) => s.n));
  }
  return chosen;
}

// ---- the visit as a list of first-person entries, in order
function narrative(log, persona) {
  const E = [];
  const lines = log.narration || [];
  const actions = new Map((log.actions || []).map((a) => [a.n, a]));
  const shots = log.shots || [];
  const capShot = (c) => (shots.find((s) => s.kind === 'caption' && s.caption === c.n) || shots.find((s) => s.t >= c.from && s.t <= c.from + 2) || {}).n;
  const speechFacts = (ls, what) => {
    ls = ls.filter((l) => l.start != null || l.never);
    if (!ls.length) return persona.voice ? `No speech was played${what ? ' ' + what : ''}.` : '';
    const first = ls[0],
      last = ls[ls.length - 1],
      total = round(ls.reduce((s, l) => s + (l.full || 0), 0)),
      delay = first.captionAt != null && first.start != null ? round(first.start - first.captionAt, 1) : null,
      voice = first.api === 'speech-synthesis' ? (first.emulated ? 'the browser’s own voice (a silent stand-in in this test, so only its timing is known)' : 'the browser’s own voice') : 'a recorded voice';
    if (first.never) return `The browser could not speak this line.`;
    let s = `Speech (${voice}) started${delay != null ? ` ${delay <= 0.05 ? 'with' : delay + ' s after'} the caption` : ''}`;
    const cut = ls.find((l) => l.cut);
    if (cut) {
      const a = cut.cutBy && actions.get(cut.cutBy);
      s += ` and was cut off after ${round(ls.filter((l) => l.end != null).reduce((x, l) => x + (l.end - l.start), 0))} s of about ${total} s${a ? ` when I ${a.verb} ${q(a.label)}` : ' by the page itself'}`;
    } else if (last.end != null) s += ` and played to the end (${total} s)`;
    else s += ` and was still playing when I stopped`;
    s += '.';
    // a browser voice is given its words as text: say them when they are not simply the caption (a guest's phrase)
    const words = ls.map((l) => l.text).filter(Boolean).join(' ');
    if (first.api === 'speech-synthesis' && words && (first.captionText == null || isJa(words) !== isJa(first.captionText))) s += ` The words given to the voice were ${q(words)}.`;
    return s;
  };
  // captions
  for (const c of log.captions || []) {
    const text = readableOf(c, persona),
      need = round(readNeed(text, persona)),
      mine = lines.filter((l) => l.caption === c.n);
    let s = `The caption read: ${q(c.text)}`;
    if (c.companion) s += `, and under it: ${q(c.companion)}`;
    s += '. ';
    if (c.to == null) s += 'It was still on screen when I stopped. ';
    else s += `It stayed on screen for ${round(c.seconds)} s${c.endedBy === 'me' ? ' (it changed because of what I did next)' : ''}; reading it takes me about ${need} s. `;
    s += speechFacts(mine);
    E.push({ t: c.from, step: c.step, kind: 'caption', text: s.trim(), shot: capShot(c), priority: 2 });
  }
  // other changing text of the lesson (hints, small windows), told once per step
  const windows = (log.events || []).filter((e) => e.type === 'window' || e.type === 'guide');
  const told = new Set(),
    companions = new Set((log.captions || []).map((c) => c.companion).filter(Boolean));
  for (const x of log.texts || []) {
    const key = x.step + '|' + x.text;
    if (told.has(key) || x.text.length < 3) continue;
    told.add(key);
    if (companions.has(x.text)) continue; // told with its caption
    if (windows.some((w) => Math.abs(w.t - x.from) < 4 && w.text.includes(x.text.slice(0, 200)))) continue; // told with its window
    if (/^step\s*\d+\s*[·•:.\-–—]/i.test(x.text)) continue; // the section's own heading
    if ((log.answers || []).some((a) => a.answer === x.text || a.answer.split(' / ').includes(x.text))) continue;
    if (x.region && /close-?up/i.test(x.region)) continue; // told with its panel
    E.push({ t: x.from, step: x.step, kind: 'text', text: `${x.region ? `In the panel ${q(x.region)} I` : 'I'} saw the words ${q(x.text.length > 260 ? x.text.slice(0, 259) + '…' : x.text)}${x.fontPx < 12 ? ` (small: ${x.fontPx} px)` : ''}${x.to != null && x.seconds < 3 && x.endedBy !== 'me' ? `, for only ${round(x.seconds)} s` : ''}.`, priority: 3, fold: true });
  }
  for (const e of log.events || []) {
    const base = { t: e.t, step: e.step, kind: e.type, shot: e.shot };
    switch (e.type) {
      case 'step':
        E.push(Object.assign(base, { n: e.n, title: e.title, text: '' }));
        break;
      case 'window':
        E.push(Object.assign(base, { text: `A window was in front of everything, headed ${q(e.heading)}. It read: ${q(e.text)}. What I could press there: ${e.controls.map(q).join(', ')}.`, shot: (shots.find((s) => s.kind === 'window' && s.t >= e.t - 0.1) || {}).n, priority: 1 }));
        break;
      case 'same-label-behind':
        E.push(Object.assign(base, { text: `Behind the window I could still see ${e.names.map((n) => 'another ' + q(n)).join(' and ')}, dimmed. Only the one on the window does anything.` }));
        break;
      case 'seen':
      case 'waited':
      case 'out-of-view':
      case 'poses':
      case 'settings':
      case 'tip':
      case 'retry':
      case 'tab-audit':
      case 'again':
      case 'rewatched':
      case 'time-up':
        E.push(Object.assign(base, { text: e.what.charAt(0).toUpperCase() + e.what.slice(1) + '.' }));
        break;
      case 'action': {
        const a = actions.get(e.n) || {};
        const after = lines.filter((l) => l.after && l.after.n === e.n && !(log.answers || []).some((x) => Math.abs(x.t - (l.start || 0)) < 3 && /\?$/.test(a.label || '')));
        let s = `I ${a.verb} ${a.label ? q(a.label) : ''}`.trim() + (a.why ? `, because ${a.why}` : '') + '.';
        if (a.dead) s += ' Nothing that I could see changed.';
        if (a.unreachable) s += ' I could not reach it.';
        if (after.length && !/\?$/.test(a.label || '')) s += ' ' + speechFacts(after).replace(' with the caption', '').replace(/ \d+(\.\d+)? s after the caption/, '');
        E.push(Object.assign(base, { text: s, shot: a.shot, priority: a.dead ? 1 : 2 }));
        break;
      }
      case 'answer': {
        const l = lines.filter((x) => x.after && /\?$/.test(x.after.label || '') && x.after.label === e.question && Math.abs((x.requested || 0) - e.t) < 4);
        E.push(Object.assign(base, { text: `The answer appeared under the question: ${q(e.text)}${e.fontPx < 12 ? ` (small text: ${e.fontPx} px)` : ''}. ${speechFacts(l, 'for the answer').replace(/ \d+(\.\d+)? s after the caption| with the caption/, '')}`.trim(), shot: (shots.find((s) => s.kind === 'answer' && s.t >= e.t - 0.2) || {}).n, priority: 1 }));
        break;
      }
      case 'panel':
        if (/sado tea room|before you begin|voice engine|^ask\b/i.test(e.name)) break; // told as a window, or always there
        E.push(Object.assign(base, { text: `A panel appeared, labelled ${q(e.name)}: ${q(e.text)}.`, shot: (shots.find((s) => s.kind === 'panel' && s.t >= e.t - 0.2 && s.t <= e.t + 2.5) || {}).n }));
        break;
      case 'stage':
        E.push(Object.assign(base, { text: `Task ${e.n} for me as the guest began.`, priority: 3, fold: true }));
        break;
      case 'located':
        E.push(Object.assign(base, { text: `To find the bowl I looked at the picture: I took it to be ${/patch/.test(e.what) ? 'where I could see a patch of light green tea' : 'in the middle of the free picture, because I could not make out the tea by its colour'}.` }));
        break;
      case 'stuck':
        E.push(Object.assign(base, { text: `I was stuck. ${e.reason.charAt(0).toUpperCase() + e.reason.slice(1)}. I had waited ${Math.round(e.waited)} s for a cue before I started trying things.`, priority: 1 }));
        break;
      case 'blocked-spot':
        break; // measured from the page layout, not something the participant could see: told under the measured facts
      case 'unstuck':
      case 'gave-up':
      case 'missing':
      case 'aid-missing':
      case 'no-answer':
      case 'silent':
      case 'unreachable':
      case 'two-main-buttons':
      case 'wording':
        E.push(Object.assign(base, { text: e.what.charAt(0).toUpperCase() + e.what.slice(1) + '.', priority: 1 }));
        break;
      case 'guide':
        E.push(Object.assign(base, { text: `A guide for guests opened. It read: ${q(e.text)}.`, priority: 1 }));
        break;
      case 'end':
        E.push(Object.assign(base, { text: `That window was the end of the lesson. Its buttons: ${e.controls.map(q).join(', ')}.`, priority: 1 }));
        break;
      case 'dead':
      default:
        break;
    }
  }
  // speech that belongs to no caption and no action (for example a guest's phrase said by the page)
  for (const l of lines) {
    if (l.caption != null || l.after || l.start == null) continue;
    E.push({ t: l.start, step: l.step, kind: 'speech', text: `A voice spoke${l.text ? ' the words ' + q(l.text) : ''} for ${round((l.end == null ? l.start : l.end) - l.start)} s${l.cut ? ' and was cut off' : ''}.` });
  }
  E.sort((a, b) => a.t - b.t || (a.kind === 'step' ? -1 : 0));
  return E;
}

function packet(log, persona, findings) {
  const E = narrative(log, persona),
    chosen = chooseShots(log, E),
    inPacket = new Set(chosen),
    steps = (log.steps || []).slice().sort((a, b) => a.from - b.from),
    L = [];
  const pic = (n) => (n && inPacket.has(n) ? ` *(picture ${n})*\n\n  ![picture ${n}](${file(n)})` : '');
  L.push('# One visit to the tea-ceremony lesson, as a simulated participant experienced it');
  L.push('');
  L.push(`**Who I am.** ${persona.who}`);
  L.push('');
  L.push(`**How I visited.** On ${deviceWords(persona)}. ${persona.voice ? 'I left the voice on.' : 'I switched the voice off and read the captions.'} I read at about ${persona.reading.caption === 'ja' ? persona.reading.cpm + ' Japanese characters' : persona.reading.wpm + ' words'} a minute. ${log.meta.fast ? 'This was a quick run: I did not wait to read or listen, so the times below are not a learner’s times.' : 'The visit ran in real time.'}`);
  L.push('');
  L.push('**Read this first.** I am a simulated participant, not a person. I cannot hear, I do not get bored, and I do not feel whether the room is pleasant. Everything below was recorded during the visit: what was on screen (text, buttons, screenshots), what I did, and times that were measured. “Speech” means the page played a voice; how it sounded to a human ear is not known, only how loud and how long it was. Where a picture is given, it is the screen at that moment; a red ring marks where I clicked or tapped.');
  L.push('');
  L.push('## The visit, in order');
  let section = null;
  const open = (title) => {
    if (section === title) return;
    section = title;
    L.push('');
    L.push('### ' + title);
    L.push('');
  };
  open('Opening the page');
  let fold = [];
  const flush = () => {
    if (!fold.length) return;
    L.push(`- **${clock(fold[0].t)}** ${fold.map((f) => f.text).join(' ')}`);
    fold = [];
  };
  for (const e of E) {
    const st = steps.filter((s) => s.from <= e.t + 0.05).pop();
    if (e.kind === 'step') {
      flush();
      const visit = st && st.visit > 1 ? ` (visit ${st.visit}${st.mode === 'rewatch' || st.mode === 'switching' ? ', with the other instructor' : ''})` : '';
      section = null;
      open(`Step ${e.n} · ${e.title}${visit}`);
      continue;
    }
    if (e.fold) {
      fold.push(e);
      continue;
    }
    flush();
    L.push(`- **${clock(e.t)}** ${e.text}${pic(e.shot)}`);
  }
  flush();
  // pictures chosen but not attached to an entry (periodic looks, the last screen)
  const used = new Set(E.map((e) => e.shot).filter(Boolean));
  const loose = chosen.filter((n) => !used.has(n));
  if (loose.length) {
    L.push('');
    L.push('### Other pictures of the screen');
    L.push('');
    for (const n of loose) {
      const s = (log.shots || []).find((x) => x.n === n);
      L.push(`- **${clock(s.t)}** ${s.reason.charAt(0).toUpperCase() + s.reason.slice(1)}${s.step ? ` (step ${s.step})` : ''}. *(picture ${n})*\n\n  ![picture ${n}](${file(n)})`);
    }
  }
  // ---- the sound, in plain words
  L.push('');
  L.push('## What the sound was like (measured, because I cannot hear)');
  L.push('');
  const A = (log.audio && log.audio.facts) || {};
  const spoken = (log.narration || []).filter((l) => l.start != null);
  if (!persona.voice && !spoken.length) L.push('I had the voice switched off, and no speech was played.');
  else if (!spoken.length) L.push('No speech was played during the visit.');
  else {
    const rec = spoken.filter((l) => l.api !== 'speech-synthesis'),
      syn = spoken.filter((l) => l.api === 'speech-synthesis');
    if (rec.length) for (const p of (A.plain || []).filter((x) => !/^Speech reached the listener/.test(x))) L.push('- ' + p);
    if (syn.length) L.push(`- ${syn.length} spoken piece${syn.length > 1 ? 's' : ''} came from the browser’s own voice${syn[0].emulated ? '. The test browser has no voices, so a silent stand-in of the usual speaking length was used: for these I know when they started and stopped, not how they sounded' : ''}.`);
    const cut = spoken.filter((l) => l.cut);
    L.push(`- Of ${spoken.length} spoken pieces, ${spoken.length - cut.length} played to the end and ${cut.length} ${cut.length === 1 ? 'was' : 'were'} cut off${cut.length ? ` (${cut.filter((l) => l.cutBy).length} when I pressed something, ${cut.filter((l) => !l.cutBy).length} by the page itself)` : ''}.`);
  }
  // ---- measured facts
  L.push('');
  L.push('## Facts measured on the way');
  L.push('');
  L.push(`- The visit took ${clock(log.meta.seconds)} (${findings.summary.reached}).`);
  const st = findings.summary.stages || [];
  if (st.length) {
    L.push('- My tasks as the guest, with the time from the instruction appearing until the task was done:');
    for (const s of st) L.push(`  - ${q((s.readable || s.instruction).length > 90 ? (s.readable || s.instruction).slice(0, 89) + '…' : s.readable || s.instruction)} — ${s.done ? s.seconds + ' s' : 'not completed'}, by ${s.how}${s.strokes ? ` (${s.strokes} strokes)` : ''}${s.wrongAttempts ? `, ${s.wrongAttempts} attempt(s) without effect` : ''}.`);
  }
  const plain = (f) => `- ${f.title}. ${f.detail.replace(/\s*\(Positions come from[^)]*\)|\s*\(From the page's debug hook\.\)/g, '')} *(measured: ${f.measured}; the line I used: ${f.threshold})*${f.shot && inPacket.has(f.shot) ? ` *(picture ${f.shot})*` : ''}`;
  const show = findings.findings.filter((f) => !['tool-error', 'slow-test-machine', 'console-error', 'voice-too-quiet', 'voice-low-bitrate', 'voice-late', 'voice-uneven'].includes(f.type));
  if (show.length) for (const f of show) L.push(plain(f));
  else L.push('- Nothing crossed any of the lines I check (stuck moments, dead clicks, caption times, text size and contrast, covered controls).');
  L.push('');
  L.push(`*${chosen.length} pictures are shown here, of ${(log.shots || []).length} taken.*`);
  L.push('');
  return { text: L.join('\n'), shots: chosen };
}

// ------------------------------------------------------------------ one page for the run
function html(log, persona, findings, pk) {
  const S = findings.summary,
    F = findings.findings,
    A = (log.audio && log.audio.facts) || {};
  const sevColour = { critical: '#8f1d2c', high: '#b4521a', medium: '#8a6d0b', low: '#3d6b54', info: '#56606b' };
  const img = (n, cls = '') => (n ? `<a href="${file(n)}"><img loading="lazy" class="${cls}" src="${file(n)}" alt="screenshot ${n}"></a>` : '');
  const rows = F.map(
    (f) => `<tr>
<td><span class="sev" style="background:${sevColour[f.severity]}">${f.severity}</span></td>
<td><b>${escHtml(f.title)}</b><div class="d">${escHtml(f.detail)}</div>${f.items ? `<details><summary>${f.items.length} item${f.items.length > 1 ? 's' : ''}</summary><pre>${escHtml(f.items.map((i) => JSON.stringify(i)).join('\n'))}</pre></details>` : ''}</td>
<td class="n">${escHtml(f.measured)}<div class="d">line used: ${escHtml(f.threshold)}</div></td>
<td class="n">${f.t == null ? '' : clock(f.t)}${f.step ? `<div class="d">step ${f.step}</div>` : ''}</td>
<td>${img(f.shot, 'thumb')}</td></tr>`
  ).join('\n');
  const caps = (log.captions || [])
    .map((c) => {
      const text = readableOf(c, persona),
        need = round(readNeed(text, persona)),
        ls = (log.narration || []).filter((l) => l.caption === c.n && l.start != null),
        l = ls[0];
      const bad = c.to != null && c.endedBy === 'page' && c.seconds < need * 0.9;
      return `<tr><td class="n">${clock(c.from)}</td><td class="n">${c.step || ''}</td><td>${escHtml(c.text)}${c.companion ? `<div class="d">${escHtml(c.companion)}</div>` : ''}</td><td class="n${bad ? ' bad' : ''}">${c.to == null ? 'open' : round(c.seconds)}${c.endedBy === 'me' ? ' *' : ''}</td><td class="n">${need}</td><td class="n">${l ? round(l.start - c.from, 2) : '–'}</td><td class="n">${l ? (ls.some((x) => x.cut) ? `<span class="bad">cut ${round(ls.reduce((s, x) => s + ((x.end || x.start) - x.start), 0))}/${round(ls.reduce((s, x) => s + (x.full || 0), 0))}</span>` : round(ls.reduce((s, x) => s + (x.full || 0), 0))) : '–'}</td><td class="n">${l && l.playedLufs != null ? l.playedLufs : ''}</td><td class="n${c.contrast && c.contrast.median < 4.5 ? ' bad' : ''}">${c.contrast ? c.contrast.median : ''}</td></tr>`;
    })
    .join('\n');
  const stages = (S.stages || []).map((s) => `<tr><td class="n">${s.n}</td><td>${escHtml(s.instruction)}${s.readable && s.readable !== s.instruction ? `<div class="d">${escHtml(s.readable)}</div>` : ''}</td><td>${escHtml(s.how)}${s.strokes ? ` (${s.strokes} strokes)` : ''}</td><td class="n">${s.secondsToFirstAction == null ? '–' : s.secondsToFirstAction}</td><td class="n">${s.done ? s.seconds : 'not done'}</td><td class="n${s.wrongAttempts ? ' bad' : ''}">${s.wrongAttempts}</td></tr>`).join('\n');
  const timeline = (log.events || [])
    .filter((e) => !['label', 'speech-start'].includes(e.type))
    .map((e) => `<tr><td class="n">${clock(e.t)}</td><td class="n">${e.step || ''}</td><td>${escHtml(e.type)}</td><td>${escHtml(e.what || e.text || '')}${e.why ? `<div class="d">why: ${escHtml(e.why)}</div>` : ''}</td><td class="n">${e.shot ? `<a href="${file(e.shot)}">${e.shot}</a>` : ''}</td></tr>`)
    .join('\n');
  const gallery = (log.shots || []).map((s) => `<figure>${img(s.n)}<figcaption><b>${s.n}</b> · ${clock(s.t)}${s.step ? ` · step ${s.step}` : ''} · ${escHtml(s.reason)}</figcaption></figure>`).join('\n');
  const clipRows = Object.entries(A.clips || {})
    .slice(0, 200)
    .map(([id, c]) => `<tr><td>${id}</td><td class="n">${c.seconds ?? ''}</td><td class="n">${c.lufs ?? (c.silent ? 'silent' : '')}</td><td class="n">${c.peakDb ?? ''}</td><td class="n">${c.bitrate ? Math.round(c.bitrate / 1000) : ''}</td><td class="n">${c.sampleRate || ''}</td><td class="n">${c.leadSilence ?? ''}</td></tr>`)
    .join('\n');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Simulated participant: ${escHtml(persona.id)}</title>
<style>
:root{color-scheme:light dark;--ink:#1d2622;--muted:#5d6a63;--line:#d9ddd6;--bg:#fbfaf6;--panel:#fff;--bad:#a3271f}
@media (prefers-color-scheme:dark){:root{--ink:#e9ece6;--muted:#a4b0a8;--line:#35423a;--bg:#151b18;--panel:#1c2420;--bad:#ff8f84}}
body{margin:0;font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--ink);background:var(--bg)}
main{max-width:1180px;margin:0 auto;padding:28px 20px 80px}
h1{font-size:1.6rem;margin:0 0 4px;text-wrap:balance}h2{font-size:1.15rem;margin:36px 0 10px}
p{max-width:75ch}.lead{color:var(--muted)}
.note{border:1px solid var(--line);border-left:4px solid #8a6d0b;background:var(--panel);padding:10px 14px;border-radius:6px;max-width:90ch}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:16px 0}
.card{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:10px 12px}.card b{display:block;font-size:1.3rem;font-variant-numeric:tabular-nums}.card span{color:var(--muted);font-size:.82rem}
table{border-collapse:collapse;width:100%;background:var(--panel);border:1px solid var(--line)}
th,td{padding:7px 9px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
th{font-size:.78rem;text-transform:uppercase;letter-spacing:.04em;color:var(--muted)}
td.n{font-variant-numeric:tabular-nums;white-space:nowrap}.d{color:var(--muted);font-size:.84rem}.bad{color:var(--bad);font-weight:600}
.sev{color:#fff;border-radius:999px;padding:2px 9px;font-size:.76rem;font-weight:600}
img.thumb{width:200px;height:auto;border:1px solid var(--line);border-radius:4px;display:block}
.scroll{overflow-x:auto}
details{margin:6px 0}summary{cursor:pointer;color:var(--muted)}pre{white-space:pre-wrap;font-size:.8rem;margin:6px 0}
.gallery{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px}
figure{margin:0;background:var(--panel);border:1px solid var(--line);border-radius:6px;overflow:hidden}figure img{width:100%;height:auto;display:block}figcaption{padding:6px 8px;font-size:.8rem;color:var(--muted)}
</style></head><body><main>
<h1>Simulated participant: ${escHtml(persona.id)}</h1>
<p class="lead">${escHtml(persona.who)}</p>
<p class="note"><b>What this is.</b> ${escHtml(log.meta.honesty)}</p>
<div class="cards">
<div class="card"><b>${S.endCardReached ? 'yes' : 'no'}</b><span>end card reached</span></div>
<div class="card"><b>${S.stepsReached.length} / ${S.stepsExpected}</b><span>steps seen</span></div>
<div class="card"><b>${clock(S.totalSeconds)}</b><span>length of the visit</span></div>
<div class="card"><b>${S.stuckMoments}</b><span>stuck moments</span></div>
<div class="card"><b>${S.deadClicks}</b><span>clicks without effect (of ${S.actions} actions)</span></div>
<div class="card"><b>${S.counts.critical + S.counts.high}</b><span>critical or high findings</span></div>
<div class="card"><b>${S.counts.medium}</b><span>medium findings</span></div>
<div class="card"><b>${S.counts.low + S.counts.info}</b><span>low or info</span></div>
</div>
<p class="d">Page: ${escHtml(log.meta.page)} · ${escHtml(log.meta.started)} · ${escHtml(log.meta.mode)} · ${escHtml(log.meta.browser)} · ${escHtml(deviceWords(persona))} · pacer ${escHtml(log.meta.pacer)} · lesson clock at ${S.lessonClockRate == null ? '?' : Math.round(S.lessonClockRate * 100) + ' %'} of real time, picture drawn about ${S.drawnFramesPerSecond ?? '?'} times a second · browser voice: ${escHtml(log.meta.browserVoice)} · ${escHtml(S.groundTruth)}</p>

<h2>Findings (${F.length})</h2>
<p class="d">Each finding is a recorded fact that crossed a stated line. The line used and the measured value are given so that it can be checked by hand.</p>
<div class="scroll"><table><thead><tr><th>Severity</th><th>Finding</th><th>Measured</th><th>When</th><th>Screenshot</th></tr></thead><tbody>
${rows || '<tr><td colspan="5">No findings.</td></tr>'}
</tbody></table></div>

<h2>The guest’s tasks (“Your turn”)</h2>
<div class="scroll"><table><thead><tr><th>#</th><th>Instruction on screen</th><th>How it was done</th><th>Seconds to first action</th><th>Seconds to done</th><th>Attempts without effect</th></tr></thead><tbody>
${stages || '<tr><td colspan="6">No interactive task was reached.</td></tr>'}
</tbody></table></div>

<h2>Sound</h2>
<ul>${(A.plain || ['Not measured.']).map((p) => `<li>${escHtml(p)}</li>`).join('')}</ul>
<p class="d">Reference: ${REFERENCE_LUFS} LUFS (${escHtml((A.reference || {}).why || '')}). Loudness is the integrated loudness of EBU R 128, measured by ffmpeg on the signal the page sent to its audio output (Web Audio) or on the clip file times the player’s volume (HTMLAudio). The simulated participant cannot hear: these are measurements, not a judgement of how the voice sounds.</p>
${clipRows ? `<details><summary>${Object.keys(A.clips).length} clips measured</summary><div class="scroll"><table><thead><tr><th>Clip</th><th>Seconds</th><th>LUFS</th><th>Peak dBFS</th><th>kbit/s</th><th>Hz</th><th>Silence at start (s)</th></tr></thead><tbody>${clipRows}</tbody></table></div></details>` : ''}

<h2>Caption lines (${(log.captions || []).length})</h2>
<p class="d">On screen: seconds the line stayed (* = it changed because of the participant’s own action). Needed: seconds this persona needs to read it. Speech: seconds from caption to speech start, and its length (“cut a/b” = stopped after a of b seconds). LUFS as played. Contrast against the pixels behind the text.</p>
<div class="scroll"><table><thead><tr><th>When</th><th>Step</th><th>Caption</th><th>On screen</th><th>Needed</th><th>Speech after</th><th>Speech</th><th>LUFS</th><th>Contrast</th></tr></thead><tbody>
${caps}
</tbody></table></div>

<h2>Time line</h2>
<details><summary>${(log.events || []).length} entries</summary><div class="scroll"><table><thead><tr><th>When</th><th>Step</th><th>What</th><th>Detail</th><th>Shot</th></tr></thead><tbody>
${timeline}
</tbody></table></div></details>

<h2>Screenshots (${(log.shots || []).length}; ${pk.shots.length} of them are in the packet)</h2>
<details><summary>show all</summary><div class="gallery">
${gallery}
</div></details>
</main></body></html>
`;
}

module.exports = { packet, html, narrative, chooseShots };
