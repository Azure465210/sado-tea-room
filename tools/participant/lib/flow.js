// What the simulated participant does with what it sees: the lesson from the instructor choice to the end card.
// It finds its way by what the page SAYS (labels, captions, hints), never by element ids, so it works on any build.
// When the page gives no cue it waits for the persona's patience, writes down that it is stuck, and only then tries controls.
const { Participant, sleep, isJapanese, esc, round, q, RESTART_RE } = require('./participant.js');
const png = require('./png.js');

const NAV_RE = /^(next|back|previous|repeat|replay|skip|pause|play|close|settings|start again)$/i;
const FORWARD_RE = /^(next|continue|start|begin|enter\b.*|ok|okay|done|go|got it|back to the tea room|let'?s (go|start|begin))$/i;
const STOP = new Set('the a an and or of to in on at it its is are be as with your you i my me this that then now so for from by into onto one two three about up down not do'.split(' '));
const stem = (w) => w.toLowerCase().replace(/(ing|ed|es|s)$/, '');
const keywords = (s) => new Set((String(s).toLowerCase().match(/[a-zà-ÿ]{3,}/g) || []).filter((w) => !STOP.has(w)).map(stem));
const isQuestion = (c) => /\?$/.test(c.name) || !!(c.region && /^ask\b/i.test(c.region.name));
const inRegion = (c, re) => !!(c.region && re.test(c.region.name));

Object.assign(Participant.prototype, {
  // ------------------------------------------------------------------ the whole visit
  async run() {
    const p = this.persona;
    this.instructor = p.instructor;
    this.narration = p.narration;
    this.mode = 'main';
    this.windows = new Map();
    this.done = {}; // things done once per visit
    this.note('start', { what: `I opened the page as ${p.id}`, persona: p.id });
    await this.waitFor((S) => S.usable.length > 0, 40);
    await this.shot('the first thing I saw', { kind: 'first', force: true });
    while (!this.finished && !this.timeUp()) {
      const S = await this.look();
      this.trackStep(S);
      if (S.front) await this.handleWindow(S, S.front);
      else if (S.stepHeading) await this.handleLesson(S);
      else await this.handleNothing(S);
      await sleep(this.fast ? 100 : 200);
    }
    if (this.timeUp() && !this.finished) {
      this.note('time-up', { what: `I stopped after ${this.opts.maxMinutes} minutes without reaching the end` });
      this.log.meta.timeUp = true;
    }
    await this.look({ noShot: true });
    await this.shot('the last thing I saw', { kind: 'last', force: true });
  },
  trackStep(S) {
    // normally the heading's own change has already been seen (participant.js setStep); this is the fallback
    const h = S.stepHeading;
    if (h) this.setStep(h.n, h.title, S.t);
  },
  async handleNothing(S) {
    // no window in front and no step heading: wait for the page, then say so
    if (this.busy(S, 3)) return;
    return this.maybeStuck(S, 'I could not tell what this screen was for');
  },

  // ------------------------------------------------------------------ reading instructions
  // every sentence on screen (outside buttons) that could tell the participant what to do, newest first
  instructionTexts(S) {
    return S.texts.filter((tx) => !tx.control && !tx.heading && !(tx.region && tx.region.dialog)).sort((a, b) => (b.since || 0) - (a.since || 0));
  },
  cues(S) {
    const out = { next: null, named: [], missing: [], useButton: null, keys: null, scrub: null, glow: null };
    const names = S.reach.filter((c) => c.name.length >= 3 && !isQuestion(c));
    for (const tx of this.instructionTexts(S)) {
      const s = tx.text;
      if (s.length > 400) continue;
      if (/\b(press|tap|click|choose|select|hit)\s+(the\s+)?(“|"|')?next\b/i.test(s)) out.next = out.next || { text: s, caption: !!tx.live, since: tx.since };
      for (const c of names) if (new RegExp('\\b(press|tap|click|choose|select|open|hit)\\s+(the\\s+)?(“|"|\')?' + esc(c.name) + '(?![a-z])', 'i').test(s)) out.named.push({ control: c, text: s });
      // a control the text names but the screen does not offer (capitalised words after "press")
      const m = /\b[Pp]ress\s+((?:[A-Z][\w’']*)(?:\s+again)?)/.exec(s);
      if (m && !S.reach.some((c) => c.name.toLowerCase() === m[1].toLowerCase())) out.missing.push({ name: m[1], text: s, covered: S.covered.some((c) => c.name.toLowerCase() === m[1].toLowerCase()) });
      if (/\buse the button\b/i.test(s)) out.useButton = out.useButton || s;
      if (/\barrow keys?\b/i.test(s)) out.keys = out.keys || s;
      if (/\b(move|drag|swipe|slide|rub|stir)\b[^.]*\b(pointer|mouse|finger|cursor)\b/i.test(s) || /\b(pointer|mouse|finger|cursor)\b[^.]*\bover the bowl\b/i.test(s)) out.scrub = out.scrub || s;
      if (/\bglowing\b/i.test(s)) out.glow = out.glow || s;
    }
    return out;
  },
  // buttons that belong to the current task (not the lesson's standing navigation, the questions or the settings)
  stageButtons(S) {
    return S.reach.filter(
      (c) =>
        c.kind === 'button' &&
        c.name &&
        !NAV_RE.test(c.name) &&
        !isQuestion(c) &&
        !inRegion(c, /settings|close-?up|guide/i) &&
        !/^settings$/i.test(c.name) &&
        !/close-?up|minimi[sz]e|show the|expand|picture/i.test(c.name) && // viewing aids, not tasks
        !(this.navSeen.get(c.name) && this.navSeen.get(c.name).size >= 2)
    );
  },
  learnNav(S) {
    for (const c of S.usable) {
      if (c.kind !== 'button' || !c.name || isQuestion(c)) continue;
      const s = this.navSeen.get(c.name) || new Set();
      s.add(this.step.n);
      this.navSeen.set(c.name, s);
    }
  },

  // ------------------------------------------------------------------ a window in front of the lesson
  async handleWindow(S, win) {
    const heading = (win.texts.find((tx) => tx.heading) || win.texts[0] || { text: '' }).text,
      id = (win.region ? win.region.name : '') + '|' + heading;
    let w = this.windows.get(id);
    if (!w || this.windowNow !== id) {
      w = w || { visits: 0 };
      w.visits++;
      this.windows.set(id, w);
      this.windowNow = id;
      this.idleSince = null;
      const body = win.texts.map((tx) => tx.text).join(' / ');
      this.note('window', { what: `a window was in front of the lesson, headed ${q(heading)}`, heading, text: body.slice(0, 900), controls: win.controls.map((c) => c.name).filter(Boolean) });
      // a learner reads the heading and skims the rest: at most a quarter of a minute
      this.readUntil = S.t + Math.min(this.readSeconds(body), this.persona.next.policy === 'early' ? 4 : 15);
      await this.shot(`a window headed ${q(heading)}`, { kind: 'window', force: true });
      // the same label twice on screen: once on the window, once dimmed behind it, where it does nothing
      const twice = [...new Set(S.covered.filter((c) => c.name && win.controls.some((x) => x.name === c.name && x.kind === c.kind)).map((c) => c.name))];
      if (twice.length && !this.done['twice:' + twice.join()]) {
        this.done['twice:' + twice.join()] = true;
        this.note('same-label-behind', { what: `a second ${twice.map(q).join(', ')} was visible behind the window; only the one on the window works`, names: twice });
      }
      if (this.persona.aids.tabAudit && w.visits === 1) await this.tabAudit(`the window “${heading}”`, win.controls);
      return;
    }
    if (!this.doneReading()) return;
    const C = win.controls;
    // the end of the lesson: a card that offers to watch again
    const again = C.find((c) => /\b(watch|start|play)\b.*\bagain\b/i.test(c.name));
    const radios = C.filter((c) => c.kind === 'radio');
    if (again && !radios.length) return this.handleEnd(S, win, again);
    // a settings window left open: close it
    if (win.region && /settings/i.test(win.region.name)) {
      const close = C.find((c) => /^close/i.test(c.name));
      if (close) return this.use(close, 'the settings window was still open');
    }
    // 1. the instructor
    if (radios.length) {
      const re = new RegExp(this.instructor.match, 'i'),
        want = radios.find((c) => re.test(c.name));
      if (!want) {
        if (!w.noInstructor) {
          w.noInstructor = true;
          this.note('missing', { what: `I looked for ${this.instructor.name} among the choices and did not find that name`, choices: radios.map((c) => c.name) });
        }
      } else if (!want.checked) {
        w.noted = true;
        if (this.persona.input === 'keyboard') return this.pickRadioByKeyboard(radios, want);
        return this.use(want, `I wanted ${this.instructor.name} as my instructor`);
      } else if (!w.noted) {
        w.noted = true;
        this.note('seen', { what: `${this.instructor.name} was already selected`, choices: radios.map((c) => c.name + (c.checked ? ' (selected)' : '')) });
      }
    }
    // 2. narration language, where the page offers it
    if (this.narration !== 'default') {
      const sel = C.find((c) => c.kind === 'select' && /language/i.test(c.name));
      const re = this.narration === 'ja' ? /japanese|日本語/i : /english/i;
      if (sel && !re.test(sel.value) && !w.langTried) {
        w.langTried = true;
        return this.choose(sel, re, `I wanted to hear the lesson in ${this.narration === 'ja' ? 'Japanese' : 'English'}`);
      }
    }
    // 3. reading aloud on or off
    const voice = C.find((c) => c.kind === 'checkbox' && /aloud|narrat|speak|voice/i.test(c.name) && !/engine|voicevox|coeiroink|running on/i.test(c.name));
    if (voice && voice.checked !== this.persona.voice && !w.voiceTried) {
      w.voiceTried = true;
      return this.use(voice, this.persona.voice ? 'I wanted the explanations read aloud' : 'I could not listen where I was, so I switched the voice off');
    }
    // 4. a sample of the voice
    const hear = C.find((c) => c.kind === 'button' && /\b(hear|listen|preview|sample)\b/i.test(c.name));
    if (hear && this.persona.voice && this.persona.aids.hearGreeting && !this.done.heard && this.mode === 'main') {
      this.done.heard = true;
      const a = await this.use(hear, 'I wanted to know what the voice sounds like before starting');
      if (a.unreachable) return;
      const began = await this.waitFor((s) => s.speaking, this.fast ? 1.5 : 5);
      if (!began) this.note('silent', { what: `I pressed ${q(hear.name)} and no speech started within 5 seconds` });
      else await this.waitFor((s) => !s.speaking, this.fast ? 1.5 : 30);
      return;
    }
    // 5. go on
    const forward = this.forwardButton(C);
    if (forward) {
      if (S.t - (w.forwardAt || -9) < 2.5) return;
      w.forwardAt = S.t;
      return this.use(forward, `it was the button that goes on (${q(forward.name)})`, { needed: true });
    }
    if (this.busy(S, 3)) return;
    return this.maybeStuck(S, `the window ${q(heading)} showed no button that goes on`);
  },
  forwardButton(C) {
    const buttons = C.filter((c) => c.kind === 'button' || c.kind === 'link');
    const named = buttons.filter((c) => FORWARD_RE.test(c.name));
    const pool = named.length ? named : buttons.filter((c) => c.filled && !/change|cancel|check|hear|stop|retry|back\b(?! to)/i.test(c.name));
    return pool.sort((a, b) => (b.filled ? 1 : 0) - (a.filled ? 1 : 0) || b.prominence - a.prominence)[0] || null;
  },
  async pickRadioByKeyboard(radios, want) {
    const cur = radios.find((c) => c.checked) || radios[0];
    const reach = await this.focusByTab(cur);
    if (!reach.ok) {
      this.note('unreachable', { what: `I could not reach the instructor choices with the Tab key`, label: cur.name });
      return;
    }
    const steps = radios.indexOf(want) - radios.indexOf(cur);
    return this.act({ verb: 'chose with the arrow keys', label: want.name, why: `I wanted ${this.instructor.name} as my instructor`, input: 'keyboard', control: want }, async () => {
      for (let i = 0; i < Math.abs(steps); i++) {
        await this.page.keyboard.press(steps > 0 ? 'ArrowRight' : 'ArrowLeft');
        await sleep(120);
      }
    });
  },

  // ------------------------------------------------------------------ the end card and what comes after
  async handleEnd(S, win, again) {
    if (!this.endReached) {
      this.endReached = S.t;
      this.log.meta.endCardAt = S.t;
      if (this.stage && this.stage.doneAt == null) {
        this.stage.doneAt = S.t;
        this.stage.seconds = round(S.t - this.stage.from, 1);
      }
      this.note('end', { what: 'the end card appeared', text: win.texts.map((tx) => tx.text).join(' / ').slice(0, 900), controls: win.controls.map((c) => c.name) });
      if (this.persona.aids.tabAudit) await this.tabAudit('the end card', win.controls);
    }
    const plan = this.persona.afterEnd;
    if (plan.do === 'stop' || this.mode !== 'main') {
      this.finished = true;
      return;
    }
    this.mode = plan.do === 'watchAgain' ? 'watch-again' : 'switch';
    const a = await this.use(again, plan.do === 'watchAgain' ? 'I wanted to see whether the lesson really starts again' : 'I wanted to go back into the lesson to change the instructor');
    if (a.dead || a.unreachable) this.finished = true;
  },

  // ------------------------------------------------------------------ the lesson
  async handleLesson(S) {
    this.windowNow = null;
    if (this.mode === 'watch-again') {
      // the lesson is running again: wait for its first caption, then stop
      const st = this.stepState;
      if (this.captions.length > st.captions0 || S.t - this.step.since > 12) {
        this.note('again', { what: this.captions.length > st.captions0 ? `the lesson started again at “Step ${this.step.n} · ${this.step.title}” and a caption appeared` : 'the lesson started again but no caption appeared within 12 seconds' });
        this.finished = true;
      }
      return;
    }
    if (this.mode === 'switch') return this.switchInstructor(S);
    if (this.mode === 'switching') {
      // back in the lesson with the other instructor: go to the step to watch again
      const ok = await this.jumpToStep(this.persona.afterEnd.watchStep);
      this.mode = 'rewatch';
      if (!ok) this.finished = true;
      return;
    }
    const cues = this.cues(S),
      stage = this.stageButtons(S),
      mine = this.stage && S.controls.some((c) => c.key === this.stage.lastKey);
    // a step the learner only watches has a Next button; a step in which the learner has a task does not
    const hasNext = S.reach.some((c) => /^next$/i.test(c.name));
    const interactive = !cues.next && !hasNext && (stage.length > 0 || cues.keys || cues.scrub || cues.useButton || mine || /your turn/i.test(this.step.title));
    if (interactive) return this.interactiveTick(S, cues, stage);
    return this.watchTick(S, cues);
  },

  // ---- watching a step
  async watchTick(S, cues) {
    const st = this.stepState,
      p = this.persona;
    this.learnNav(S);
    if (!this.busy(S, 2.5)) this.idleSince = this.idleSince == null ? S.t : this.idleSince;
    else this.idleSince = null;
    const caps = this.captions.slice(st.captions0),
      capsRead = caps.filter((c) => c.to != null || this.t() >= c.from + this.readSeconds(this.readable(c))).length,
      speakingOk = !(p.next.waitForSpeech && S.speaking) || this.fast,
      calm = this.doneReading() && speakingOk;
    // the step is over when the page says so in a place that is not the spoken caption, or its progress bar is full
    const barFull = [...this.bars.values()].some((b) => b.value >= 0.995 && b.at >= this.step.since),
      stepOver = !!(cues.next && !cues.next.caption) || (barFull && !this.busy(S, 1.5));
    if (await this.nextAid(S, st, { capsRead, calm, stepOver })) return;
    if (S.t - st.nextAt < 2.5) return;
    let go = false,
      why = '';
    if (this.mode === 'rewatch' && this.step.n === this.persona.afterEnd.watchStep) {
      if ((stepOver && calm) || (this.fast && caps.length >= 1)) {
        this.note('rewatched', { what: `I watched step ${this.step.n} to the end with ${this.instructor.name}` });
        this.finished = true;
      }
    } else if (this.fast) {
      go = (caps.length >= 1 || S.t - this.step.since > 4) && !st.aids.length;
      why = 'quick run: I pressed Next as soon as the step had shown a caption';
    } else if (p.next.policy === 'early') {
      if (cues.next && calm) (go = true), (why = `the screen said ${q(cues.next.text)}`);
      else if (capsRead >= p.next.afterLines && calm) (go = true), (why = `I had read ${capsRead} caption lines and thought I had understood the step`);
      else if (S.t - this.step.since >= p.next.maxSeconds) (go = true), (why = `I had been in this step for ${Math.round(S.t - this.step.since)} seconds and wanted to move on`);
    } else if (p.next.cue === 'literal') {
      if (cues.next && calm && !st.aids.length) (go = true), (why = `the screen said ${q(cues.next.text)}`);
    } else if (stepOver && calm && !st.aids.length) {
      go = true;
      why = cues.next ? `the step had finished and the screen said ${q(cues.next.text)}` : 'the step had finished (its progress bar was full)';
    }
    if (go && st.views.length && !st.viewBack) {
      // back to the seat the lesson started from, before going on
      st.viewBack = true;
      return this.changeView('Guest seat', st);
    }
    if (go) {
      const next = (cues.named.find((n) => /^next$/i.test(n.control.name)) || {}).control || this.find(/^next$/i);
      if (next) {
        st.nextAt = S.t;
        this.idleSince = null;
        return this.use(next, why, { needed: true });
      }
      // the page says "Press Next" (or the step is over) and there is no Next to press
      if (!st.noNext) {
        st.noNext = true;
        this.note('missing', { what: `I wanted to press Next (${why}) but I could see no usable button called Next`, covered: S.covered.filter((c) => /^next$/i.test(c.name)).map((c) => c.coveredBy) });
      }
    }
    if (this.idleSince != null) return this.maybeStuck(S, go ? 'the page told me to press Next, but there was no Next button I could use' : 'the step seemed to have stopped and nothing told me what to do next');
  },

  // ---- optional aids: questions, camera views, pose pictures, the close-up window, the guest guide
  planAids(n) {
    const a = this.persona.aids,
      list = [];
    if (this.mode !== 'main') return list;
    const once = (name) => {
      if (this.fast && this.done['aid:' + name]) return false;
      return true;
    };
    if (n === 1 && a.settingsTour && once('tour')) list.push({ type: 'tour', when: 1 });
    if (n === 1 && a.tapUtensils && once('tap')) list.push({ type: 'tap', count: this.fast ? 2 : a.tapUtensils, when: 1 });
    const views = (a.views && a.views[n]) || [];
    views.forEach((name, i) => once('view') && list.push({ type: 'view', name, when: 1 + i * 2 }));
    const qn = a.questions.steps.includes(n) ? a.questions.perStep : 0;
    for (let i = 0; i < qn; i++) if (once('question')) list.push({ type: 'question', index: i, when: 1 + i });
    if (a.poses.includes(n) && once('poses')) list.push({ type: 'poses', when: 'end' });
    if (a.repeat.includes(n) && once('repeat')) list.push({ type: 'repeat', when: 'end' });
    if (n === 8 && a.guestGuide && once('guide')) list.push({ type: 'guide', when: 'end' });
    return list;
  },
  async nextAid(S, st, s) {
    const a = this.persona.aids;
    // the close-up window, when the page shows one: look at it and click its picture once in a step
    if (a.closeupWindow && !st.cuDone && s.calm) {
      const pic = S.reach.filter((c) => inRegion(c, /close-?up/i) && !/minimi[sz]e|hide|close/i.test(c.name)).sort((x, y) => y.rect.width * y.rect.height - x.rect.width * x.rect.height)[0];
      if (pic && !(this.fast && this.done['aid:cu'])) {
        st.cuDone = true;
        this.done['aid:cu'] = true;
        await this.use(pic, 'a small close-up picture had appeared and I wanted to see what clicking it does');
        await this.idle(this.fast ? 0.5 : 3);
        if (!this.done.cuMin) {
          const min = this.find((c) => inRegion(c, /close-?up/i) && /minimi[sz]e|hide|close/i.test(c.name));
          if (min) {
            this.done.cuMin = true;
            await this.use(min, 'I tried the small button on the close-up picture');
            await this.idle(this.fast ? 0.5 : 2);
            const back = this.find((c) => /show|expand|close-?up:/i.test(c.name) && !inRegion(c, /settings/i) && c.kind === 'button' && !/^close-?ups?:/i.test(c.name));
            if (back) await this.use(back, 'I wanted the close-up picture back');
          }
        }
        return true;
      }
    }
    // an aid is due after so many caption lines, or at the end of the step (in a quick run: after the first line)
    const due = st.aids.find((x) => s.calm && (x.when === 'end' ? s.stepOver || (this.fast && s.capsRead >= 1) : s.capsRead >= x.when || s.stepOver));
    if (!due) return false;
    st.aids.splice(st.aids.indexOf(due), 1);
    this.done['aid:' + ({ question: 'question', view: 'view', poses: 'poses', repeat: 'repeat', guide: 'guide', tour: 'tour', tap: 'tap' }[due.type] || due.type)] = true;
    if (due.type === 'question') await this.askQuestion(S, st);
    else if (due.type === 'view') await this.changeView(due.name, st);
    else if (due.type === 'poses') await this.usePoses();
    else if (due.type === 'repeat') await this.repeatStep(S, st);
    else if (due.type === 'guide') await this.readGuestGuide();
    else if (due.type === 'tour') await this.settingsTour();
    else if (due.type === 'tap') await this.tapAround(due.count);
    return true;
  },
  async askQuestion(S, st) {
    const qs = S.reach.filter((c) => c.kind === 'button' && isQuestion(c) && !st.asked.includes(c.name));
    if (!qs.length) {
      this.note('aid-missing', { what: 'I wanted to ask a question, but I could see no question to tap' });
      return;
    }
    const c = qs[0];
    st.asked.push(c.name);
    const before = this.t();
    const a = await this.use(c, 'I wanted to know more about this step');
    if (a.unreachable) return;
    // the answer: the new text that appeared when I asked
    // (new text in the question's own panel, or else the new text nearest to the question)
    const S2 = this.S,
      fresh = S2.texts.filter((tx) => !tx.control && !tx.live && tx.since != null && tx.since >= before - 0.1 && tx.text.length > 12),
      near = (tx) => Math.abs(tx.rect.y - (c.rect.y + c.rect.height)) + Math.abs(tx.rect.x - c.rect.x),
      own = fresh.filter((tx) => tx.region && c.region && tx.region.key === c.region.key),
      found = (own.length ? own : fresh.filter((tx) => near(tx) < 260)).sort((x, y) => near(x) - near(y)),
      // an answer may come in two lines (the instructor's language, then the translation)
      ans = found.length ? Object.assign({}, found[0], { text: found.map((tx) => tx.text).join(' / '), fontPx: Math.min(...found.map((tx) => tx.fontPx)) }) : null;
    if (!ans) {
      this.note('no-answer', { what: `I asked ${q(c.name)} and no answer appeared`, question: c.name });
      return;
    }
    this.note('answer', { question: c.name, text: ans.text, fontPx: ans.fontPx, what: `the answer to ${q(c.name)}: ${q(ans.text)}` });
    (this.log.answers = this.log.answers || []).push({ t: round(this.t(), 1), step: this.step.n, question: c.name, answer: ans.text });
    this.willRead(isJapanese(ans.text) && this.persona.reading.caption !== 'ja' ? ans.text.replace(/[\u3040-\u30ff\u4e00-\u9fff]+/g, ' ') : ans.text);
    await this.shot(`the answer to ${q(c.name)}`, { kind: 'answer', force: true });
    if (this.persona.voice && !this.fast) {
      await this.waitFor((s) => s.speaking, 2.5);
      await this.waitFor((s) => !s.speaking && this.doneReading(), 60);
    } else await this.waitFor(() => this.doneReading(), 60);
  },
  async openSettings(why) {
    const gear = this.find((c) => /settings/i.test(c.name) && c.kind === 'button' && !inRegion(c, /settings/i));
    if (!gear) {
      this.note('aid-missing', { what: 'I looked for a settings button and found none' });
      return null;
    }
    if (!this.S.reach.some((c) => inRegion(c, /settings/i))) {
      const a = await this.use(gear, why);
      if (a.unreachable) return null;
      await this.waitFor((s) => s.reach.some((c) => inRegion(c, /settings/i)), 3);
    }
    const list = this.S.reach.filter((c) => inRegion(c, /settings/i));
    if (!this.done.settingsSeen && list.length) {
      this.done.settingsSeen = true;
      this.note('settings', { what: 'the settings window offers: ' + list.map((c) => c.name).filter(Boolean).join(', '), controls: list.map((c) => ({ name: c.name, kind: c.kind, group: c.group, pressed: c.pressed, value: c.value })) });
    }
    return list.length ? list : null;
  },
  async closeSettings() {
    const close = this.find((c) => /^close/i.test(c.name) && inRegion(c, /settings/i));
    if (close) await this.use(close, 'I was done with the settings');
  },
  async changeView(name, st) {
    const list = await this.openSettings(/guest seat/i.test(name) ? 'I wanted my first seat back before going on' : `I wanted the view called ${q(name)}`);
    if (!list) return;
    const c = list.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!c) {
      this.note('aid-missing', { what: `the settings window has no view called ${q(name)}`, offered: list.map((x) => x.name) });
      return this.closeSettings();
    }
    await this.use(c, /guest seat/i.test(name) ? 'I went back to the seat the lesson started from' : `I wanted to see the hands better (${q(name)})`);
    st.views.push(name);
    await this.closeSettings();
    await this.idle(this.fast ? 0.6 : 2);
    await this.shot(`the view ${q(name)}`, { kind: 'view', force: true });
  },
  async usePoses() {
    const list = await this.openSettings('I wanted to look at the pose pictures of this step');
    if (!list) return;
    const poses = this.S.reach.filter((c) => /^pose \d+/i.test(c.name));
    if (!poses.length) {
      this.note('aid-missing', { what: 'I found no pose pictures in the settings window' });
      return this.closeSettings();
    }
    this.note('poses', { what: `${poses.length} pose pictures were within reach: ${poses.map((c) => c.name.replace(/\. Jump to this moment\.?$/i, '')).join(' | ')}`.slice(0, 600) });
    const pick = [...new Set([0, Math.floor(poses.length / 2), poses.length - 1])].slice(0, this.fast ? 1 : 3);
    for (const i of pick) {
      const c = this.S.reach.find((x) => x.name === poses[i].name) || poses[i];
      await this.use(c, 'I wanted to see this moment again');
      await this.idle(this.fast ? 0.6 : 4);
    }
    await this.closeSettings();
  },
  async repeatStep(S, st) {
    const c = this.find(/^repeat$/i);
    if (!c) return this.note('aid-missing', { what: 'I wanted to watch the step again, but I saw no Repeat button' });
    st.captions0 = this.captions.length;
    await this.use(c, 'this step was hard to follow, so I wanted to watch it once more');
  },
  async readGuestGuide() {
    const list = await this.openSettings('I looked for more about the guest’s part');
    if (!list) return;
    const c = list.find((x) => /^guest( guide)?$/i.test(x.name));
    if (!c) {
      this.note('aid-missing', { what: 'the settings window has no guest guide' });
      return this.closeSettings();
    }
    const before = this.t();
    await this.use(c, 'I wanted to read about the guest’s part before my turn');
    const texts = this.S.texts.filter((tx) => tx.since >= before - 0.1 && !tx.control);
    const body = texts.map((tx) => tx.text).join(' / ');
    this.note('guide', { what: 'a guide for guests opened', text: body.slice(0, 2500) });
    this.willRead(body.slice(0, 1200));
    await this.shot('the guest guide', { kind: 'panel', force: true });
    await this.waitFor(() => this.doneReading(), 40);
    const close = this.find((x) => /^close$/i.test(x.name) && !inRegion(x, /settings/i));
    if (close) await this.use(close, 'I had read the guide');
    if (this.S.reach.some((x) => inRegion(x, /settings/i))) await this.closeSettings();
  },
  async settingsTour() {
    const list = await this.openSettings('I wanted to see what can be adjusted');
    if (!list) return;
    await this.shot('the settings window', { kind: 'panel', force: true });
    if (this.persona.aids.tabAudit) await this.tabAudit('the settings window', this.S.reach.filter((c) => inRegion(c, /settings/i)));
    await this.idle(this.fast ? 0.3 : 3);
    await this.closeSettings();
  },
  // tap or click a few free places of the 3D picture, as the page's tip suggests, and note any name that appears
  async tapAround(count) {
    const S = this.S,
      pic = S.picture;
    if (!pic || !pic.free.length) return;
    // the lower middle of the free picture: where the utensils stand
    const pts = pic.free.filter(([x, y]) => x > S.vw * 0.25 && x < S.vw * 0.75 && y > S.vh * 0.35);
    for (let i = 0; i < count && pts.length; i++) {
      const [x, y] = pts[Math.floor(((i + 0.5) / count) * pts.length)];
      const before = this.t();
      await this.act({ verb: this.persona.input === 'touch' ? 'tapped' : 'clicked', label: 'a place in the 3D picture', why: 'the page said that tapping a utensil shows its name', at: [x, y], expect: false, wait: 1.2 }, async () => {
        if (this.persona.input === 'touch') await this.page.touchscreen.tap(x, y);
        else {
          await this.moveTo(x, y);
          await this.page.mouse.down();
          await this.page.mouse.up();
        }
      });
      const tip = this.S.texts.find((tx) => tx.since >= before && !tx.control && !tx.live);
      this.note('tip', { what: tip ? `a label appeared: ${q(tip.text)}` : 'no label appeared there', at: [x, y] });
      if (tip) this.willRead(tip.text);
      await this.idle(this.fast ? 0.2 : 1.5);
    }
  },

  // ---- keyboard: walk the Tab ring once and note what can be reached and whether focus can be seen
  async tabAudit(where, controls) {
    const want = (controls || this.S.reach).filter((c) => c.name && c.kind !== 'option'),
      order = [],
      seen = new Set(),
      noMark = [];
    // where focus already is counts as reached (a window that opens puts focus on one of its controls)
    if (this.S.focus) seen.add(this.S.focus.kind + ':' + this.S.focus.name);
    const max = Math.min(60, want.length + 8);
    for (let i = 0; i < max; i++) {
      await this.page.keyboard.press('Tab');
      await sleep(70);
      const S = await this.look({ noShot: true });
      this.recordFocus(S);
      const f = S.focus;
      if (!f) {
        order.push('(nothing has focus)');
        continue;
      }
      const id = f.kind + ':' + f.name;
      if (seen.has(id) && order.length >= want.length) break;
      seen.add(id);
      order.push(f.name || `(unnamed ${f.kind})`);
      if (this.focusShown(f) === false) noMark.push(f.name || `(unnamed ${f.kind})`);
      if (i === 1) await this.shot(`keyboard focus in ${where}`, { kind: 'focus', force: true, box: f.rect });
    }
    const unreachable = want.filter((c) => !seen.has(c.kind + ':' + c.name) && !(c.kind === 'radio' && want.some((o) => o.kind === 'radio' && seen.has(o.kind + ':' + o.name)))).map((c) => c.name);
    const rec = { where, t: round(this.t(), 1), step: this.step.n, order, unreachable, noMark, controls: want.length };
    this.log.tabAudits.push(rec);
    this.note('tab-audit', { what: `with the Tab key in ${where} I reached ${seen.size} controls` + (unreachable.length ? `; never reached: ${unreachable.join(', ')}` : '') + (noMark.length ? `; no visible focus mark on: ${noMark.join(', ')}` : '') });
    return rec;
  },

  // ---- "Your turn": the guest's stages
  openStage(cap, S) {
    if (this.stage && this.stage.doneAt == null) {
      this.stage.doneAt = cap.from;
      this.stage.seconds = round(cap.from - this.stage.from, 1);
    }
    const n = this.log.stages.length + 1;
    this.stage = { n, step: this.step.n, instruction: cap.text, readable: this.readable(cap), captionN: cap.n, from: cap.from, firstActionAt: null, doneAt: null, actions: 0, wrong: 0, how: [], buttons: [] };
    this.log.stages.push(this.stage);
    this.stuck = null;
    this.idleSince = null;
    this.note('stage', { n, what: `a new task for me: ${q(cap.text)}` });
  },
  async interactiveTick(S, cues, btns) {
    // the instruction of the task: the caption on screen, or the last one this step showed (it may already be gone)
    const p = this.persona,
      cap = this.captionNow || this.captions.filter((c) => c.from >= this.step.since - 0.5).pop();
    if (cap && (!this.stage || this.stage.captionN !== cap.n)) this.openStage(cap, S);
    if (!this.stage) {
      if (!this.busy(S, 3)) return this.maybeStuck(S, 'it was my turn, but no instruction appeared');
      return;
    }
    const st = this.stage;
    if (!this.doneReading()) return;
    if (p.next.waitForSpeech && S.speaking && !this.fast) return;
    // wording that does not fit this participant's device
    if (p.input === 'touch' && !this.done.wording) {
      const bad = this.instructionTexts(S).find((tx) => /\b(pointer|mouse|arrow keys?|scroll|click)\b/i.test(tx.text) && tx.since >= this.step.since - 1);
      if (bad && (cues.scrub || cues.keys)) {
        this.done.wording = true;
        this.note('wording', { what: `the instruction speaks of a pointer or of keys, and I have only a touch screen: ${q(bad.text)}`, text: bad.text });
      }
    }
    if (btns.length) {
      const b = this.pickStageButton(btns, st, S, cues);
      if (b.key === st.lastKey && b.name === st.lastName && S.t - st.lastAt < 1.5) return;
      const hint = cues.useButton ? ` and the hint said ${q(cues.useButton)}` : '';
      const named = cues.named.find((x) => x.control.key === b.key);
      const why = named ? `the caption said ${q(named.text)}` : `the caption said ${q(st.readable)}${hint}; this button fitted`;
      if (st.firstActionAt == null) st.firstActionAt = S.t;
      const a = await this.use(b, why, { needed: true });
      st.actions++;
      st.buttons.push(b.name);
      if (!st.how.includes('button')) st.how.push('button');
      st.lastKey = b.key;
      st.lastName = b.name;
      st.lastAt = this.t();
      if (a.dead || a.unreachable) st.wrong++;
      this.idleSince = null;
      return;
    }
    if (cues.keys || cues.scrub) return this.whisk(S, cues, st);
    // a button I pressed is greyed out: the page is busy with it
    const pressed = S.controls.find((c) => c.key === st.lastKey);
    if (pressed && pressed.disabled && S.t - st.lastAt < Math.max(20, this.patience())) return;
    if (this.busy(S, 3)) {
      this.idleSince = null;
      return;
    }
    this.idleSince = this.idleSince == null ? S.t : this.idleSince;
    const miss = cues.missing[0];
    return this.maybeStuck(S, miss ? `the page said ${q(miss.text)}, but the button ${q(miss.name)} was ${miss.covered ? 'behind something else' : 'nowhere to be seen'}` : 'it was my turn and nothing told me what to do');
  },
  pickStageButton(btns, st, S, cues) {
    const words = keywords(st.instruction + ' ' + (st.readable || ''));
    const score = (c) => {
      let s = 0;
      if (cues.named.some((n) => n.control.key === c.key)) s += 6;
      if (c.key === st.lastKey || (this.lastStageKey && c.key === this.lastStageKey)) s += 3;
      for (const w of keywords(c.name)) if (words.has(w)) s += 2;
      if (c.filled) s += 1;
      if (RESTART_RE.test(c.name)) s -= 4;
      return s;
    };
    const ranked = btns.map((c) => ({ c, s: score(c) })).sort((a, b) => b.s - a.s || b.c.prominence - a.c.prominence);
    // more than one button dressed as the main one: write it down once
    const filled = S.usable.filter((c) => c.kind === 'button' && c.filled && !isQuestion(c));
    if (filled.length >= 2 && !this.done.twoMain) {
      this.done.twoMain = true;
      this.note('two-main-buttons', { what: `two buttons looked like the main one at the same time: ${filled.map((c) => q(c.name)).join(' and ')}`, names: filled.map((c) => c.name) });
    }
    this.lastStageKey = ranked[0].c.key;
    return ranked[0].c;
  },
  // whisking: by finger, pointer or arrow keys, whichever this participant has and the page names
  async whisk(S, cues, st) {
    const p = this.persona;
    if (!st.method) {
      const can = { keys: !!cues.keys && p.input !== 'touch', pointer: !!cues.scrub && p.input === 'mouse', touch: !!cues.scrub && p.input === 'touch' };
      st.method = can[p.whisk] ? p.whisk : Object.keys(can).find((k) => can[k]) || null;
      st.tried = [];
      if (!st.method) return this.maybeStuck(S, `the page names a way to do this that I do not have (${q(cues.scrub || cues.keys)})`);
      st.grown = 0;
    }
    if (st.firstActionAt == null) st.firstActionAt = S.t;
    const bars0 = new Map([...this.bars].map(([k, b]) => [k, b.value]));
    const strokeMs = Math.max(140, Math.min(400, Math.round(((this.log.frames.slice(-1)[0] || {}).drawBlockMs || 0) * 0.4)));
    if (st.method === 'keys') {
      const press = async () => {
        for (let i = 0; i < 8; i++) {
          await this.page.keyboard.press(i % 2 ? 'ArrowLeft' : 'ArrowRight');
          await sleep(130);
        }
      };
      if (!st.bursts) await this.act({ verb: 'pressed the left and right arrow keys in turn', label: '', why: `the hint said ${q(cues.keys)}`, input: 'keyboard', shotReason: 'just before I started whisking with the arrow keys', wait: 0.4 }, press);
      else await press();
      st.strokes = (st.strokes || 0) + 8;
    } else {
      if (!st.target) {
        st.target = await this.findBowl(S, st);
        st.amp = Math.max(18, Math.min(60, Math.round((st.target.width || 80) * 0.45)));
      }
      const { x, y } = st.target,
        how = st.method,
        go = () => this.scrub(x, y, st.amp, 8, strokeMs, how);
      if (!st.bursts || st.retarget) {
        st.retarget = false;
        await this.act({ verb: how === 'touch' ? 'rubbed my finger from side to side over' : 'moved the pointer quickly from side to side over', label: 'the bowl', why: `the caption said ${q(st.readable)}`, at: [Math.round(x), Math.round(y)], path: [{ x: x - st.amp, y }, { x: x + st.amp, y }], input: how, shotReason: `where I ${how === 'touch' ? 'rubbed' : 'moved the pointer'}: ${st.target.how}`, wait: 0.4 }, go);
      } else await go();
      st.strokes = (st.strokes || 0) + 8;
    }
    if (!st.bursts) st.attemptAt = st.attemptAt || S.t; // this way of doing it was first tried now
    st.bursts = (st.bursts || 0) + 1;
    st.actions++;
    if (!st.how.includes(st.method)) st.how.push(st.method);
    const S2 = await this.look();
    let grew = 0;
    for (const [k, b] of this.bars) if (bars0.has(k)) grew = Math.max(grew, b.value - bars0.get(k));
    st.grown += Math.max(0, grew);
    if (grew > 0.01) st.lastGrowAt = S2.t;
    const meter = Math.max(0, ...[...this.bars.values()].filter((b) => S2.t - b.at < 6).map((b) => b.value));
    st.meter = round(meter, 2);
    // no progress with this way of doing it: try the bowl a little differently, then the other way the page names
    const since = S2.t - Math.max(st.attemptAt, st.lastGrowAt || 0);
    if (st.bursts >= 2 && since > Math.min(6, this.patience() / 2) && st.method !== 'keys' && !st.moved) {
      st.moved = true;
      st.wrong++;
      st.retarget = true;
      st.target = Object.assign({}, st.target, { y: st.target.y - 14, how: 'the same place, a little higher (nothing had happened)' });
      this.note('retry', { what: 'the foam bar did not grow, so I moved a little higher over the bowl' });
    } else if (st.bursts >= 3 && since > this.patience()) {
      st.wrong++;
      st.tried.push(st.method);
      const can = { keys: !!cues.keys && p.input !== 'touch', pointer: !!cues.scrub && p.input === 'mouse', touch: !!cues.scrub && p.input === 'touch' };
      const other = Object.keys(can).find((k) => can[k] && !st.tried.includes(k));
      this.note('retry', { what: `after ${Math.round(since)} seconds of ${st.method === 'keys' ? 'pressing the keys' : 'moving over the bowl'} the foam bar had not grown` + (other ? `; I tried the other way the page names (${other})` : '') });
      await this.shot('whisking did not work', { kind: 'stuck', force: true });
      if (other) {
        st.method = other;
        st.attemptAt = 0;
        st.lastGrowAt = S2.t;
        st.bursts = 0;
        st.target = null;
        st.moved = false;
      } else {
        this.idleSince = st.attemptAt; // the time spent trying counts as time without a way forward
        return this.maybeStuck(S2, 'I whisked the way the page said and the foam bar did not grow', true);
      }
    }
  },
  // where is the bowl on screen? A learner sees the green tea in it: the largest patch of light green in the free picture
  async findBowl(S) {
    await this.shot('looking for the bowl of tea', { kind: 'look', force: true });
    const im = this.lastImage,
      pic = S.picture;
    let found = null;
    if (im && pic && pic.free.length) {
      const xs = pic.free.map((f) => f[0]),
        ys = pic.free.map((f) => f[1]),
        region = { x: Math.min(...xs) * im.scale, y: Math.min(...ys) * im.scale, width: (Math.max(...xs) - Math.min(...xs)) * im.scale, height: (Math.max(...ys) - Math.min(...ys)) * im.scale };
      const green = (r, g, b) => g > 150 && g > r * 1.1 && g > b * 1.4 && r > 100;
      const hit = png.findColour(im.img, green, region, 2);
      if (hit) {
        const x = hit.x / im.scale,
          y = hit.y / im.scale;
        // only where nothing covers the picture
        if (pic.free.some((f) => Math.hypot(f[0] - x, f[1] - y) < Math.max(pic.rect.width / 14, 50))) found = { x, y, width: hit.width / im.scale, how: 'the patch of light green tea I could see in the picture' };
      }
    }
    if (!found) {
      const mid = pic && pic.free.length ? pic.free[Math.floor(pic.free.length / 2)] : [S.vw / 2, S.vh / 2];
      found = { x: mid[0], y: mid[1], width: 80, how: 'the middle of the free picture (I could not make out the tea by its colour)' };
    }
    // would a click or a touch there reach the picture? (A learner cannot know; the participant tries there all the same.)
    try {
      const at = await this.page.evaluate(([x, y]) => window.__vp.at(x, y), [found.x, found.y]);
      if (at.seesPicture && !at.reachesPicture) {
        found.blockedBy = at.reachesText ? `the box of the words ${q(at.reachesText)}` : at.reaches;
        this.note('blocked-spot', { what: `the bowl in the picture lies under something invisible that takes my ${this.persona.input === 'touch' ? 'touches' : 'pointer'}: ${found.blockedBy}`, at: [Math.round(found.x), Math.round(found.y)], by: found.blockedBy });
      }
    } catch (e) {}
    const truth = S.truth && S.truth.points && S.truth.points.bowl;
    this.note('located', { what: `I took the bowl to be at ${Math.round(found.x)}, ${Math.round(found.y)}: ${found.how}`, at: [Math.round(found.x), Math.round(found.y)], truthBowl: truth && truth.onScreen ? [truth.x, truth.y, truth.covered || null] : null });
    return found;
  },

  // ---- after the end card: change the instructor and watch one step again
  async switchInstructor(S) {
    const plan = this.persona.afterEnd;
    if (!this.done.switchAsked) {
      this.done.switchAsked = true;
      this.instructor = plan.to;
      this.narration = plan.narration || 'default';
      this.windows.clear();
      const list = await this.openSettings(`I wanted to change the instructor to ${plan.to.name}`);
      if (!list) {
        this.finished = true;
        return;
      }
      const c = list.find((x) => /teacher|instructor/i.test(x.name)) || list.find((x) => new RegExp(this.persona.instructor.match, 'i').test(x.name));
      if (!c) {
        this.note('aid-missing', { what: 'the settings window has no button for changing the instructor' });
        this.finished = true;
        return;
      }
      await this.use(c, `I wanted to watch a step with ${plan.to.name}`);
      this.mode = 'switching';
      return;
    }
  },
  async jumpToStep(n) {
    const list = await this.openSettings(`I wanted to go straight to step ${n}`);
    if (!list) return false;
    // the numbered buttons under "Jump to a step" (a list of their own, labelled "Steps")
    const numbered = this.S.reach.filter((x) => x.kind === 'button' && (inRegion(x, /step|settings/i) || /step/i.test(x.group || '')));
    const c = numbered.find((x) => x.name === String(n)) || numbered.find((x) => new RegExp('^step ' + n + '\\b', 'i').test(x.name));
    if (!c) {
      this.note('aid-missing', { what: `the settings window has no way to jump to step ${n}` });
      await this.closeSettings();
      return false;
    }
    await this.use(c, `I wanted to watch step ${n} again`);
    await this.closeSettings();
    return true;
  },

  // ------------------------------------------------------------------ stuck: wait, write it down, then try things
  async maybeStuck(S, reason, now) {
    if (this.idleSince == null) this.idleSince = S.t;
    const waited = S.t - this.idleSince;
    if (!now && waited < this.patience()) return;
    if (!this.stuck) {
      this.stuck = { from: round(this.idleSince, 1), noticed: round(S.t, 1), step: this.step.n, stage: this.stage ? this.stage.n : null, reason, tried: [], dead: 0, resolved: null };
      (this.log.stuck = this.log.stuck || []).push(this.stuck);
      const shot = await this.shot('I was stuck here', { kind: 'stuck', force: true });
      this.stuck.shot = shot ? shot.n : null;
      this.note('stuck', { what: `stuck: ${reason} (I had waited ${Math.round(waited)} seconds)`, reason, waited: round(waited, 1), shot: this.stuck.shot });
      this.stuck.markers = { step: this.step.n, stage: this.stage ? this.stage.n : null, title: this.step.title, window: this.windowNow };
    }
    const k = this.stuck;
    // did the lesson move on since: another step, another task, another window? (a step that merely plays again does not count)
    const moved = this.step.n !== k.markers.step || this.step.title !== k.markers.title || (this.stage ? this.stage.n : null) !== k.markers.stage || this.windowNow !== k.markers.window;
    if (moved) {
      k.resolved = round(S.t, 1);
      k.seconds = round(S.t - k.from, 1);
      this.note('unstuck', { what: `I got going again after trying ${k.tried.length ? k.tried.map(q).join(', ') : 'nothing'}`, tried: k.tried });
      this.stuck = null;
      this.idleSince = null;
      return;
    }
    const giveUp = this.persona.patience.giveUp;
    // giving up: six controls tried, or stuck for the fifth time, or (impatient personas) too long since getting stuck
    if (k.tried.length >= 6 || (this.log.stuck || []).length > 4 || (giveUp && S.t - k.noticed > (this.fast ? Math.min(giveUp, 20) : giveUp)) || (this.fast && S.t - k.noticed > 30)) {
      k.gaveUp = true;
      this.log.meta.gaveUp = { t: round(S.t, 1), step: this.step.n, reason };
      this.note('gave-up', { what: `I gave up: ${reason}; I had tried ${k.tried.length ? k.tried.map(q).join(', ') : 'nothing'}` });
      this.finished = true;
      return;
    }
    // try the most prominent control not tried yet
    const pool = S.reach
      .filter((c) => c.name && !k.tried.includes(c.name) && c.kind !== 'select' && c.kind !== 'slider' && !/^close/i.test(c.name))
      .sort((a, b) => (RESTART_RE.test(a.name) ? 1 : 0) - (RESTART_RE.test(b.name) ? 1 : 0) || (b.filled ? 1 : 0) - (a.filled ? 1 : 0) || b.prominence - a.prominence);
    const c = pool[0];
    if (!c) {
      k.tried.push('(no control left to try)');
      return;
    }
    k.tried.push(c.name);
    const a = await this.use(c, `I was stuck (${reason}), so I tried the most noticeable control I had not tried yet`);
    if (a.dead) k.dead++;
    if (this.stage) this.stage.wrong++;
    await this.idle(this.fast ? 0.8 : 2.5);
  },
});

module.exports = { Participant };
