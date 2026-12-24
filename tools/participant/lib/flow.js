// What the simulated participant does with what it sees: the lesson from the instructor choice to the end card.
// It finds its way by what the page SAYS (labels, captions, hints), never by element ids, so it works on any build.
// When the page gives no cue it waits for the persona's patience, writes down that it is stuck, and only then tries controls.
const { Participant, sleep, isJapanese, esc, round, q, label, RESTART_RE } = require('./participant.js');
const png = require('./png.js');

const NAV_RE = /^(next|back|previous|repeat|replay|skip|pause|play|close|settings|start again)$/i;
const FORWARD_RE = /^(next|continue|start|begin|enter\b.*|ok|okay|done|go|got it|back to the tea room|let'?s (go|start|begin))$/i;
// the way out of a window that offers nothing to go on with: a button whose words say that it goes back or closes
const WAY_BACK_RE = /^(back\b.*|go back\b.*|return\b.*|close\b.*|done|leave\b.*|exit\b.*)$/i;
// a button that offers to show the thing itself once more or in another way ("Watch avatar", "Watch video"): a viewing aid
const DEMO_RE = /^(watch|play|see|view)\b.*\b(avatar|video|demonstration|clip|film|movie|teacher|master|instructor)\b/i;
// buttons that open, show or switch something and are never the guest's task
const AID_NAME_RE = /^gestures?\b|key gestures|close-?up|minimi[sz]e|show the|expand|picture|^(watch|play|see|view)\b.*\b(avatar|video|demonstration|clip)\b/i;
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
      if (!S.front) this.windowNow = null;
      this.settleStuck(S);
      if (S.front) await this.handleWindow(S, S.front);
      else if (S.stepHeading) await this.handleLesson(S);
      else await this.handleNothing(S);
      await sleep(this.fast ? 100 : 200);
    }
    if (this.timeUp() && !this.finished) {
      this.note('time-up', { what: `the run was cut short by its own time limit of ${this.opts.maxMinutes} minutes${this.endReached ? ' (after the end card)' : ', before the end card'}` });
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
        !inRegion(c, /settings|close-?up|guide|gestures?|demonstration/i) &&
        !/^settings$/i.test(c.name) &&
        // a button that says it opens or switches something (a panel, a menu, a window; an on/off state) is not a task
        !c.opens &&
        c.pressed == null &&
        c.expanded == null &&
        !AID_NAME_RE.test(c.name) && // viewing aids, not tasks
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
      this.note('window', { what: `a window was in front of the lesson, headed ${q(heading)}`, heading, text: body.slice(0, 900), controls: win.controls.map((c) => label(c)).filter(Boolean), links: (S.leaving || []).filter((c) => c.root === win.root).map((c) => label(c)), openedBy: win.by ? win.by.label : undefined });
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
          this.note('missing', { what: `I looked for ${this.instructor.name} among the choices and did not find that name`, choices: radios.map((c) => label(c)) });
        }
      } else if (!want.checked) {
        w.noted = true;
        if (this.persona.input === 'keyboard') return this.pickRadioByKeyboard(radios, want);
        return this.use(want, `I wanted ${this.instructor.name} as my instructor`);
      } else if (!w.noted) {
        w.noted = true;
        this.note('seen', { what: `${this.instructor.name} was already selected`, choices: radios.map((c) => label(c) + (c.checked ? ' (selected)' : '')) });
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
      if (!began) this.note('silent', { what: `I pressed ${q(label(hear))} and no speech started within 5 seconds` });
      else await this.waitFor((s) => !s.speaking, this.fast ? 1.5 : 30);
      return;
    }
    // 5. go on
    const forward = this.forwardButton(C);
    if (forward) {
      if (S.t - (w.forwardAt || -9) < 2.5) return;
      w.forwardAt = S.t;
      return this.use(forward, `it was the button that goes on (${q(label(forward))})`, { needed: true });
    }
    // 6. nothing to go on with: a window is left by the button whose words say that it goes back or closes
    const back = this.wayBack(C);
    if (back) {
      if (S.t - (w.backAt || -9) < 2.5) return;
      w.backAt = S.t;
      return this.use(back, `${win.by ? `I had opened this window myself (with ${q(win.by.label)})` : 'this window offered nothing to go on with'}, and ${q(label(back))} was its way back`, { needed: !win.by });
    }
    if (this.busy(S, 3)) return;
    return this.maybeStuck(S, `the window ${q(heading)} showed no button that goes on and none that goes back`);
  },
  wayBack(C) {
    return C.find((c) => c.kind === 'button' && (WAY_BACK_RE.test(c.name) || WAY_BACK_RE.test(c.shown || ''))) || null;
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
      this.note('end', { what: 'the end card appeared', text: win.texts.map((tx) => tx.text).join(' / ').slice(0, 900), controls: win.controls.map((c) => label(c)) });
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
        this.note('rewatched', { what: stepOver && calm ? `I watched step ${this.step.n} to the end with ${this.instructor.name}` : `I stopped after the first caption line of step ${this.step.n} with ${this.instructor.name} (quick run: the step was not watched to its end)` });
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
    // buttons that offer to show the thing itself once more or in another way ("Watch avatar", "Watch video"): tried at
    // the end of the step, each once in a step (personas with "once": once in the visit)
    if (a.demonstration && this.mode === 'main' && s.calm && (s.stepOver || (this.fast && s.capsRead >= 1))) {
      st.demo = st.demo || [];
      const offer = S.reach.find((c) => c.kind === 'button' && DEMO_RE.test(c.name) && !st.demo.includes(c.name) && !(a.demonstration === 'once' && this.done['demo:' + c.name]));
      if (offer) {
        st.demo.push(offer.name);
        this.done['demo:' + offer.name] = true;
        await this.demonstration(S, st, offer);
        return true;
      }
    }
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
  // the lesson's own progress bar (the widest bar on screen), as a share from 0 to 1
  lessonBar() {
    const b = [...this.bars.values()].sort((x, y) => y.rect.width - x.rect.width)[0];
    return b ? b.value : null;
  },
  // press a button that offers a demonstration and write down what it really gives
  async demonstration(S, st, c) {
    const name = label(c),
      pct = (v) => Math.round(v * 100) + ' %',
      bar0 = this.lessonBar(),
      caps0 = this.captions.length,
      // had the step run to its end before I pressed? (then nothing can "go on" afterwards)
      ended0 = bar0 != null && bar0 >= 0.99 && !S.speaking;
    const a = await this.use(c, `the page offered ${q(name)} and I wanted to see what it shows`);
    if (a.gone || a.unreachable) return;
    const img0 = this.lastImage, // the picture taken just before the press
      t0 = this.t();
    const S2 = (await this.waitFor((s) => !!s.front, this.fast ? 1.5 : 3)) || this.S;
    if (S2.front) return this.demoWindow(S2, st, c, ended0);
    // no window: what changed in the lesson itself?
    await this.idle(this.fast ? 1.2 : 2.5);
    const shot = await this.shot(`what the screen showed after ${q(name)}`, { kind: 'view', force: true });
    const img1 = this.lastImage,
      pic = this.S.picture;
    let share = null;
    if (pic && img0 && img1 && img0 !== img1) share = png.changedShare(img0.img, img1.img, { x: pic.rect.x * img1.scale, y: pic.rect.y * img1.scale, width: pic.rect.width * img1.scale, height: pic.rect.height * img1.scale });
    const cap = this.captions.length > caps0 ? this.captions[this.captions.length - 1] : null,
      bar1 = this.lessonBar(),
      after = round(this.t() - t0, 1),
      parts = [];
    parts.push(share == null ? 'I could not compare the picture before and after' : share >= 0.25 ? `the picture changed (${pct(share)} of it looked different ${after} s later)` : share >= 0.03 ? `a small part of the picture changed (${pct(share)} of it, ${after} s later)` : `the picture stayed as it was (${pct(share)} of it differed)`);
    parts.push(cap ? `a caption line appeared: ${q(this.readable(cap))}` : 'no new caption line appeared');
    if (bar0 != null && bar1 != null) parts.push(bar1 < bar0 - 0.02 ? `the progress bar went back from ${pct(bar0)} to ${pct(bar1)}` : `the progress bar did not go back (${pct(bar0)} before, ${pct(bar1)} after)`);
    this.note('demonstration', { what: `after ${q(name)}: ${parts.join('; ')}`, control: name, shot: shot ? shot.n : null });
    (this.log.demonstrations = this.log.demonstrations || []).push({ t: round(t0, 1), step: this.step.n, control: name, kind: 'in the lesson', pictureChanged: share == null ? null : round(share, 2), secondsLater: after, caption: cap ? cap.text : null, barBefore: bar0 == null ? null : round(bar0, 2), barAfter: bar1 == null ? null : round(bar1, 2), effect: a.effect || null, shot: shot ? shot.n : null });
    // what it shows is watched like the step itself
    if (cap || (bar0 != null && bar1 != null && bar1 < bar0 - 0.02)) st.captions0 = this.captions.length - (cap ? 1 : 0);
  },
  // a window that a demonstration button opened: what does it offer, and how do I get back?
  async demoWindow(S, st, c, ended0) {
    const name = label(c),
      win = S.front,
      touch = this.persona.input === 'touch',
      heading = (win.texts.find((tx) => tx.heading) || win.texts[0] || { text: '' }).text,
      body = win.texts.map((tx) => tx.text).join(' / '),
      links = (S.leaving || []).filter((x) => x.root === win.root),
      media = (S.media || []).filter((m) => m.root === win.root),
      video = media.find((m) => m.kind === 'video') || null,
      frame = media.find((m) => m.kind === 'frame') || null,
      t0 = this.t();
    // (the main loop would announce this window; it is announced here instead, with what it offers)
    this.windowNow = (win.region ? win.region.name : '') + '|' + heading;
    this.windows.set(this.windowNow, { visits: 1 });
    this.note('window', { what: `a window was in front of the lesson, headed ${q(heading)}`, heading, text: body.slice(0, 900), controls: win.controls.map((x) => label(x)).filter(Boolean), links: links.map((x) => label(x)), openedBy: name });
    const shot = await this.shot(`the window that ${q(name)} opened`, { kind: 'window', force: true });
    const rec = { t: round(t0, 1), step: this.step.n, control: name, kind: 'window', heading, text: body.slice(0, 600), video: null, frame: !!frame, links: links.map((x) => ({ name: label(x), why: x.leaves, width: Math.round(x.rect.width), height: Math.round(x.rect.height) })), controls: win.controls.map((x) => label(x)), shot: shot ? shot.n : null };
    (this.log.demonstrations = this.log.demonstrations || []).push(rec);
    let offers;
    if (video) {
      rec.video = { seconds: video.seconds, failed: !!video.failed, played: null };
      if (video.failed || !video.source) offers = 'a video that could not be loaded';
      else {
        offers = `a video${video.seconds ? ' ' + video.seconds + ' s long' : ' of unknown length'}`;
        if (this.persona.input !== 'keyboard' && video.paused) {
          // started the way a learner would: a click or tap in the middle of the video
          const [x, y] = video.point;
          await this.act({ verb: touch ? 'tapped' : 'clicked', label: 'the video', why: 'I wanted to watch it', at: [x, y], any: true, expect: false, wait: this.fast ? 1.5 : 3 }, async () => {
            if (touch) await this.page.touchscreen.tap(x, y);
            else {
              await this.moveTo(x, y);
              await this.page.mouse.down();
              await this.page.mouse.up();
            }
          });
        }
        const now = ((this.S.media || []).find((m) => m.key === video.key) || video);
        rec.video.played = !now.paused || now.at > video.at + 0.2;
        rec.video.failed = !!now.failed;
        offers += rec.video.failed ? ', which could not be played' : rec.video.played ? ', which played' : ', which did not start when I pressed it';
        // watched for a while: at most half a minute of it
        if (rec.video.played && !this.fast) await this.idle(Math.min(30, Math.max(3, (video.seconds || 10) - now.at)));
      }
    } else if (frame) offers = 'a frame that may hold a video (the tool cannot see inside it)';
    else offers = 'no video';
    rec.offers = offers;
    const saysVideo = /\b(video|clip|film|movie)\b/i.test(c.name + ' ' + heading);
    const back = this.wayBack(win.controls);
    const linkWords = links.map((x) => `${q(label(x))} (${Math.round(x.rect.width)} × ${Math.round(x.rect.height)} px; ${x.leaves})`).join('; ');
    const rest = [back ? `the button ${q(label(back))}` : null, links.length ? `${links.length > 1 ? links.length + ' links that leave' : 'a link that leaves'} the lesson: ${linkWords}` : null].filter(Boolean).join(' and ');
    this.note('demonstration', { what: `the window that ${q(name)} opened offers ${offers}${rest ? `${video || frame ? ', and' : ': only'} ${rest}` : ''}${links.length ? `. I did not follow the link${links.length > 1 ? 's' : ''}` : ''}`, control: name, shot: rec.shot });
    if (saysVideo && !video && !frame) this.note('no-video', { what: `${q(name)} opened a window headed ${q(heading)} that shows no video${rest ? ': only ' + rest : ''}`, control: name, heading, links: rec.links, back: back ? label(back) : null, shot: rec.shot });
    if (video && (rec.video.failed || rec.video.played === false)) this.note('video-failed', { what: `the video in the window ${q(heading)} ${rec.video.failed ? 'could not be loaded or played' : 'did not start'}${/unavailable|cannot|error/i.test(body) ? `; the window said ${q(win.texts.map((tx) => tx.text).find((x) => /unavailable|cannot|error/i.test(x)) || '')}` : ''}`, control: name, shot: rec.shot });
    // read what the window says, then go back with the control whose words say so
    this.willRead(body);
    await this.waitFor(() => this.doneReading(), this.fast ? 0.5 : 20);
    const backNow = this.S.front ? this.wayBack(this.S.front.controls) : null;
    if (!this.S.front) return;
    if (!backNow) {
      this.note('missing', { what: `the window ${q(heading)} has no button whose words say that it goes back or closes` });
      return; // the main loop takes over (and will record that I am stuck)
    }
    rec.back = label(backNow);
    await this.use(backNow, `I had seen what ${q(name)} offers, and ${q(label(backNow))} was its way back`);
    rec.closed = !!(await this.waitFor((s) => !s.front, 3));
    // does the lesson go on by itself afterwards?
    const caps = this.captions.length;
    await this.idle(this.fast ? 1 : 4);
    rec.stepHadEnded = !!ended0;
    rec.lessonWentOn = this.captions.slice(caps).some((x) => !x.back) || this.S.speaking || (this.lastBarMove != null && this.S.t - this.lastBarMove < 1.5);
    const then = rec.lessonWentOn ? ', and the lesson went on' : ended0 ? `, and the step was at its end, as it had been before I pressed ${q(name)}` : ', and the lesson stood still for the next few seconds';
    this.note('demonstration', { what: `${q(label(backNow))} ${rec.closed ? 'closed the window' : 'did not close the window'}${rec.closed ? then : ''}`, control: name });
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
    // strict: a question is pressed for an answer, so only an effect of the question itself counts (see act())
    const a = await this.use(c, 'I wanted to know more about this step', { strict: true });
    if (a.unreachable || a.gone) return;
    // the answer: the new text that appeared when I asked
    // (new text in the question's own panel, or else the new text nearest to the question)
    const find = () => {
      const fresh = this.S.texts.filter((tx) => !tx.control && !tx.live && tx.since != null && tx.since >= before - 0.1 && tx.text.length > 12),
        near = (tx) => Math.abs(tx.rect.y - (c.rect.y + c.rect.height)) + Math.abs(tx.rect.x - c.rect.x),
        own = fresh.filter((tx) => tx.region && c.region && tx.region.key === c.region.key);
      return (own.length ? own : fresh.filter((tx) => near(tx) < 260)).sort((x, y) => near(x) - near(y));
    };
    let found = find();
    if (!found.length) {
      this.note('no-answer', { what: `I asked ${q(label(c))} and no answer appeared`, question: c.name });
      return;
    }
    // an answer may come in two lines (the instructor's language, then the translation)
    const join = (list) => list.map((tx) => tx.text).join(' / ');
    let text = join(found);
    const fontPx = Math.min(...found.map((tx) => tx.fontPx)),
      cutOff = found.filter((tx) => tx.cut);
    let hidden = cutOff.reduce((n, tx) => n + tx.cut.hiddenLines, 0);
    await this.shot(`the answer to ${q(label(c))}`, { kind: 'answer', force: true });
    let cutNote = null;
    let box = hidden ? cutOff[0].cut : null,
      lines = cutOff.reduce((n, tx) => n + tx.cut.lines, 0),
      under = false;
    if (!hidden) {
      // a block that lies wholly below the edge of the box (a translation under the answer) is not among the texts I
      // can see: how many lines of text are hidden there, in the answer's column?
      let near = null;
      try {
        near = await this.page.evaluate((k) => window.__vp.hiddenNear(k), found[0].key);
      } catch (e) {}
      if (near && near.hiddenLines) {
        hidden = near.hiddenLines;
        lines = near.lines;
        box = near;
        under = true;
      }
    }
    if (hidden) {
      // only part of the answer is inside its box: that part is read, then the box is scrolled the way this participant can
      cutNote = { hiddenLines: hidden, lines, boxHeight: box.boxHeight, scrolls: box.scrolls, visible: text, under: under || undefined };
      this.note('answer-cut', { what: `${hidden} line${hidden > 1 ? 's' : ''} of ${under ? 'text under this answer, in the same box,' : 'this answer'} ${hidden > 1 ? 'were' : 'was'} hidden below the edge of ${under ? 'that' : 'its'} box (${box.boxHeight} px high); I could read only ${q(text)}`, question: c.name, hiddenLines: hidden, boxHeight: box.boxHeight });
      this.willRead(text);
      await this.waitFor(() => this.doneReading(), 60);
      const input = this.persona.input;
      if (!box.scrolls) cutNote.scrolled = 'the box does not scroll: the rest could not be read';
      else if (input === 'keyboard') cutNote.scrolled = 'not scrolled: with the keyboard alone I found no way to scroll inside this box (it takes no focus of its own)';
      else {
        const [x, y] = box.at,
          dy = Math.min(Math.max(40, box.below + 12), 600);
        const sc = await this.act({ verb: input === 'touch' ? 'swiped up inside' : 'turned the wheel inside', label: 'the box of the answer', why: 'the rest of the answer was hidden below its edge', at: [x, y], input, wait: 0.9, any: true }, async () => {
          if (input === 'touch') {
            await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: y + dy / 2 }] });
            for (let i = 1; i <= 6; i++) {
              await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + dy / 2 - (dy * i) / 6 }] });
              await sleep(30);
            }
            await this.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          } else {
            await this.moveTo(x, y);
            await this.page.mouse.wheel(0, dy);
          }
          await sleep(350);
        });
        // what can be read now: the same blocks again, or (when whole blocks had been hidden) the blocks that are new
        const again = under ? find().filter((tx) => !found.some((f) => f.key === tx.key)) : this.S.texts.filter((tx) => found.some((f) => f.key === tx.key));
        const rest = join(again);
        cutNote.scrolled = sc.changed ? 'scrolled inside the box' : 'tried to scroll inside the box; nothing moved';
        if (sc.changed && rest && rest !== text) {
          cutNote.afterScroll = rest;
          this.note('answer-rest', { what: `after scrolling inside the box I could read: ${q(rest)}`, question: c.name });
          text = text + ' … ' + rest;
          this.willRead(rest);
          await this.shot(`the rest of the answer to ${q(label(c))}, after scrolling`, { kind: 'answer', force: true });
        }
      }
      (this.log.cutAnswers = this.log.cutAnswers || []).push(Object.assign({ t: round(this.t(), 1), step: this.step.n, question: label(c) }, cutNote));
    }
    this.note('answer', { question: label(c), text, fontPx, cut: cutNote || undefined, what: `the answer to ${q(label(c))}: ${q(text)}` });
    (this.log.answers = this.log.answers || []).push({ t: round(this.t(), 1), step: this.step.n, question: label(c), answer: text });
    if (!hidden) this.willRead(isJapanese(text) && this.persona.reading.caption !== 'ja' ? text.replace(/[\u3040-\u30ff\u4e00-\u9fff]+/g, ' ') : text);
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
      this.note('settings', { what: 'the settings window offers: ' + list.map((c) => label(c)).filter(Boolean).join(', '), controls: list.map((c) => ({ name: c.name, kind: c.kind, group: c.group, pressed: c.pressed, value: c.value })) });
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
    // a choice that already looks chosen is left alone: its button is coloured in, as the other chosen ones are, while
    // most buttons of the window are plain (judged by the look alone; the page gives these buttons no pressed state)
    const same = (a, b) => a && b && Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) < 12 && Math.abs(a[3] - b[3]) < 0.1,
      buttons = list.filter((x) => x.kind === c.kind && x.bg),
      plain = buttons.map((x) => ({ bg: x.bg, n: buttons.filter((y) => same(x.bg, y.bg)).length })).sort((a, b) => b.n - a.n)[0],
      chosen = c.pressed === true || (plain && plain.n >= buttons.length / 2 && plain.n < buttons.length && !same(c.bg, plain.bg));
    if (chosen && !/guest seat/i.test(name)) {
      this.note('view-already', { what: `the view ${q(name)} already looked chosen (its button was coloured in, unlike the plain ones beside it), so I did not press it` });
      st.views.push(name);
      await this.closeSettings();
      await this.shot(`the view ${q(name)}, which was already chosen`, { kind: 'view', force: true });
      return;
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
    this.note('poses', { what: `${poses.length} pose pictures were within reach: ${poses.map((c) => label(c)).join(' | ')}`.slice(0, 600) });
    const pick = [...new Set([0, Math.floor(poses.length / 2), poses.length - 1])].slice(0, this.fast ? 1 : 3);
    const num = (x) => Number((/^pose (\d+)/i.exec(x.name) || [])[1]) || 0;
    for (const i of pick) {
      let c = this.S.reach.find((x) => x.name === poses[i].name) || poses[i],
        r = await this.use(c, 'I wanted to see this moment again');
      if (r && r.moved) {
        // the row of pictures had moved on with the lesson: one that is in view now, once
        const S2 = await this.look(),
          now = S2.reach.find((x) => /^pose \d+/i.test(x.name) && x.hit === 'ok');
        if (now) {
          c = now;
          r = await this.use(now, 'the row of pose pictures had moved, so I took one that was in view');
        }
      }
      if (r && r.dead) {
        // A picture that jumps to the moment the lesson is at already shows nothing. Before it is called a dead
        // button, the picture furthest from it in the step is tried: if that one jumps, the first was not dead.
        const S2 = await this.look({ noShot: true }),
          far = S2.reach.filter((x) => /^pose \d+/i.test(x.name) && x.name !== c.name && x.hit === 'ok').sort((x, y) => Math.abs(num(y) - num(c)) - Math.abs(num(x) - num(c)))[0];
        const r2 = far ? await this.use(far, `nothing I could tie to ${q(label(c))} had happened, so I tried the pose picture furthest from it`) : null;
        if (r2 && r2.changed) {
          r.dead = false;
          r.sameMoment = label(far);
          this.note('pose-same-moment', { what: `${q(label(c))} changed nothing that I could tie to it, but ${q(label(far))} did jump (${r2.effect}), so the pose pictures work; a jump to a moment the lesson is at already shows nothing`, label: c.name });
        }
      }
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
    this.stage = { n, step: this.step.n, instruction: cap.text, readable: this.readable(cap), captionN: cap.n, from: cap.from, firstActionAt: null, doneAt: null, actions: 0, wrong: 0, how: [], buttons: [], pressed: {} };
    this.log.stages.push(this.stage);
    this.settleStuck(S, true);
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
    // What the page asks for decides, not which buttons happen to be on screen.
    // 1. the hint or the caption names keys or rubbing: that is the task
    if ((cues.keys || cues.scrub) && !st.blocked) return this.whisk(S, cues, st);
    // 2. a button is pressed only when its words fit the instruction (never because it is the only one left)
    const pick = this.pickStageButton(btns, st, S, cues);
    if (pick) {
      const b = pick.c;
      if (b.key === st.lastKey && b.name === st.lastName && S.t - st.lastAt < 1.5) return;
      if (st.firstActionAt == null) st.firstActionAt = S.t;
      const a = await this.use(b, pick.why, { needed: true });
      if (a.gone) return; // it had moved or gone before I could press it: nothing was pressed
      st.actions++;
      st.buttons.push(label(b));
      if (!st.how.includes('button')) st.how.push('button');
      st.lastKey = b.key;
      st.lastName = b.name;
      st.lastAt = this.t();
      st.pressed[b.key + '|' + b.name] = (st.pressed[b.key + '|' + b.name] || 0) + 1;
      this.taskButton = { key: b.key, name: b.name };
      if (a.dead || a.unreachable) st.wrong++;
      this.idleSince = null;
      return;
    }
    // a button I pressed is greyed out: the page is busy with it
    const pressed = S.controls.find((c) => c.key === st.lastKey);
    if (pressed && pressed.disabled && S.t - st.lastAt < Math.max(20, this.patience())) return;
    if (this.busy(S, 3)) {
      this.idleSince = null;
      return;
    }
    this.idleSince = this.idleSince == null ? S.t : this.idleSince;
    const miss = cues.missing[0];
    const reason = st.blocked
      ? st.blocked
      : miss
      ? `the page said ${q(miss.text)}, but the button ${q(miss.name)} was ${miss.covered ? 'behind something else' : 'nowhere to be seen'}`
      : st.droppedButton
      ? `I had pressed ${q(st.droppedButton)} twice and the task did not move on, and nothing else on screen fitted the instruction`
      : btns.length
      ? `it was my turn, and no button on screen fitted the instruction ${q(st.readable)} (I could see ${btns.map((c) => q(label(c))).join(', ')})`
      : 'it was my turn and nothing told me what to do';
    return this.maybeStuck(S, reason, !!st.blocked);
  },
  // Which button, if any, does the instruction ask for? One that an instruction names ("press Drink"), one whose words
  // share a word with the instruction, the button of the task before when it now carries new words (the page leads the
  // guest through a row of steps on one button), or, where the hint says "use the button", the one button dressed as the
  // main one. A button that fits none of these is not pressed.
  pickStageButton(btns, st, S, cues) {
    // more than one button dressed as the main one: write it down once
    const filled = S.usable.filter((c) => c.kind === 'button' && c.filled && !isQuestion(c));
    if (filled.length >= 2 && !this.done.twoMain) {
      this.done.twoMain = true;
      this.note('two-main-buttons', { what: `two buttons looked like the main one at the same time: ${filled.map((c) => q(label(c))).join(' and ')}`, names: filled.map((c) => label(c)) });
    }
    const cap = this.captions.find((c) => c.n === st.captionN) || {},
      words = keywords([st.instruction, st.readable, cap.companion].filter(Boolean).join(' ')),
      main = btns.filter((c) => c.filled && !RESTART_RE.test(c.name)),
      // has anything of the task changed since my last press (a hint, a label, the caption)?
      progress = st.lastAt != null && this.changes.some((e) => e.t > st.lastAt + 0.05);
    const fit = (c) => {
      const named = cues.named.find((n) => n.control.key === c.key);
      if (named) return { s: 6, why: `the screen said ${q(named.text)}` };
      if (RESTART_RE.test(c.name)) return null; // starting again is never the task unless the page names it
      const shared = [...keywords(c.name)].filter((w) => words.has(w));
      const same = this.taskButton && c.key === this.taskButton.key && c.name !== this.taskButton.name;
      if (shared.length) return { s: 2 * shared.length + (same ? 3 : 0), why: `the caption said ${q(st.readable)}, and the words on this button fitted it` };
      if (same) return { s: 3, why: `the caption said ${q(st.readable)}, and the button I had pressed for the task before now read ${q(label(c))}` };
      if (cues.useButton && main.length === 1 && main[0].key === c.key) return { s: 1, why: `the caption said ${q(st.readable)} and the hint said ${q(cues.useButton)}; this was the one button dressed as the main one` };
      return null;
    };
    const ranked = [];
    for (const c of btns) {
      const f = fit(c);
      if (!f) continue;
      // two presses that did not move the task on: this button is not pressed a third time
      if ((st.pressed[c.key + '|' + c.name] || 0) >= 2 && !progress) {
        if (st.droppedButton !== label(c)) {
          st.droppedButton = label(c);
          this.note('retry', { what: `I had pressed ${q(label(c))} twice and the task did not move on, so I stopped pressing it` });
        }
        continue;
      }
      if (progress) st.pressed[c.key + '|' + c.name] = Math.min(st.pressed[c.key + '|' + c.name] || 0, 1);
      ranked.push(Object.assign({ c }, f));
    }
    ranked.sort((a, b) => b.s - a.s || b.c.prominence - a.c.prominence);
    return ranked[0] || null;
  },
  // whisking: by finger, pointer or arrow keys, whichever this participant has and the page names
  async whisk(S, cues, st) {
    const p = this.persona,
      can = () => ({ keys: !!cues.keys && p.input !== 'touch', pointer: !!cues.scrub && p.input === 'mouse', touch: !!cues.scrub && p.input === 'touch' }),
      rubbed = p.input === 'touch' ? 'rubbed' : 'moved the pointer';
    if (!st.method) {
      const c = can();
      st.method = c[p.whisk] ? p.whisk : Object.keys(c).find((k) => c[k]) || null;
      st.tried = [];
      if (!st.method) {
        st.blocked = `the page names a way to do this that I do not have (${q(cues.scrub || cues.keys)})`;
        return;
      }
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
      if (!st.bursts) await this.act({ verb: 'pressed the left and right arrow keys in turn', label: '', why: `the hint said ${q(cues.keys)}`, input: 'keyboard', shotReason: 'just before I started whisking with the arrow keys', wait: 0.4, any: true, expect: false }, press);
      else await press();
      st.strokes = (st.strokes || 0) + 8;
    } else {
      if (!st.target) {
        st.places = await this.findBowl(S, st);
        st.target = st.places.shift();
        st.placeBursts = 0;
        st.placeAt = this.t();
      }
      const { x, y, amp } = st.target,
        how = st.method,
        go = () => this.scrub(x, y, amp, 8, strokeMs, how);
      if (!st.placeBursts) await this.act({ verb: how === 'touch' ? 'rubbed my finger from side to side over' : 'moved the pointer quickly from side to side over', label: st.target.label, why: `the caption said ${q(st.readable)}`, at: [Math.round(x), Math.round(y)], path: [{ x: x - amp, y }, { x: x + amp, y }], input: how, shotReason: `where I ${rubbed}: ${st.target.how}`, wait: 0.4, any: true, expect: false }, go); // (whether a stroke did something is judged by the foam bar, below)
      else await go();
      st.placeBursts++;
      st.strokes = (st.strokes || 0) + 8;
      if (!st.target.asked) st.strokesOffTheBowl = (st.strokesOffTheBowl || 0) + 8;
    }
    if (!st.bursts) st.attemptAt = st.attemptAt || S.t; // this way of doing it was first tried now
    st.bursts = (st.bursts || 0) + 1;
    st.actions++;
    if (!st.how.includes(st.method)) st.how.push(st.method);
    const S2 = await this.look();
    let grew = 0;
    for (const [k, b] of this.bars) if (bars0.has(k)) grew = Math.max(grew, b.value - bars0.get(k));
    st.grown += Math.max(0, grew);
    if (grew > 0.01) {
      st.lastGrowAt = S2.t;
      if (st.target && !st.target.asked && !st.workedOff) {
        st.workedOff = st.target.label;
        this.note('retry', { what: `the foam bar grew when I ${rubbed} over ${st.target.label} (${st.target.how})` });
      }
    }
    const meter = Math.max(0, ...[...this.bars.values()].filter((b) => S2.t - b.at < 6).map((b) => b.value));
    st.meter = round(meter, 2);
    // no progress: the next place (the free part of the bowl, then just above it, then elsewhere on the picture), then
    // the other way the page names; when all of that is used up the task is blocked
    const slow = Math.min(6, this.patience() / 2);
    if (st.method !== 'keys') {
      const since = S2.t - Math.max(st.placeAt, st.lastGrowAt || 0);
      if (st.placeBursts < 2 || since <= slow) return;
      // only strokes on the place the instruction pointed to count as an attempt that failed
      if (st.target.asked) st.wrong++;
      const next = st.places.shift();
      if (next) {
        this.note('retry', { what: `the foam bar did not grow where I ${rubbed} (${st.target.label}: ${st.target.how}), so I tried ${next.label} (${next.how})` });
        st.target = next;
        st.placeBursts = 0;
        st.placeAt = S2.t;
        return;
      }
    } else {
      const since = S2.t - Math.max(st.attemptAt, st.lastGrowAt || 0);
      if (st.bursts < 3 || since <= this.patience()) return;
      st.wrong++;
    }
    st.tried.push(st.method);
    const c = can(),
      other = Object.keys(c).find((k) => c[k] && !st.tried.includes(k));
    this.note('retry', { what: `${st.method === 'keys' ? 'pressing the keys' : 'moving over the bowl, above it and elsewhere on the picture'} did not make the foam bar grow` + (other ? `; I tried the other way the page names (${other})` : '') });
    await this.shot('whisking did not work', { kind: 'stuck', force: true });
    if (other) {
      st.method = other;
      st.attemptAt = S2.t;
      st.lastGrowAt = S2.t;
      st.bursts = 0;
      st.target = null;
      return;
    }
    // every way the page names is used up: the task is blocked (no unrelated control is pressed to get out of it)
    st.blocked = 'I whisked every way the page names (on the bowl, just above it and elsewhere on the picture) and the foam bar did not grow';
    this.note('task-blocked', { what: `I could not do the task ${q(st.readable)}: ${st.blocked}`, stage: st.n, strokes: st.strokes });
    this.idleSince = st.attemptAt; // the time spent trying counts as time without a way forward
  },
  // Where is the bowl on screen? A learner sees the green tea in it: the largest patch of light green in the free picture.
  // Returns the places to try, in order: the part of that patch that nothing lies on, then the nearest free place just
  // above it, then a free place elsewhere on the picture. (What a press at a point reaches is read from the page layout;
  // a learner finds it out by trying.)
  async findBowl(S) {
    await this.shot('looking for the bowl of tea', { kind: 'look', force: true });
    // the layout of the picture as it is now: a close-up card may have come up or moved since the last look
    let fresh = null;
    try {
      fresh = await this.page.evaluate(() => window.__vp.picture());
    } catch (e) {}
    const im = this.lastImage,
      pic = fresh || S.picture,
      touch = this.persona.input === 'touch',
      green = (r, g, b) => g > 150 && g > r * 1.1 && g > b * 1.4 && r > 100,
      amp = (w) => Math.max(18, Math.min(60, Math.round(w * 0.45))),
      usable = (a) => !a || (a.seesPicture && a.reachesPicture),
      ask = async (pts) => {
        try {
          return await this.page.evaluate((list) => window.__vp.atMany(list), pts);
        } catch (e) {
          return pts.map(() => null);
        }
      };
    const places = [];
    let patch = null;
    if (im && pic && pic.free.length) {
      const xs = pic.free.map((f) => f[0]),
        ys = pic.free.map((f) => f[1]),
        region = { x: Math.min(...xs) * im.scale, y: Math.min(...ys) * im.scale, width: (Math.max(...xs) - Math.min(...xs)) * im.scale, height: (Math.max(...ys) - Math.min(...ys)) * im.scale };
      // only where nothing is drawn over the picture: a small close-up window may show a bowl of tea too, and that is not
      // the bowl in the room (the picture is looked at in the cells that the page's layout leaves free)
      const nx = pic.nx || 16,
        ny = pic.ny || 12,
        cell = (x, y) => Math.floor(((x - pic.rect.x) / pic.rect.width) * nx) + ',' + Math.floor(((y - pic.rect.y) / pic.rect.height) * ny),
        freeCells = new Set(pic.free.map((f) => cell(f[0], f[1]))),
        hit = png.findColour(im.img, green, region, 2, (x, y) => freeCells.has(cell(x / im.scale, y / im.scale)));
      if (hit) patch = { x: hit.x / im.scale, y: hit.y / im.scale, left: hit.left / im.scale, top: hit.top / im.scale, width: hit.width / im.scale, height: hit.height / im.scale };
    }
    if (patch) {
      // points all over the patch, kept where the picture really shows tea; and what a press at each of them reaches
      const pts = [];
      for (let j = 0; j < 6; j++)
        for (let i = 0; i < 9; i++) {
          const px = patch.left + ((i + 0.5) / 9) * patch.width,
            py = patch.top + ((j + 0.5) / 6) * patch.height,
            o = (Math.min(im.img.height - 1, Math.round(py * im.scale)) * im.img.width + Math.min(im.img.width - 1, Math.round(px * im.scale))) * 4,
            d = im.img.data;
          if (green(d[o], d[o + 1], d[o + 2])) pts.push([Math.round(px), Math.round(py)]);
        }
      if (!pts.length) pts.push([Math.round(patch.x), Math.round(patch.y)]);
      const at = await ask(pts),
        free = pts.filter((_, i) => usable(at[i])),
        lost = at.filter((a) => a && !usable(a)),
        share = 1 - free.length / pts.length;
      if (lost.length) {
        const a0 = lost[0],
          by = a0.seesPicture ? (a0.reachesText ? `the box of the words ${q(a0.reachesText)}` : a0.reaches) : a0.sees;
        this.note('blocked-spot', { what: `${by} lies on ${Math.round(share * 100)} % of the tea in the bowl in the picture and takes my ${touch ? 'touches' : 'pointer'} there${free.length ? '; the rest of the tea is free' : ''}`, at: [Math.round(patch.x), Math.round(patch.y)], by, share: round(share, 2), freePart: free.length > 0, invisible: !!a0.seesPicture });
      }
      if (free.length) {
        const cx = free.reduce((s, f) => s + f[0], 0) / free.length,
          cy = free.reduce((s, f) => s + f[1], 0) / free.length,
          t = free.slice().sort((a, b) => Math.hypot(a[0] - cx, a[1] - cy) - Math.hypot(b[0] - cx, b[1] - cy))[0],
          row = free.filter((f) => Math.abs(f[1] - t[1]) < 2).map((f) => f[0]),
          w = Math.max(...row) - Math.min(...row) + patch.width / 9;
        places.push({ x: t[0], y: t[1], amp: amp(w), asked: true, label: 'the bowl', how: share > 0.02 ? `the part of the light green tea in the picture that nothing lay on (${Math.round((1 - share) * 100)} % of it)` : 'the patch of light green tea I could see in the picture' });
      } else places.push({ x: patch.x, y: patch.y, amp: amp(patch.width), asked: true, label: 'the bowl', how: 'the light green tea in the picture, although something lay on all of it' });
      const up = [];
      for (let d = 8; d <= 164; d += 12) up.push([Math.round(patch.x), Math.round(patch.top - d)]);
      const atUp = await ask(up),
        i = atUp.findIndex((a) => a && a.seesPicture && a.reachesPicture);
      if (i >= 0 && !(free.length && Math.abs(up[i][1] - places[0].y) < 20)) places.push({ x: up[i][0], y: up[i][1], amp: amp(patch.width), asked: false, label: 'the picture just above the bowl', how: `${Math.round(patch.top - up[i][1])} px above the tea` });
    }
    // elsewhere: a place of the picture that nothing covers and that a press really reaches, nearest to the bowl
    const blocked = new Set((pic ? pic.blocked : []).map((b) => b.join())),
      open = (pic ? pic.free : []).filter((f) => !blocked.has(f.join())),
      ref = patch ? [patch.x, patch.y] : [S.vw / 2, S.vh / 2];
    if (!patch) {
      const mid = open.length ? open[Math.floor(open.length / 2)] : pic && pic.free.length ? pic.free[Math.floor(pic.free.length / 2)] : [S.vw / 2, S.vh / 2];
      places.push({ x: mid[0], y: mid[1], amp: 36, asked: false, label: 'the middle of the picture', how: 'the middle of the free picture (I could not make out the tea by its colour)' });
    }
    const far = open.filter((f) => !places.some((pl) => Math.hypot(pl.x - f[0], pl.y - f[1]) < 70)).sort((a, b) => Math.hypot(a[0] - ref[0], a[1] - ref[1]) - Math.hypot(b[0] - ref[0], b[1] - ref[1]))[0];
    if (far) places.push({ x: far[0], y: far[1], amp: 36, asked: false, label: 'another free place in the picture', how: 'the free place nearest to the bowl' });
    const first = places[0],
      truth = S.truth && S.truth.points && S.truth.points.bowl;
    this.note('located', { what: `I took the bowl to be at ${Math.round(first.x)}, ${Math.round(first.y)}: ${first.how}`, at: [Math.round(first.x), Math.round(first.y)], places: places.map((pl) => ({ at: [Math.round(pl.x), Math.round(pl.y)], label: pl.label })), truthBowl: truth && truth.onScreen ? [truth.x, truth.y, truth.covered || null] : null });
    return places;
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
  // a stuck moment is over as soon as the lesson has moved on: another step, another task, a window that came or went
  settleStuck(S, force) {
    const k = this.stuck;
    if (!k || !k.markers) return false;
    const moved = force || this.step.n !== k.markers.step || this.step.title !== k.markers.title || (this.stage ? this.stage.n : null) !== k.markers.stage || this.windowNow !== k.markers.window;
    if (!moved) return false;
    k.resolved = round(S.t, 1);
    k.seconds = round(S.t - k.from, 1);
    this.note('unstuck', { what: `I got going again after trying ${k.tried.length ? k.tried.map(q).join(', ') : 'nothing'}`, tried: k.tried });
    this.stuck = null;
    this.idleSince = null;
    return true;
  },
  async maybeStuck(S, reason, now) {
    if (this.idleSince == null) this.idleSince = S.t;
    const waited = S.t - this.idleSince;
    if (!now && waited < this.patience()) return;
    if (!this.stuck) {
      this.stuck = { from: round(this.idleSince, 1), noticed: round(S.t, 1), step: this.step.n, stage: this.stage ? this.stage.n : null, reason, tried: [], triedNames: [], dead: 0, resolved: null };
      (this.log.stuck = this.log.stuck || []).push(this.stuck);
      const shot = await this.shot('I was stuck here', { kind: 'stuck', force: true });
      this.stuck.shot = shot ? shot.n : null;
      this.note('stuck', { what: `stuck: ${reason} (I had waited ${Math.round(waited)} seconds)`, reason, waited: round(waited, 1), shot: this.stuck.shot });
      this.stuck.markers = { step: this.step.n, stage: this.stage ? this.stage.n : null, title: this.step.title, window: this.windowNow };
    }
    const k = this.stuck;
    // did the lesson move on since: another step, another task, another window? (a step that merely plays again does not count)
    if (this.settleStuck(S)) return;
    const giveUp = this.persona.patience.giveUp,
      blocked = !!(this.stage && this.stage.blocked);
    // giving up: the task is blocked, or six controls tried, or stuck for the fifth time, or (impatient personas) too
    // long since getting stuck
    if (blocked || k.tried.length >= 6 || (this.log.stuck || []).length > 4 || (giveUp && S.t - k.noticed > (this.fast ? Math.min(giveUp, 20) : giveUp)) || (this.fast && S.t - k.noticed > 30)) {
      k.gaveUp = true;
      this.log.meta.gaveUp = { t: round(S.t, 1), step: this.step.n, reason, blocked: blocked || undefined };
      this.note('gave-up', { what: `I gave up: ${reason}; I had tried ${k.tried.length ? k.tried.map(q).join(', ') : blocked ? 'every way the page names' : 'nothing'}` });
      this.finished = true;
      return;
    }
    // try the most noticeable control not tried yet (never a link that leaves the lesson: those are not within reach;
    // and in a task of “Your turn” not the questions, which have nothing to do with the task)
    const pool = S.reach
      .filter((c) => c.name && !k.triedNames.includes(c.name) && c.kind !== 'select' && c.kind !== 'slider' && !/^close/i.test(c.name) && !(this.stage && this.stage.doneAt == null && isQuestion(c)))
      .sort((a, b) => (RESTART_RE.test(a.name) ? 1 : 0) - (RESTART_RE.test(b.name) ? 1 : 0) || (b.filled ? 1 : 0) - (a.filled ? 1 : 0) || b.prominence - a.prominence);
    const c = pool[0];
    if (!c) {
      k.tried.push('(no control left to try)');
      return;
    }
    k.tried.push(label(c));
    k.triedNames.push(c.name);
    const a = await this.use(c, `I was stuck (${reason}), so I tried the most noticeable control I had not tried yet`);
    if (a.dead) k.dead++;
    if (this.stage) this.stage.wrong++;
    await this.idle(this.fast ? 0.8 : 2.5);
  },
});

module.exports = { Participant };
