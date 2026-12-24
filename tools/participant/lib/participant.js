// The simulated participant: what it perceives, how it acts, and what it writes down.
// It knows the page only through tools/participant/lib/page-agent.js (visible text and controls, played speech) and
// through screenshots, and it acts only with real input: the mouse, a finger or the keyboard.
// The lesson flow (what it does with what it sees) is in flow.js.
const fs = require('fs');
const os = require('os');
const path = require('path');
const png = require('./png.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const countWords = (s) => (String(s).match(/[A-Za-zÀ-ÿ0-9'’-]+/g) || []).length;
const countJa = (s) => (String(s).match(/[\u3040-\u30ff\u4e00-\u9fff]/g) || []).length;
const isJapanese = (s) => countJa(s) > countWords(s) * 2;
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const round = (x, n = 2) => (x == null || isNaN(x) ? null : Math.round(x * 10 ** n) / 10 ** n);
const q = (s) => '“' + String(s).replace(/\s+/g, ' ').trim() + '”';
const STEP_RE = /^step\s*(\d+)\s*[·•:.\-–—]\s*(.+)$/i;
const RESTART_RE = /\b(again|another)\b|restart|start over/i;
const short = (s, n = 70) => (String(s).length > n ? String(s).slice(0, n - 1) + '…' : String(s));
const hasWords = (s) => (String(s).match(/[A-Za-zÀ-ÿ0-9\u3040-\u30ff\u4e00-\u9fff]/g) || []).length >= 2;
// A control in the words a sighted learner sees on it. A picture without words is called a picture button; the name a
// screen reader would say for it is given beside it and marked as such (the tool recognises pictures only by that name).
function label(c) {
  if (!c) return '';
  const shown = String(c.shown || '').trim(),
    name = String(c.name || '').trim();
  if (hasWords(shown)) return short(shown, 70);
  if (!name) return shown ? `${shown} (a picture button)` : `an unnamed ${c.kind}`;
  return `${shown ? shown + ' ' : ''}(a picture button; its name for screen readers is ${short(name, 60)})`;
}

class Participant {
  constructor({ page, cdp, persona, outDir, opts }) {
    this.page = page;
    this.cdp = cdp;
    this.persona = persona;
    this.out = outDir;
    this.opts = opts;
    this.fast = !!opts.fast;
    this.speed = opts.speed || 1;
    this.t0 = Date.now();
    this.S = null;
    this.onScreen = new Map(); // key -> text now on screen
    this.captionNow = null;
    this.captions = []; // every caption line shown (closed or open)
    this.narr = new Map(); // id -> narration line
    this.clipWanted = new Set();
    this.readUntil = 0; // when the participant has finished reading what is on screen
    this.lastChange = 0; // last time anything visible changed
    this.lastAction = null;
    this.lastShotAt = -99;
    this.shotN = 0;
    this.wantShot = null;
    this.pointer = { x: 20, y: 20 };
    this.step = { n: 0, title: '', since: 0 };
    this.navSeen = new Map(); // control name -> set of steps in which it was usable
    this.bars = new Map();
    this.pendingContrast = [];
    this.pcm = [];
    this.changes = []; // every change of visible text, kept so that the effect of an action can be told from what was running anyway
    this.frontNow = null; // the window in front, since when, and the action it followed (if any)
    this.outside = new Map(); // links that leave the lesson: seen, never followed
    this.gapMax = 0;
    this.log = {
      meta: {},
      events: [], // the time line: what appeared, what was done, what was noted
      captions: this.captions,
      texts: [], // other changing text (hints, panels), with on-screen durations
      narration: [], // filled at the end from this.narr
      actions: [],
      stages: [], // the interactive stages of "Your turn"
      steps: [], // every step reached, with times
      shots: [],
      truth: [], // samples from the page's debug hook, when it has one
      frames: [],
      seenTexts: {}, // every distinct visible text with its size (for the small-text check)
      seenControls: {}, // every distinct control seen, with its smallest size
      layout: [], // horizontal overflow, covered or blocked controls
      tabAudits: [],
      errors: [],
      audio: {},
      outsideLinks: [], // links that leave the lesson (another site, a new tab): seen, measured, never followed
      machine: { cpus: os.cpus().length, load: [] }, // how busy the test machine was (1-minute load average, every 10 s)
    };
  }

  // ------------------------------------------------------------------ time and notes
  t() {
    return (Date.now() - this.t0) / 1000;
  }
  rel(ms) {
    return ms == null ? null : round((ms - this.t0) / 1000, 2);
  }
  note(type, data) {
    const e = Object.assign({ t: round(this.t(), 2), type, step: this.step.n || 0 }, data);
    this.log.events.push(e);
    if (this.opts.verbose) console.log(`[${e.t.toFixed(1).padStart(6)}] ${type}: ${e.text || e.what || e.label || ''}${e.why ? ' — ' + e.why : ''}`.slice(0, 220));
    return e;
  }

  // ------------------------------------------------------------------ the reading model
  readSeconds(text) {
    if (this.fast) return 0;
    const r = this.persona.reading,
      ja = countJa(text),
      w = countWords(text);
    let s;
    if (ja > w * 2) s = r.caption === 'ja' ? (ja / r.cpm) * 60 : 0.3;
    else s = (w / r.wpm) * 60;
    return (s + 0.4) / this.speed;
  }
  // the line of a caption this participant reads: the Japanese line or the English one beside it
  readable(cap) {
    if (!cap) return '';
    if (this.persona.reading.caption === 'ja') return isJapanese(cap.text) ? cap.text : cap.companion && isJapanese(cap.companion) ? cap.companion : cap.text;
    return isJapanese(cap.text) && cap.companion ? cap.companion : cap.text;
  }
  doneReading() {
    return this.t() >= this.readUntil;
  }
  willRead(text, from) {
    const start = Math.max(this.readUntil, from == null ? this.t() : from);
    this.readUntil = start + this.readSeconds(text);
  }

  // ------------------------------------------------------------------ perceiving
  async look(opts = {}) {
    let raw;
    try {
      raw = await this.page.evaluate((o) => window.__vp.look(o), { truth: true });
    } catch (e) {
      await sleep(150);
      raw = await this.page.evaluate((o) => window.__vp.look(o), { truth: true });
    }
    this.absorb(raw);
    const S = (this.S = this.snapshot(raw));
    // which window is in front, since when, and whether it came up after something I pressed
    const root = S.front ? S.front.root : null;
    if (root !== (this.frontNow ? this.frontNow.root : null)) {
      const a = this.lastAction;
      this.frontNow = root ? { root, since: S.t, by: a && this.byMe(S.t, 1.5) ? { n: a.n, label: a.label, name: a.name || a.label } : null } : null;
    }
    if (S.front) {
      S.front.by = this.frontNow.by;
      this.frontSeen = S.t; // (a caption that comes back when the window goes is not a new line: see absorb)
    }
    // a sample of the hands and utensils taken while a window or panel that I opened myself was up says nothing about the page
    const tr = this.log.truth[this.log.truth.length - 1];
    if (tr && tr.t === S.t && ((S.front && this.frontNow.by) || [...(this.regions || new Map()).values()].some((r) => r.mine))) tr.own = true;
    // how busy the machine is, every 10 s
    const M = this.log.machine;
    if (!M.load.length || S.t - M.load[M.load.length - 1].t >= 10) M.load.push({ t: round(S.t, 1), load1: round(os.loadavg()[0], 2) });
    if (!opts.noShot) {
      if (this.wantShot) await this.shot(this.wantShot.reason, { kind: this.wantShot.kind });
      else if (this.t() - this.lastShotAt >= (this.fast ? 8 : 5)) await this.shot('what the screen looked like while I waited', { kind: 'periodic' });
    }
    return S;
  }
  snapshot(raw) {
    const S = raw;
    S.t = this.rel(raw.now);
    for (const tx of S.texts) tx.since = (this.onScreen.get(tx.key) || {}).from;
    const seen = (c) => c.hit === 'ok' || c.hit === 'partly';
    // a link that leaves the lesson (another site, a new tab) is seen and measured, but never within reach: the participant
    // stays in the lesson
    S.leaving = S.controls.filter((c) => c.leaves && (seen(c) || c.hit === 'scrolled-out'));
    for (const c of S.leaving) {
      if (this.outside.has(c.name)) continue;
      const rec = { t: S.t, step: this.step.n, name: c.name, shown: c.shown, why: c.leaves, width: c.rect.width, height: c.rect.height, region: c.region ? c.region.name : '' };
      this.outside.set(c.name, rec);
      this.log.outsideLinks.push(rec);
      this.note('outside-link', { what: `a link that leaves the lesson (not followed): ${q(label(c))}; ${c.leaves}`, name: c.name, why: c.leaves });
    }
    S.usable = S.controls.filter((c) => seen(c) && !c.disabled && !c.leaves);
    // not in view, but in a box that scrolls: a learner finds these by scrolling
    S.further = S.controls.filter((c) => c.hit === 'scrolled-out' && !c.disabled && !c.leaves);
    S.covered = S.controls.filter((c) => c.hit === 'covered');
    // a window in front: two or more controls lie covered by one and the same panel, which has usable controls of its own
    S.front = null;
    const roots = new Map();
    for (const c of S.covered) if (c.coverRoot && c.coverRoot !== c.root) roots.set(c.coverRoot, (roots.get(c.coverRoot) || 0) + 1);
    for (const [root, n] of [...roots].sort((a, b) => b[1] - a[1])) {
      const own = S.usable.filter((c) => c.root === root);
      if (n >= 2 && own.length) {
        S.front = { root, controls: own.concat(S.further.filter((c) => c.root === root)), texts: S.texts.filter((tx) => tx.root === root && !tx.control), region: (own.find((c) => c.region) || {}).region || null };
        break;
      }
    }
    S.reach = S.front ? S.front.controls : S.usable.concat(S.further);
    const head = S.texts.map((tx) => STEP_RE.exec(tx.text)).find(Boolean);
    S.stepHeading = head ? { n: Number(head[1]), title: head[2].trim() } : null;
    return S;
  }
  absorb(raw) {
    const now = this.rel(raw.now);
    this.justClosed = [];
    // --- every change of visible text
    const liveTicks = new Set(raw.events.filter((ev) => ev.live && !ev.control).map((ev) => ev.t));
    for (const ev of raw.events) {
      const t = this.rel(ev.t);
      if (ev.control) {
        if (ev.ev === 'change') this.note('label', { t, text: ev.text, was: ev.was, what: `a button's label changed from ${q(ev.was)} to ${q(ev.text)}` });
        this.lastChange = Math.max(this.lastChange, t);
        this.changes.push({ t, kind: 'label', key: ev.control });
        continue;
      }
      const old = this.onScreen.get(ev.key);
      // (a line that changes in the same instant as a caption is its translation: it runs with the caption)
      this.changes.push({ t, kind: ev.live ? 'live' : 'text', region: ev.region ? ev.region.name : old ? old.region : '', withLive: !ev.live && liveTicks.has(ev.t), key: ev.key });
      if (old && (ev.ev === 'change' || ev.ev === 'gone')) {
        this.closeText(old, t);
        this.justClosed.push(old);
      }
      if (ev.ev === 'gone') {
        this.onScreen.delete(ev.key);
        if (this.captionNow && this.captionNow.key === ev.key) this.captionNow = null;
      } else {
        const inDialog = !!ev.inDialog || !!(ev.region && ev.region.dialog);
        const head = STEP_RE.exec(ev.text);
        if (head) this.setStep(Number(head[1]), head[2].trim(), t);
        const entry = { key: ev.key, text: ev.text, from: t, to: null, live: ev.live, heading: ev.heading, fontPx: ev.fontPx, rect: ev.rect, ink: ev.ink, color: ev.color, alpha: ev.alpha, lang: ev.lang, region: ev.region ? ev.region.name : '', inDialog, step: this.step.n, sameTick: ev.t, cut: ev.cut };
        this.onScreen.set(ev.key, entry);
        const seen = this.log.seenTexts[ev.text] || (this.log.seenTexts[ev.text] = { fontPx: ev.fontPx, first: t, step: this.step.n, region: entry.region, clipped: ev.clipped, offscreen: ev.offscreen });
        seen.fontPx = Math.min(seen.fontPx, ev.fontPx);
        if (ev.clipped) seen.clipped = true;
        if (ev.offscreen) seen.offscreen = true;
        // cut off above or below by a box that clips or scrolls: only the words in `text` could be read
        if (ev.cut) {
          const id = ev.key + '|' + ev.cut.box,
            list = (this.log.cutTexts = this.log.cutTexts || []);
          let c = list.find((x) => x.id === id && x.step === this.step.n);
          if (!c) list.push((c = { id, t, step: this.step.n, region: entry.region, visible: ev.text, hiddenLines: ev.cut.hiddenLines, lines: ev.cut.lines, boxHeight: ev.cut.boxHeight, scrolls: ev.cut.scrolls, fullLength: ev.cut.full }));
          else if (ev.cut.hiddenLines > c.hiddenLines) Object.assign(c, { visible: ev.text, hiddenLines: ev.cut.hiddenLines, lines: ev.cut.lines });
          if (!this.wantShot) this.wantShot = { reason: `text was cut off at the edge of a box ${ev.cut.boxHeight} px high`, kind: 'layout' };
        }
        if (ev.live && !inDialog && !ev.heading && ev.fontPx >= 9) {
          entry.caption = true;
          entry.n = this.captions.length + 1;
          // the same line again after a window that lay over it has gone: it came back, it is not a new line
          const prev = this.captions[this.captions.length - 1];
          if (prev && prev.text === ev.text && prev.step === this.step.n && prev.to != null && this.frontSeen != null && this.frontSeen >= prev.to - 1) entry.back = { of: prev.n, hiddenSeconds: round(t - prev.to, 1) };
          this.captions.push(entry);
          this.captionNow = entry;
          this.wantShot = { reason: 'a new caption line appeared', kind: 'caption' };
          this.pendingContrast.push(entry);
        } else if (!ev.heading && !inDialog) {
          // other text that comes and goes in the lesson (hints, answers, small windows): kept with its time on screen
          entry.rec = { text: ev.text, from: t, to: null, seconds: null, fontPx: ev.fontPx, region: entry.region, step: this.step.n, live: ev.live };
          this.log.texts.push(entry.rec);
          if (!seen.measured) {
            seen.measured = true;
            this.pendingContrast.push(entry);
          }
        }
      }
      this.lastChange = Math.max(this.lastChange, t);
    }
    // panels that opened or closed (named regions of the page: a settings window, a close-up window, a guide)
    {
      const open = new Map();
      for (const o of this.onScreen.values()) if (o.region && !o.caption) open.set(o.region, (open.get(o.region) || []).concat(o));
      this.regions = this.regions || new Map();
      for (const [name, list] of open) {
        if (!this.regions.has(name)) {
          // mine: it came up when I pressed a control that says it opens something (a settings button, a menu)
          const a = this.lastAction;
          this.regions.set(name, { from: now, mine: !!(a && a.opens && this.byMe(now, 1.5)) });
          const text = list.map((o) => o.text).join(' · ');
          this.note('panel', { t: now, name, text: text.slice(0, 400), what: `a panel appeared: ${q(name)}` });
          if (!this.wantShot) this.wantShot = { reason: `the panel ${q(name)} appeared`, kind: 'panel' };
        }
      }
      for (const [name, r] of this.regions) {
        if (!open.has(name)) {
          this.regions.delete(name);
          this.note('panel-gone', { t: now, name, seconds: round(now - r.from, 1), what: `the panel ${q(name)} went away` });
        }
      }
    }
    // a caption's companion line (the translation shown with it): text that changed in the same instant, right beside it
    for (const cap of this.captions.slice(-3)) {
      if (cap.companion != null) continue;
      for (const o of [...this.onScreen.values(), ...this.justClosed]) {
        if (o === cap || o.live || o.heading || o.sameTick !== cap.sameTick) continue;
        // a translation is in the other language (a hint that happens to change in the same moment is not one)
        if (isJapanese(o.text) === isJapanese(cap.text)) continue;
        if (Math.abs(o.rect.y - (cap.rect.y + cap.rect.height)) < 40 && Math.abs(o.rect.x - cap.rect.x) < 40) cap.companion = o.text;
      }
    }
    for (const cap of this.captions) {
      if (cap.announced) continue;
      cap.announced = true;
      this.note('caption', { t: cap.from, n: cap.n, text: cap.text, companion: cap.companion || undefined, what: `caption: ${q(cap.text)}` });
      this.willRead(this.readable(cap), cap.from);
    }
    // --- what is played
    for (const l of raw.lines) {
      if (!l.narration) continue;
      let rec = this.narr.get(l.id);
      if (!rec) {
        rec = { id: l.id };
        this.narr.set(l.id, rec);
      }
      const wasStarted = rec.start != null,
        wasEnded = rec.end != null;
      Object.assign(rec, { api: l.api, requested: this.rel(l.requested), start: this.rel(l.start), end: this.rel(l.end), full: round(l.full, 2), played: round(l.played, 2), cut: !!l.cut, how: l.how, clip: l.clip, text: l.text, lang: l.lang, rate: l.rate, voice: l.voice, emulated: l.emulated, volume: l.volume, output: l.output, never: l.never, dropped: l.dropped });
      if (l.clip) this.clipWanted.add(l.clip);
      if (rec.caption === undefined) {
        // what this line belongs to: the caption that appeared in the same moment, or else what the participant just did
        // (a question asked, a sample of the voice)
        const at = rec.requested,
          cap = this.captions.filter((c) => Math.abs(c.from - at) <= 0.7).sort((a, b) => Math.abs(a.from - at) - Math.abs(b.from - at))[0],
          a = this.lastAction;
        rec.caption = cap ? cap.n : null;
        rec.captionText = cap ? cap.text : null;
        rec.captionAt = cap ? cap.from : null;
        rec.after = !cap && a && at >= a.t - 0.05 && at <= (a.done == null ? this.t() : a.done) + 2.5 ? { n: a.n, label: a.label, verb: a.verb } : null;
        rec.step = this.step.n;
      }
      const about = rec.captionText ? ` for the caption ${q(rec.captionText.slice(0, 60))}` : rec.after ? ` after I ${rec.after.verb} ${q(rec.after.label)}` : '';
      if (!wasStarted && rec.start != null) this.note('speech-start', { t: rec.start, line: rec.id, what: 'speech started' + about + (rec.text ? `: ${q(rec.text.slice(0, 60))}` : '') });
      if (!wasEnded && rec.end != null) {
        // cut by the participant when one of its actions fell inside the line (or was under way when it stopped)
        const during = rec.cut ? this.log.actions.filter((a) => a.t >= rec.start - 0.05 && a.t <= rec.end + 0.1).pop() : null;
        rec.cutBy = during ? during.n : rec.cut && this.byMe(rec.end, 1.2) ? this.lastAction.n : null;
        this.note('speech-end', { t: rec.end, line: rec.id, cut: rec.cut, what: rec.cut ? `speech was cut off after ${round(rec.end - rec.start, 1)} s of ${rec.full} s` : rec.never ? 'the browser could not speak this line' : 'speech finished' });
      }
    }
    for (const c of raw.captures || []) {
      const rec = this.narr.get(c.line);
      if (!rec) continue;
      if (c.silent) rec.outputSilent = true;
      if (c.firstSound) rec.firstSound = this.rel(c.firstSound);
      if (c.b64) this.pcm.push({ line: c.line, rate: c.rate, b64: c.b64 });
    }
    this.log.audio = Object.assign(this.log.audio, raw.audio);
    // --- progress bars: is something still running?
    for (const b of raw.bars || []) {
      const old = this.bars.get(b.key);
      if (!old || Math.abs(old.value - b.value) > 0.002) {
        // the last four seconds of a bar that is filling: how fast it runs by itself (see barRate)
        const hist = old && b.value > old.value ? (old.hist || []).filter((s) => s.t >= now - 4) : [];
        hist.push({ t: now, v: b.value });
        this.bars.set(b.key, { value: b.value, at: now, rect: b.rect, from: old ? old.from : b.value, seen: b.seen, hist });
        if (old) this.lastBarMove = now;
      }
    }
    // --- frames
    const f = raw.frames;
    if (f) this.gapMax = Math.max(this.gapMax, f.maxGapMs || 0);
    if (f && (!this.lastFrames || now - this.lastFrames.t >= 5)) {
      if (this.lastFrames) {
        const dt = now - this.lastFrames.t;
        // one window of about five seconds: how fast the lesson clock ran against the wall clock, and the longest time the
        // page stood still in it (maxGapMs)
        this.log.frames.push({ from: this.lastFrames.t, t: now, drawnPerSecond: round((f.drawn - this.lastFrames.drawn) / dt, 1), runsPerSecond: round((f.drawn + f.logic - this.lastFrames.drawn - this.lastFrames.logic) / dt, 1), clockRate: round((f.clock - this.lastFrames.clock) / Math.max(0.01, f.real - this.lastFrames.real), 3), drawBlockMs: f.drawBlockMs, maxGapMs: this.gapMax });
      }
      this.lastFrames = { t: now, drawn: f.drawn, logic: f.logic, clock: f.clock, real: f.real };
      this.gapMax = 0;
    }
    // --- controls: sizes, covered or blocked ones, sideways overflow
    const usable = raw.controls.filter((c) => (c.hit === 'ok' || c.hit === 'partly') && !c.disabled),
      covered = raw.controls.filter((c) => c.hit === 'covered');
    for (const c of raw.controls) {
      if (c.hit === 'offscreen' || c.hit === 'scrolled-out' || !c.name) continue;
      // (the size is that of the area a finger can use: a tick box counts together with the label it sits in)
      const size = c.tap || c.rect,
        id = c.kind + ':' + c.name,
        s = this.log.seenControls[id] || (this.log.seenControls[id] = { name: c.name, shown: label(c), kind: c.kind, first: now, step: this.step.n, width: size.width, height: size.height, region: c.region ? c.region.name : '', group: c.group, used: 0, usable: false });
      if (size.width * size.height < s.width * s.height) Object.assign(s, { width: size.width, height: size.height });
      if (c.tap) s.withLabel = true;
      if (c.leaves) s.leaves = c.leaves;
      if (c.hit !== 'covered' && !c.disabled) s.usable = true;
      if (c.fontPx) s.fontPx = Math.min(s.fontPx || 99, c.fontPx);
    }
    const flag = (kind, c, extra) => {
      const id = kind + '|' + c.kind + ':' + c.name;
      let e = this.log.layout.find((x) => x.id === id);
      if (!e) {
        e = Object.assign({ id, kind, name: c.name, control: c.kind, first: now, last: now, step: this.step.n, rect: c.rect, looks: 0 }, extra);
        this.log.layout.push(e);
        this.wantShot = this.wantShot || { reason: `the control ${q(c.name)} is ${kind === 'blocked' ? 'visible but does not react' : 'partly hidden'}`, kind: 'layout' };
      }
      e.last = now;
      e.looks++;
    };
    // a panel with controls of its own that lies in front (settings, a window) covers things by design: not flagged
    const panelInFront = (c) => !!c.coverRoot && c.coverRoot !== c.root && usable.some((u) => u.root === c.coverRoot);
    for (const c of usable) {
      if (c.blocked) flag('blocked', c, { by: c.blocked });
      else if (c.hit === 'partly' && !panelInFront(c)) flag('partly-covered', c, { by: c.coveredBy });
      if (c.rect.x < -2 || c.rect.x + c.rect.width > raw.vw + 2) flag('off-screen-sideways', c, {});
    }
    // a control that lies covered while its neighbours are free
    if (covered.length && covered.length <= 2 && usable.length >= 3) for (const c of covered) if (!panelInFront(c)) flag('covered', c, { by: c.coveredBy });
    // how each control looks while it does not have keyboard focus (to tell whether focus can be seen)
    for (const c of raw.controls) if (c.sig && !c.focused) (this.unfocused = this.unfocused || new Map()).set(c.key, c.sig);
    if (raw.scrollW > raw.vw + 1 || raw.bodyScrollW > raw.vw + 1) {
      let e = this.log.layout.find((x) => x.kind === 'sideways-scroll');
      if (!e) this.log.layout.push((e = { id: 'sideways-scroll', kind: 'sideways-scroll', first: now, step: this.step.n, pageWidth: Math.max(raw.scrollW, raw.bodyScrollW), viewport: raw.vw, looks: 0 }));
      e.last = now;
      e.looks++;
    }
    // --- ground truth from the page's own debug hook (never used to decide)
    if (raw.truth && (!this.lastTruthAt || now - this.lastTruthAt >= 1)) {
      this.lastTruthAt = now;
      const tr = raw.truth,
        pts = {};
      if (tr.steps) this.log.meta.truthSteps = tr.steps;
      for (const k in tr.points || {}) {
        const p = tr.points[k];
        pts[k] = p.behind ? 'behind' : !p.onScreen ? 'off' : p.covered ? [p.x, p.y, p.covered] : [p.x, p.y];
      }
      this.log.truth.push({ t: now, step: this.step.n, caption: this.captionNow ? this.captionNow.n : null, guestPhase: tr.guest ? tr.guest.phase : undefined, busy: tr.guest ? tr.guest.busy : undefined, closeup: tr.closeup ? tr.closeup.shown || null : undefined, teacher: tr.teacher, points: pts });
    }
  }
  // did this happen because of the participant's last action (from when it began until shortly after it was done)?
  // The first visible change after an action is its effect, however long a busy page takes over it (a.pending).
  byMe(t, slack = 0.9) {
    const a = this.lastAction;
    if (!a || t < a.t - 0.05) return false;
    return a.done == null || a.pending || t <= Math.max(a.done, a.effectAt || 0) + slack;
  }
  // the step the learner is in, read from the heading "Step N · title"
  setStep(n, title, t) {
    if (n === this.step.n && title === this.step.title) return false;
    const prev = this.log.steps[this.log.steps.length - 1];
    if (prev && prev.to == null) prev.to = t;
    this.step = { n, title, since: t };
    const visit = this.log.steps.filter((s) => s.n === n).length + 1;
    this.log.steps.push({ n, title, from: t, to: null, visit, mode: this.mode || 'main', instructor: this.instructor ? this.instructor.name : '' });
    this.stepState = { aids: this.planAids ? this.planAids(n) : [], captions0: this.captions.length, asked: [], views: [], nextAt: -9 };
    this.stage = null;
    if (this.stuck && this.settleStuck) this.settleStuck({ t }, true); // the lesson moved on: the stuck moment is over
    this.stuck = null;
    this.idleSince = null;
    this.note('step', { t, what: `the heading changed to “Step ${n} · ${title}”`, n, title, visit });
    this.wantShot = { reason: `step ${n} began`, kind: 'step' };
    return true;
  }
  closeText(entry, t) {
    if (entry.to != null) return;
    entry.to = t;
    entry.seconds = round(t - entry.from, 2);
    // did the page take it away, or did it go because of something the participant just did?
    // (a task's instruction goes away because the participant did the task, even when the page takes a while over it)
    entry.endedBy = this.byMe(t) || (entry.caption && this.stage && this.stage.captionN === entry.n && this.stage.actions > 0) ? 'me' : 'page';
    if (entry.rec) Object.assign(entry.rec, { to: t, seconds: entry.seconds, endedBy: entry.endedBy });
  }

  // ------------------------------------------------------------------ screenshots
  async shot(reason, o = {}) {
    const t = this.t();
    if (!o.force && o.kind !== 'action' && t - this.lastShotAt < 0.6) {
      this.wantShot = null;
      return null;
    }
    this.wantShot = null;
    let buf;
    try {
      await this.page.evaluate(() => window.__vp.drawNow && window.__vp.drawNow());
      buf = await this.page.screenshot({ type: 'png' });
    } catch (e) {
      return null;
    }
    const full = png.decode(buf),
      vw = (this.S && this.S.vw) || this.persona.device.viewport.width,
      scale = full.width / vw; // image pixels per CSS pixel
    this.lastImage = { img: full, scale, t };
    this.measureContrast(full, scale);
    const fitted = png.fit(full, 1000, 1100),
      k = scale * fitted.scale,
      img = fitted.scale === 1 ? { width: full.width, height: full.height, data: Buffer.from(full.data) } : fitted.img;
    if (o.mark) png.drawMarker(img, o.mark.x * k, o.mark.y * k, Math.max(10, Math.round(16 * Math.min(1, k * 1.2))));
    if (o.path) for (let i = 1; i < o.path.length; i++) png.drawLine(img, o.path[i - 1].x * k, o.path[i - 1].y * k, o.path[i].x * k, o.path[i].y * k);
    if (o.box) png.drawRect(img, o.box.x * k, o.box.y * k, o.box.width * k, o.box.height * k);
    const n = ++this.shotN,
      file = 'shots/' + String(n).padStart(3, '0') + '.png';
    fs.writeFileSync(path.join(this.out, file), png.encode(img));
    this.lastShotAt = this.t();
    const rec = { n, t: round(t, 2), file, reason, kind: o.kind || 'look', step: this.step.n, caption: this.captionNow ? this.captionNow.n : null, mark: o.mark ? [Math.round(o.mark.x), Math.round(o.mark.y)] : undefined, width: img.width, height: img.height };
    this.log.shots.push(rec);
    return rec;
  }
  // contrast of new text against what is really drawn behind it (the caption panel is see-through over the 3D room)
  measureContrast(img, scale) {
    const todo = this.pendingContrast.splice(0),
      now = this.t();
    for (const e of todo) {
      if (e.to != null) continue;
      if (this.onScreen.get(e.key) !== e) continue;
      // measured on the text as it is now, and only once it has stopped fading or sliding in
      const cur = this.S && this.S.texts.find((x) => x.key === e.key && x.text === e.text);
      if (!cur) {
        if (now - e.from < 3) this.pendingContrast.push(e);
        continue;
      }
      const settled = (e.caption || now - e.from > 0.7) && (cur.alpha >= 0.95 || (e.lastAlpha != null && Math.abs(cur.alpha - e.lastAlpha) < 0.02)) && (!e.lastRect || (Math.abs(cur.rect.x - e.lastRect.x) < 1 && Math.abs(cur.rect.y - e.lastRect.y) < 1) || e.caption);
      e.lastAlpha = cur.alpha;
      e.lastRect = cur.rect;
      if (!settled) {
        this.pendingContrast.push(e);
        continue;
      }
      Object.assign(e, { alpha: cur.alpha, color: cur.color, ink: cur.ink, rect: cur.rect });
      const boxes = (e.ink && e.ink.length ? e.ink : [e.rect]).slice(0, 4);
      const text = png.luminance(e.color[0], e.color[1], e.color[2]);
      const ratios = [];
      let bgSum = [0, 0, 0],
        bgN = 0;
      for (const b of boxes) {
        const segs = Math.max(1, Math.min(8, Math.floor(b.width / 60)));
        for (let s = 0; s < segs; s++) {
          const c = png.crop(img, (b.x + (b.width * s) / segs) * scale, b.y * scale, (b.width / segs) * scale, b.height * scale);
          const n = c.width * c.height;
          if (n < 30) continue;
          const lum = new Float32Array(n);
          for (let i = 0; i < n; i++) lum[i] = png.luminance(c.data[i * 4], c.data[i * 4 + 1], c.data[i * 4 + 2]);
          const sorted = Float32Array.from(lum).sort();
          // the background is what most of the box shows; where letters fill much of it, the side away from the text colour
          const med = sorted[n >> 1],
            bg = Math.abs(med - text) < 0.02 ? (text < 0.5 ? sorted[Math.round(n * 0.9)] : sorted[Math.round(n * 0.1)]) : med;
          // a see-through text colour is mixed with the background it lies on
          const a = Math.min(1, e.alpha == null ? 1 : e.alpha),
            eff = a >= 0.99 ? text : text * a + bg * (1 - a);
          ratios.push(png.contrast(eff, bg));
          let r = 0,
            g = 0,
            bl = 0,
            k = 0;
          for (let i = 0; i < n; i++)
            if (Math.abs(lum[i] - bg) < 0.03) {
              r += c.data[i * 4];
              g += c.data[i * 4 + 1];
              bl += c.data[i * 4 + 2];
              k++;
            }
          if (k) {
            bgSum = [bgSum[0] + r / k, bgSum[1] + g / k, bgSum[2] + bl / k];
            bgN++;
          }
        }
      }
      if (!ratios.length) continue;
      ratios.sort((x, y) => x - y);
      e.contrast = { median: round(ratios[ratios.length >> 1], 2), lowest: round(ratios[0], 2), parts: ratios.length, partsBelow: ratios.filter((r) => r < 4.5).length, text: e.color, alpha: e.alpha, background: bgN ? bgSum.map((v) => Math.round(v / bgN)) : null, shot: this.shotN + 1 };
      const seen = this.log.seenTexts[e.text];
      if (seen && !seen.contrast) seen.contrast = e.contrast;
    }
  }

  // ------------------------------------------------------------------ finding things on screen
  // controls within reach: those in view first, then those a little scrolling would bring into view
  find(test, list) {
    const f = typeof test === 'function' ? test : (c) => test.test(c.name);
    return (list || this.S.reach).find(f) || null;
  }
  findAll(test, list) {
    const f = typeof test === 'function' ? test : (c) => test.test(c.name);
    return (list || this.S.reach).filter(f);
  }
  // bring a control into view the way this participant would: the wheel, or a swipe of the finger
  async scrollTo(c) {
    const input = this.persona.input;
    for (let tries = 0; tries < 5 && c && c.hit === 'scrolled-out'; tries++) {
      const sc = c.scroll,
        vertical = Math.abs(sc.dy) >= Math.abs(sc.dx),
        want = vertical ? sc.dy : sc.dx,
        size = vertical ? sc.height : sc.width,
        step = Math.sign(want) * Math.min(Math.abs(want), size * 0.7);
      const a = await this.act({ verb: `scrolled ${vertical ? (want > 0 ? 'down' : 'up') : 'sideways'} to look for`, label: label(c) || 'more controls', why: 'it was not in view', at: [sc.x, sc.y], input, wait: 0.9, any: true }, async () => {
        if (input === 'touch') {
          const from = { x: sc.x - (vertical ? 0 : -step / 2), y: sc.y - (vertical ? -step / 2 : 0) },
            to = { x: sc.x - (vertical ? 0 : step / 2), y: sc.y - (vertical ? step / 2 : 0) };
          await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
          for (let i = 1; i <= 6; i++) {
            await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + ((to.x - from.x) * i) / 6, y: from.y + ((to.y - from.y) * i) / 6 }] });
            await sleep(30);
          }
          await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        } else {
          await this.moveTo(sc.x, sc.y);
          await this.page.mouse.wheel(vertical ? 0 : step, vertical ? step : 0);
        }
        await sleep(350);
      });
      (this.log.scrolledFor = this.log.scrolledFor || []).push({ name: c.name, kind: c.kind, t: a.t, step: this.step.n, shot: a.shot, moved: a.changed });
      c = this.S.controls.find((x) => x.key === c.key) || null;
    }
    return c && c.hit !== 'scrolled-out' ? c : null;
  }

  // ------------------------------------------------------------------ acting: every action is real input at a place on screen
  signature(S) {
    return S.controls.map((c) => [c.key, c.name, c.hit, c.disabled, c.pressed, c.checked, c.expanded, c.value, c.current].join('~')).join('|') + '#' + (S.focus ? S.focus.key : '') + '#' + (S.stepHeading ? S.stepHeading.n : '');
  }
  // ---- what an action did. An effect counts only when it can be tied to the action: a change of the control that was
  // pressed, of its panel, of a window, of the step or of the task, speech that it started or stopped, or something
  // that changed in the very moment of the press. Caption lines and progress bars that were running anyway do not count.
  // The last kind ("in the moment of the press") is a weak tie and is logged as such (`weak`). Where the participant
  // knows what a press is for (a question asks for an answer in its own panel) the action is `strict`: weak ties do not
  // count, so that a panel which the lesson happens to show by itself in that half second cannot hide a dead button.
  // how fast a bar was filling by itself just now (share of the bar per second; 0 when it stood still)
  barRate(b) {
    const now = this.t(),
      h = (b.hist || []).filter((s) => s.t >= now - 4);
    if (h.length < 2) return 0;
    const first = h[0],
      last = h[h.length - 1];
    if (now - last.t > 1.5 || last.t - first.t < 0.25 || last.v <= first.v) return 0;
    return (last.v - first.v) / (last.t - first.t);
  }
  controlSig(S, c) {
    const x = S && S.controls.find((k) => k.key === c.key);
    if (!x || x.hit === 'offscreen') return 'gone';
    return [x.name, x.shown, x.disabled, x.pressed, x.checked, x.expanded, x.value, x.current].join('~');
  }
  effectBase(c) {
    const S = this.S;
    return {
      step: S && S.stepHeading ? S.stepHeading.n + '|' + S.stepHeading.title : '',
      front: S && S.front ? S.front.root : '',
      control: c ? this.controlSig(S, c) : null,
      keys: new Set(S ? S.controls.filter((x) => x.hit === 'ok' || x.hit === 'partly').map((x) => x.key) : []),
      sig: S ? this.signature(S) : '',
      bars: new Map([...this.bars].map(([k, b]) => [k, b.value])),
      barRates: new Map([...this.bars].map(([k, b]) => [k, this.barRate(b)])),
      barMoving: this.lastBarMove != null && this.t() - this.lastBarMove < 1.5,
      focus: S && S.focus ? S.focus.key : '',
      stage: this.stage ? this.stage.n : null,
      changes: this.changes.length,
      lastChange: this.lastChange,
    };
  }
  effectOf(a, desc, base, S, look) {
    const c = desc.control;
    if (desc.any) {
      // scrolling, strokes over the picture, taps on the picture: any visible change is what was asked for
      const moved = this.lastChange > base.lastChange + 0.001 || this.signature(S) !== base.sig || [...this.bars].some(([k, b]) => base.bars.get(k) !== b.value);
      return moved ? 'something on screen changed' : null;
    }
    const head = S.stepHeading ? S.stepHeading.n + '|' + S.stepHeading.title : '';
    if (head !== base.step) return 'the step changed';
    if ((S.front ? S.front.root : '') !== base.front) return S.front ? 'a window came to the front' : 'the window went away';
    if (c) {
      const now = this.controlSig(S, c);
      if (now !== base.control) return now === 'gone' ? 'the control went away' : 'the control itself changed';
    }
    if (a.input === 'keyboard' && (S.focus ? S.focus.key : '') !== base.focus) return 'keyboard focus moved';
    if ((this.stage ? this.stage.n : null) !== base.stage) return 'a new task began';
    for (const l of this.narr.values()) {
      if (l.after && l.after.n === a.n && l.start != null) return 'speech started';
      if (l.cut && l.end != null && l.end >= a.t - 0.05 && l.end <= a.done + 0.6) return 'the voice stopped';
    }
    const region = c && c.region ? c.region.name : null,
      inTask = base.stage != null || this.stage != null;
    for (const e of this.changes.slice(base.changes)) {
      if (e.t < a.t - 0.02) continue;
      if (e.kind === 'label') {
        if (c && e.key === c.key) return 'the control itself changed';
        if (inTask) return 'a button of the task changed';
        continue;
      }
      if (region && e.region === region) return `text changed in the same panel (${q(region)})`;
      // in a task of “Your turn” the text moves on only when the guest does something
      if (inTask) return 'the text of the task changed';
      // a weak tie: it may as well be something the lesson did by itself just then (see `strict`)
      if (!desc.strict && e.kind === 'text' && !e.withLive && e.t <= a.done + a.slack) return 'other text changed in the moment of the press';
    }
    // controls that came or went in the moment of the press (a panel that opened elsewhere): a weak tie, too
    if (!desc.strict && (look === 0 || this.t() <= a.done + a.slack)) {
      const now = new Set(S.controls.filter((x) => x.hit === 'ok' || x.hit === 'partly').map((x) => x.key));
      if (now.size !== base.keys.size || [...now].some((k) => !base.keys.has(k))) return 'controls came or went in the moment of the press';
    }
    // a bar that jumped (back, or forward by clearly more than it was filling by itself), or that began to move in a
    // task. A bar that was running before the press goes on running: what it would have filled anyway in this time
    // (with the time the machine held the page up, which is made up in one go) is not an effect. Not for a strict action.
    if (desc.strict) return null;
    const dt = Math.max(0.2, this.t() - a.t),
      held = Math.max(0, a.slack - 0.5);
    for (const [k, b] of this.bars) {
      const v0 = base.bars.get(k);
      if (v0 == null) continue;
      const own = (base.barRates.get(k) || 0) * (dt + held + 0.3) * 1.5;
      if (b.value < v0 - 0.02 || (b.value - v0 > Math.max(0.04, own) && (b.value - v0) / dt > 0.2)) return 'a progress bar jumped';
      if (inTask && !base.barMoving && Math.abs(b.value - v0) > 0.005) return 'a bar began to move';
    }
    return null;
  }
  // is the place I am about to press still on the control, and can I still see the control there?
  async aimAt(c, at) {
    let r;
    try {
      r = await this.page.evaluate(([k, x, y]) => window.__vp.aim(k, x, y), [c.key, at[0], at[1]]);
    } catch (e) {
      return { state: 'same', at };
    }
    if (!r || r.gone) return { state: 'lost', why: 'it was no longer there' };
    if (r.disabled) return { state: 'lost', why: 'it had been greyed out' };
    if (r.ok) return { state: 'same', at };
    if (r.point && (r.hit === 'ok' || r.hit === 'partly')) return { state: 'moved', at: r.point };
    return { state: 'lost', why: r.hit === 'covered' ? 'something had come to lie over it' : 'it had moved out of view' };
  }
  // do something, then watch whether it had an effect (if not: a dead click). `fn(a)` makes the real input at a.at.
  async act(desc, fn) {
    const n = this.log.actions.length + 1,
      c = desc.control,
      name = desc.label || '',
      reason = desc.shotReason || `just before I ${desc.verb} ${name ? q(name) : ''}`.trim();
    let at = desc.at ? desc.at.slice() : null;
    const picture = () => this.shot(reason, { kind: 'action', mark: at ? { x: at[0], y: at[1] } : null, path: desc.path, force: true });
    let shot = await picture();
    const a = { n, t: round(this.t(), 2), step: this.step.n, input: desc.input || this.persona.input, verb: desc.verb, label: name, name: c ? c.name : undefined, why: desc.why || '', at, shot: shot ? shot.n : null, expect: desc.expect !== false, opens: !!(c && c.opens) || undefined };
    if (desc.polite && this.persona.next.waitForSpeech && !this.fast) {
      // a line that began while the screenshot was being taken is heard out as well
      const S0 = await this.look({ noShot: true });
      if (S0.speaking) {
        await this.waitFor((s) => !s.speaking, 45);
        a.waitedForSpeech = true;
      }
    }
    // The screenshot took a moment (about a second on a slow machine) and the layout may have moved meanwhile: measure
    // the control again. If the place is no longer on it, aim again (with a new picture); if it cannot be pressed any
    // more, say so and press nothing.
    if (desc.aim && c && at) {
      for (let tries = 0; tries < 3; tries++) {
        const m = await this.aimAt(c, at);
        if (m.state === 'same') break;
        if (m.state === 'lost') {
          this.note('moved', { what: `I aimed at ${q(name)} but ${m.why} before I could press it; I pressed nothing`, label: name, shot: a.shot });
          return { n: 0, changed: false, gone: true, moved: true };
        }
        const far = Math.round(Math.hypot(m.at[0] - at[0], m.at[1] - at[1]));
        a.reaimed = (a.reaimed || 0) + 1;
        at = a.at = m.at;
        if (tries === 0) {
          this.note('re-aimed', { what: `${q(name)} had moved ${far} px while I was getting ready, so I aimed again`, label: name });
          shot = await picture();
          if (shot) a.shot = shot.n;
        } else a.ringOff = far; // pressed where it is now; the ring in the picture is this many px away
      }
    }
    a.t = round(this.t(), 2);
    this.log.actions.push(a);
    this.lastAction = a;
    this.note('action', { n, what: `I ${desc.verb} ${name ? q(name) : ''}`.trim(), why: desc.why, shot: a.shot });
    if (c) {
      const s = this.log.seenControls[c.kind + ':' + c.name];
      if (s) s.used++;
    }
    const base = this.effectBase(c);
    await fn(a);
    a.done = round(this.t(), 2);
    // how long to watch for an effect: 1.8 s (1.2 s in a quick run), or longer when this machine holds the page up for
    // longer than that
    const held = Math.max(this.gapMax, (this.log.frames[this.log.frames.length - 1] || {}).maxGapMs || 0) / 1000;
    const wait = desc.wait == null ? Math.max(this.fast ? 1.2 : 1.8, Math.min(5, held * 2.5)) : desc.wait;
    a.waited = round(wait, 1);
    // "in the moment of the press": half a second, plus the time this machine was holding the page up just then
    a.slack = round(0.5 + Math.min(1.5, held), 2);
    let tie = null,
      S = null,
      looks = 0;
    const until = this.t() + wait;
    a.pending = true;
    do {
      await sleep(120);
      S = await this.look({ noShot: true });
      tie = this.effectOf(a, desc, base, S, looks++);
    } while (!tie && this.t() < until);
    a.pending = false;
    a.effectAt = round(this.t(), 2);
    a.changed = !!tie;
    if (tie) a.effect = tie;
    if (tie && /in the moment of the press$/.test(tie)) a.weak = true;
    if (!tie && a.expect) {
      a.dead = true;
      this.note('dead', { n, what: `nothing that I could tie to it happened within ${a.waited} s after I ${desc.verb} ${name ? q(name) : ''}`.trim(), shot: a.shot });
    }
    return a;
  }
  async moveTo(x, y) {
    await this.page.mouse.move(x, y, { steps: 4 });
    this.pointer = { x, y };
  }
  // press, click or tap a control the participant can see
  async use(c, why, extra = {}) {
    const input = this.persona.input;
    if (input === 'keyboard') return this.useByKeyboard(c, why, extra); // Tab brings it into view
    if (c.hit === 'scrolled-out') {
      const name = c.name;
      c = await this.scrollTo(c);
      if (!c) {
        this.note('out-of-view', { what: `I scrolled and still could not bring ${q(name)} into view`, label: name });
        return { n: 0, changed: false, unreachable: true };
      }
    }
    // a participant who waits for speech does not press anything while a line is being spoken
    c = await this.afterSpeech(c);
    if (!c) return { n: 0, changed: false, gone: true };
    const at = c.point || [Math.round(c.rect.x + c.rect.width / 2), Math.round(c.rect.y + c.rect.height / 2)];
    return this.act(Object.assign({ verb: input === 'touch' ? 'tapped' : 'clicked', label: label(c), why, at, control: c, polite: true, aim: true }, extra), async (a) => {
      const [x, y] = a.at;
      if (input === 'touch') await this.page.touchscreen.tap(x, y);
      else {
        await this.moveTo(x, y);
        await this.page.mouse.down();
        await sleep(40);
        await this.page.mouse.up();
      }
    });
  }
  // wait until nothing is being spoken, then give back the control as it is now (null when it has gone meanwhile)
  async afterSpeech(c) {
    if (!this.persona.next.waitForSpeech || this.fast) return c;
    let S = await this.look({ noShot: true });
    if (S.speaking) {
      this.note('waited', { what: `a line began to be spoken just as I was about to press ${q(label(c))}, so I let it finish first` });
      S = (await this.waitFor((s) => !s.speaking, 45)) || this.S;
    }
    const now = this.S.controls.find((x) => x.key === c.key) || this.S.controls.find((x) => x.name === c.name && x.kind === c.kind);
    return now && !now.disabled && now.hit !== 'covered' && now.hit !== 'offscreen' ? now : null;
  }
  // keyboard only: Tab to the control (recording where focus goes and whether it can be seen), then Enter or Space
  async focusByTab(c, max = 70) {
    const path = [];
    let S = this.S;
    const same = (f) => f && (f.key === c.key || (c.name && f.name === c.name && f.kind === c.kind));
    if (same(S.focus)) return { ok: true, presses: 0, path };
    for (let i = 0; i < max; i++) {
      await this.page.keyboard.press('Tab');
      await sleep(60);
      S = await this.look({ noShot: true });
      this.recordFocus(S);
      path.push(S.focus ? S.focus.name || S.focus.tag : '(nothing)');
      if (same(S.focus)) return { ok: true, presses: i + 1, path };
      // back at the start of the ring without meeting it
      if (i > 3 && S.focus && path.indexOf(path[path.length - 1]) < path.length - 1 && path.slice(0, -1).includes(path[path.length - 1]) && path.length > S.usable.length + 3) break;
    }
    return { ok: false, presses: path.length, path };
  }
  recordFocus(S) {
    const f = S.focus;
    if (!f) return;
    const visible = this.focusShown(f);
    const id = f.kind + ':' + f.name;
    this.focusSeen = this.focusSeen || {};
    const e = this.focusSeen[id] || (this.focusSeen[id] = { name: f.name, kind: f.kind, tag: f.tag, times: 0, visibleMark: visible, first: S.t, step: this.step.n, mark: f.marks[0] });
    e.times++;
    if (visible === false) e.visibleMark = false;
    else if (visible === true && e.visibleMark == null) e.visibleMark = true;
  }
  // can keyboard focus be seen on this control? true: an outline or shadow on it or around it, or it is drawn differently
  // from when it did not have focus (a ring drawn by a child, another background); null: not known (never seen unfocused)
  focusShown(f) {
    if (f.marks.some((m) => m.outline || m.shadow)) return true;
    const base = this.unfocused && this.unfocused.get(f.key);
    if (!base) return null;
    return base !== f.sig;
  }
  async useByKeyboard(c, why, extra = {}) {
    const reach = await this.focusByTab(c);
    if (!reach.ok) {
      this.note('unreachable', { what: `I pressed Tab ${reach.presses} times and never reached ${q(label(c))}`, label: c.name, kind: c.kind, path: reach.path.slice(-12) });
      (this.log.keyboardUnreachable = this.log.keyboardUnreachable || []).push({ name: label(c), kind: c.kind, t: round(this.t(), 2), step: this.step.n, presses: reach.presses, needed: !!extra.needed });
      await this.shot(`I could not reach ${q(label(c))} with the Tab key`, { kind: 'stuck', force: true, box: c.rect });
      return { n: 0, changed: false, unreachable: true };
    }
    const S = this.S,
      f = S.focus,
      at = [Math.round(f.rect.x + f.rect.width / 2), Math.round(f.rect.y + f.rect.height / 2)],
      key = c.kind === 'checkbox' || c.kind === 'radio' ? 'Space' : 'Enter';
    return this.act(Object.assign({ verb: `pressed ${key} on`, label: label(c), why: why + (reach.presses ? ` (after ${reach.presses} Tab presses)` : ''), at, control: c, input: 'keyboard', polite: true }, extra), async (a) => {
      // the picture took a moment: is keyboard focus still on the control? If not, go to it once more
      let on = null;
      try {
        on = await this.page.evaluate((k) => window.__vp.aim(k, -1, -1), c.key);
      } catch (e) {}
      if (on && !on.gone && !on.focused) {
        a.refocused = true;
        await this.focusByTab(c, 40);
      }
      await this.page.keyboard.press(key);
    });
  }
  async pressKey(key, why, extra = {}) {
    return this.act(Object.assign({ verb: 'pressed the key', label: key, why, input: 'keyboard', any: true }, extra), async () => {
      await this.page.keyboard.press(key);
    });
  }
  // choose an option of a drop-down list with real input: focus it, then arrow keys (the list itself belongs to the browser)
  async choose(sel, optionRe, why) {
    const target = sel.options.findIndex((o) => optionRe.test(o));
    if (target < 0) {
      this.note('missing-option', { what: `the list ${q(sel.name)} offers no option like ${optionRe}`, options: sel.options });
      return null;
    }
    if (target === sel.index) return null;
    const label = `${sel.options[target]} in the list ${q(sel.name.replace(sel.options.join(' '), '').trim() || sel.name)}`;
    if (sel.hit === 'scrolled-out' && this.persona.input !== 'keyboard') sel = (await this.scrollTo(sel)) || sel;
    const at = sel.point || [Math.round(sel.rect.x + sel.rect.width / 2), Math.round(sel.rect.y + sel.rect.height / 2)];
    const steps = target - sel.index;
    if (this.persona.input === 'keyboard') {
      const reach = await this.focusByTab(sel);
      if (!reach.ok) {
        this.note('unreachable', { what: `I could not reach the list ${q(sel.name)} with the Tab key`, label: sel.name });
        return null;
      }
    }
    return this.act({ verb: 'chose', label, why, at, control: sel, input: this.persona.input === 'keyboard' ? 'keyboard' : this.persona.input + ' and the browser’s own list' }, async () => {
      if (this.persona.input === 'touch') await this.page.touchscreen.tap(at[0], at[1]);
      else if (this.persona.input === 'mouse') {
        await this.moveTo(at[0], at[1]);
        await this.page.mouse.down();
        await this.page.mouse.up();
      }
      await sleep(250);
      for (let i = 0; i < Math.abs(steps); i++) {
        await this.page.keyboard.press(steps > 0 ? 'ArrowDown' : 'ArrowUp');
        await sleep(60);
      }
      if (this.persona.input !== 'keyboard') await this.page.keyboard.press('Enter');
    });
  }
  // a finger or the pointer moved from side to side over a place in the 3D picture
  async scrub(cx, cy, amp, strokes, strokeMs, how) {
    const pts = [];
    if (how === 'touch') {
      await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: cx - amp, y: cy }] });
      for (let i = 0; i < strokes; i++) {
        const x = cx + (i % 2 ? -amp : amp),
          y = cy + (i % 3 === 0 ? 3 : -2);
        // two moves per stroke, like a sliding finger
        await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: (x + (cx + (i % 2 ? amp : -amp))) / 2, y }] });
        await sleep(strokeMs / 2);
        await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
        await sleep(strokeMs / 2);
        pts.push({ x, y });
      }
      await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else {
      await this.moveTo(cx - amp, cy);
      for (let i = 0; i < strokes; i++) {
        const x = cx + (i % 2 ? -amp : amp),
          y = cy + (i % 3 === 0 ? 3 : -2);
        await this.page.mouse.move(x, y, { steps: 3 });
        await sleep(strokeMs);
        pts.push({ x, y });
      }
      this.pointer = pts[pts.length - 1];
    }
    return pts;
  }

  // ------------------------------------------------------------------ waiting
  // look at the screen every quarter second until `test(S)` is true or `seconds` have passed
  async waitFor(test, seconds, opts = {}) {
    const until = this.t() + seconds;
    let S = await this.look();
    while (!test(S)) {
      if (this.t() >= until || this.timeUp()) return null;
      await sleep(opts.every || 220);
      S = await this.look();
    }
    return S;
  }
  async idle(seconds) {
    const until = this.t() + seconds;
    while (this.t() < until && !this.timeUp()) {
      await sleep(Math.min(250, Math.max(20, (until - this.t()) * 1000)));
      await this.look();
    }
    return this.S;
  }
  timeUp() {
    return this.t() > this.opts.maxMinutes * 60;
  }
  // is anything still going on that a learner would notice: speech, a moving progress bar, changing text?
  busy(S, quiet = 2) {
    const t = S.t;
    return S.speaking || t - this.lastChange < quiet || (this.lastBarMove != null && t - this.lastBarMove < quiet);
  }
  patience() {
    return this.fast ? Math.min(8, this.persona.patience.seconds) : this.persona.patience.seconds / this.speed;
  }
}

module.exports = { Participant, sleep, countWords, countJa, isJapanese, esc, round, q, short, label, STEP_RE, RESTART_RE };
