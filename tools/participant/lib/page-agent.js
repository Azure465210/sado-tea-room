// The part of the simulated participant that runs inside the page (installed with addInitScript, before the page's own
// scripts). It only OBSERVES, at the level of the browser's own interfaces, so it works on any build of the lesson:
//   - what is on screen: visible, uncovered text and controls, worked out from the DOM and the layout (bounding boxes,
//     computed style, elementsFromPoint), and every change of visible text with the time it happened;
//   - what is played: HTMLAudio elements, Web Audio buffer sources and speechSynthesis utterances, with start, end and
//     whether a line was cut off; the bytes of each recorded clip; and (for Web Audio) the signal that reaches the output;
//   - how the page is drawn: frames per second, and the camera matrices three.js hands to WebGL (ground truth only).
// Two things are emulated, because the test machine lacks them, and both are reported in the log:
//   - a display that keeps up: headless Chromium draws the 3D room in software at a few frames per second, and the lesson
//     advances at most 0.05 s per drawn frame, so it would run at a third of its speed. The pacer runs the page's own
//     animation callback often enough for the lesson clock to keep real time; on those extra runs drawing to the screen is
//     skipped (render targets are still drawn). It calls nothing but the callback the page gave to requestAnimationFrame.
//   - a browser voice: headless Chromium has no speech voices. When asked to, a stand-in speechSynthesis speaks silently
//     for as long as a real voice would need (a nominal rate), so the timing of browser-voice narration is plausible.
// It never changes the page's elements and never calls a function of the page to act or to decide. The one exception is
// truth(): where the page has the debug hook window.__sado, three of its read-outs are called (teacher(), dbg(), body())
// and the world matrices of the scene are brought up to date, to log where the hands and utensils are. Those values go
// into the log only.
module.exports = function pageAgent(cfg) {
  if (window.top !== window || window.__vp) return;
  const VP = (window.__vp = { cfg });
  const now = () => Date.now();
  const realNow = performance.now.bind(performance); // the page may be given a frame clock instead (see the pacer)

  // ------------------------------------------------------------------ frames: pacer, statistics, camera matrices
  // F.clock: seconds of animation time the page has been given, against F.real seconds of wall time since the first frame
  const F = (VP.frames = { drawn: 0, logic: 0, since: now(), jsMs: 0, clock: 0, real: 0, maxGapMs: 0, pacer: cfg.pacerHz > 0 });
  let logicOnly = false;
  {
    const realRAF = window.requestAnimationFrame.bind(window);
    let queue = new Map(),
      ids = 0,
      realPending = false,
      lastRun = 0, // real time of the last run
      lastDraw = 0,
      first = 0,
      virt = 0, // the frame clock the page sees through performance.now()
      debt = 0, // real time not yet given to the page, because one run may not advance the clock by more than STEP
      wantDraw = false,
      drawWaiters = [],
      afterDraw = false,
      block = 0; // ms the page stood still after a drawn frame (running average)
    const STEP = 45; // ms: just under the 50 ms the lesson accepts per frame
    const pacing = cfg.pacerHz > 0,
      period = pacing ? 1000 / cfg.pacerHz : 0,
      drawPeriod = pacing && cfg.drawHz > 0 ? 1000 / cfg.drawHz : 0;
    if (pacing) {
      // The page's animation clock: it stands still during a run and moves forward by at most STEP from one run to the next.
      // Time that could not be given at once (a slow drawn frame blocked the page) is given by the next runs, so over any
      // few seconds the clock keeps wall-clock time, like on a device that draws 20 or more frames a second.
      virt = realNow();
      try {
        Object.defineProperty(performance, 'now', { configurable: true, value: () => virt });
      } catch (e) {}
    }
    const run = (drawn) => {
      const t = realNow();
      if (!first) first = lastRun = t;
      const gap = t - lastRun;
      if (gap > F.maxGapMs) F.maxGapMs = Math.round(gap);
      if (afterDraw) {
        block = block ? block * 0.7 + gap * 0.3 : gap;
        F.drawBlockMs = Math.round(block);
        afterDraw = false;
      }
      let ts = t;
      if (pacing) {
        debt += gap;
        const give = Math.min(debt, STEP);
        debt = Math.min(debt - give, 4000);
        virt += give;
        F.clock += give / 1000;
        ts = virt;
      } else F.clock += Math.min(gap, 50) / 1000;
      F.real = (t - first) / 1000;
      lastRun = t;
      const cbs = queue;
      queue = new Map();
      logicOnly = !drawn;
      for (const cb of cbs.values()) {
        try {
          cb(ts);
        } catch (e) {
          setTimeout(() => {
            throw e;
          });
        }
      }
      logicOnly = false;
      F.jsMs += realNow() - t;
      lastRun = realNow();
      if (pacing) debt += lastRun - t;
      if (drawn) {
        F.drawn++;
        lastDraw = t;
        afterDraw = true;
        wantDraw = false;
        const w = drawWaiters;
        drawWaiters = [];
        // resolved one frame later, when the browser has shown the picture
        realRAF(() => w.forEach((f) => f()));
      } else F.logic++;
    };
    const askReal = () => {
      if (realPending) return;
      realPending = true;
      realRAF(() => {
        realPending = false;
        if (!queue.size) return;
        const t = realNow();
        // the picture is drawn a few times a second (drawing is what is slow here); every other run only moves the lesson on
        // (less often still when one drawn frame holds the page up for long, so that drawing takes at most a quarter of the time)
        run(!pacing || wantDraw || !drawPeriod || t - lastDraw >= Math.min(2000, Math.max(drawPeriod, block * 4)));
        if (queue.size) askReal();
      });
    };
    window.requestAnimationFrame = (cb) => {
      const id = ++ids;
      queue.set(id, cb);
      askReal();
      return id;
    };
    window.cancelAnimationFrame = (id) => {
      queue.delete(id);
    };
    if (pacing) {
      setInterval(() => {
        if (!queue.size || document.visibilityState === 'hidden') return;
        const t0 = realNow();
        // runs without drawing: one when a period has passed, more while the clock is behind (at most 60 ms of work per tick)
        for (let k = 0; k < 10 && queue.size; k++) {
          const t = realNow();
          if (k && t - t0 > 60) break;
          if (t - lastRun >= period - 1 || debt + (t - lastRun) > STEP) run(false);
          else break;
        }
      }, 8);
    }
    // ask for a freshly drawn picture (before a screenshot); resolves when it is on screen
    VP.drawNow = () =>
      new Promise((resolve) => {
        if (!pacing) return realRAF(() => realRAF(() => resolve(true)));
        wantDraw = true;
        drawWaiters.push(() => resolve(true));
        askReal();
        setTimeout(() => resolve(false), 1500);
      });
    // WebGL: skip drawing to the screen on the pacer's extra runs; remember the main camera's matrices
    for (const GL of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
      if (!GL) continue;
      const P = GL.prototype;
      const bind = P.bindFramebuffer;
      P.bindFramebuffer = function (target, fb) {
        if (target === 0x8d40 || target === 0x8ca9) this.__vpFB = fb || null; // FRAMEBUFFER, DRAW_FRAMEBUFFER
        return bind.apply(this, arguments);
      };
      for (const name of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements', 'clear']) {
        const real = P[name];
        if (!real) continue;
        P[name] = function () {
          if (logicOnly && !this.__vpFB) return;
          return real.apply(this, arguments);
        };
      }
      const loc = P.getUniformLocation;
      P.getUniformLocation = function (program, name) {
        const l = loc.apply(this, arguments);
        if (l && (name === 'projectionMatrix' || name === 'viewMatrix')) {
          try {
            l.__vpName = name;
          } catch (e) {}
        }
        return l;
      };
      const m4 = P.uniformMatrix4fv;
      P.uniformMatrix4fv = function (l, transpose, v) {
        try {
          if (l && l.__vpName && !this.__vpFB && v && v.length >= 16) {
            const c = this.canvas;
            if (l.__vpName === 'projectionMatrix') {
              c.__vpPersp = v[11] === -1; // a perspective lens (not the flat overlay pass)
              if (c.__vpPersp) c.__vpP = Array.prototype.slice.call(v, 0, 16);
            } else if (c.__vpPersp) c.__vpV = Array.prototype.slice.call(v, 0, 16);
          }
        } catch (e) {}
        return m4.apply(this, arguments);
      };
    }
  }

  // ------------------------------------------------------------------ what is played
  const A = (VP.audio = { lines: [], n: 0, clips: new Map(), clipN: 0, sent: new Set(), captures: [], contexts: 0, mediaElements: 0, tap: 'none', ctxState: null, emulatedVoice: !!cfg.emulateSpeech });
  const bufClip = new WeakMap();
  function hashBytes(u8) {
    let h = 2166136261 >>> 0;
    const step = Math.max(1, Math.floor(u8.length / 4096));
    for (let i = 0; i < u8.length; i += step) h = Math.imul(h ^ u8[i], 16777619) >>> 0;
    return u8.length + ':' + h.toString(16);
  }
  function registerBytes(u8, mime) {
    const key = hashBytes(u8);
    let c = A.clips.get(key);
    if (!c) {
      c = { id: 'clip' + ++A.clipN, key, bytes: u8, mime: mime || '' };
      A.clips.set(key, c);
    }
    return c.id;
  }
  function clipOfSrc(src) {
    try {
      const m = /^data:([^;,]+)[^,]*;base64,/.exec(src.slice(0, 80));
      if (!m) return null;
      const bin = atob(src.slice(src.indexOf(',') + 1)),
        u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      return registerBytes(u8, m[1]);
    } catch (e) {
      return null;
    }
  }
  const touch = (rec) => (rec.rev = (rec.rev || 0) + 1);
  // --- HTMLAudio / HTMLMediaElement
  {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      try {
        const el = this,
          src = el.currentSrc || el.src || '';
        if (!el.__vpSeen) {
          el.__vpSeen = true;
          A.mediaElements++;
        }
        const rec = { id: ++A.n, api: 'media-element', narration: !el.loop, requested: now(), start: null, end: null, full: null, cut: false, how: null, clip: el.loop ? null : clipOfSrc(src), volume: el.muted ? 0 : el.volume, rev: 1 };
        A.lines.push(rec);
        const fin = (how) => {
          if (rec.end != null) return;
          rec.end = now();
          rec.how = how;
          rec.played = el.currentTime;
          if (isFinite(el.duration)) rec.full = el.duration;
          rec.cut = how !== 'ended' && rec.start != null && rec.full != null && el.currentTime < rec.full - 0.2;
          touch(rec);
        };
        el.addEventListener(
          'playing',
          () => {
            if (rec.start == null) {
              rec.start = now();
              rec.volume = el.muted ? 0 : el.volume;
              if (isFinite(el.duration)) rec.full = el.duration;
              touch(rec);
            }
          },
          { once: true }
        );
        el.addEventListener('ended', () => fin('ended'), { once: true });
        el.addEventListener('pause', () => fin(el.ended || (isFinite(el.duration) && el.currentTime >= el.duration - 0.2) ? 'ended' : 'stopped'), { once: true });
        el.addEventListener('error', () => fin('error'), { once: true });
        el.addEventListener('emptied', () => fin('stopped'), { once: true });
        const p = play.apply(this, arguments);
        if (p && p.catch)
          p.catch((e) => {
            if (rec.start == null && rec.end == null) {
              rec.end = now();
              rec.how = 'refused: ' + ((e && e.name) || 'error');
              touch(rec);
            }
          });
        return p;
      } catch (e) {
        return play.apply(this, arguments);
      }
    };
  }
  // --- Web Audio: buffer sources, the clips they were decoded from, and the signal at the output
  const loud = []; // chunks of the output signal that are not silence: { at (ms), rate, data: Float32Array }
  {
    const BAC = window.BaseAudioContext;
    if (BAC) {
      const decode = BAC.prototype.decodeAudioData;
      BAC.prototype.decodeAudioData = function (buf, ok, err) {
        let id = null;
        try {
          id = registerBytes(new Uint8Array(buf.slice(0)), '');
        } catch (e) {}
        const tag = (ab) => {
          try {
            if (id && ab) bufClip.set(ab, id);
          } catch (e) {}
        };
        const p = decode.call(
          this,
          buf,
          (ab) => {
            tag(ab);
            if (ok) ok(ab);
          },
          err
        );
        if (p && p.then) p.then(tag, () => {});
        return p;
      };
      const BS = window.AudioBufferSourceNode.prototype,
        start = BS.start,
        stop = BS.stop;
      BS.start = function (when) {
        try {
          const b = this.buffer,
            ctx = this.context,
            dur = b ? b.duration : 0,
            ahead = Math.max(0, (when || 0) - ctx.currentTime);
          const rec = { id: ++A.n, api: 'web-audio', narration: !this.loop && dur >= 0.25, requested: now(), start: now() + ahead * 1000, end: null, full: dur, cut: false, how: null, clip: b ? bufClip.get(b) || null : null, output: ctx.state, rev: 1 };
          this.__vpRec = rec;
          A.lines.push(rec);
          this.addEventListener('ended', () => {
            if (rec.end != null) return;
            rec.end = now();
            rec.played = Math.max(0, (rec.end - rec.start) / 1000);
            rec.cut = rec.played < dur - 0.2;
            rec.how = rec.cut ? 'stopped' : 'ended';
            touch(rec);
            if (rec.narration) setTimeout(() => capture(rec), 350);
          });
        } catch (e) {}
        return start.apply(this, arguments);
      };
      BS.stop = function () {
        try {
          if (this.__vpRec) this.__vpRec.stopAsked = now();
        } catch (e) {}
        return stop.apply(this, arguments);
      };
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC && cfg.tapAudio !== false) {
      // every context gets a unity-gain bus in front of its destination; a tap on the bus reports the non-silent signal
      const TAP = `class VpTap extends AudioWorkletProcessor {
        constructor() { super(); this.buf = new Float32Array(2048); this.w = 0; this.peak = 0; this.tail = 0; this.f0 = 0; }
        process(inputs) {
          const c = inputs[0] && inputs[0][0];
          if (this.w === 0) this.f0 = currentFrame;
          for (let i = 0; i < 128; i++) { const v = c ? c[i] : 0; this.buf[this.w++] = v; const a = v < 0 ? -v : v; if (a > this.peak) this.peak = a; }
          if (this.w >= this.buf.length) {
            if (this.peak > 2e-4 || this.tail > 0) { this.port.postMessage({ frame: this.f0, data: this.buf.slice(0) }); this.tail = this.peak > 2e-4 ? 3 : this.tail - 1; }
            this.w = 0; this.peak = 0;
          }
          return true;
        }
      }
      registerProcessor('vp-tap', VpTap);`;
      const realDestination = Object.getOwnPropertyDescriptor(BAC.prototype, 'destination').get;
      const Wrapped = class extends AC {
        constructor(...a) {
          super(...a);
          A.contexts++;
          const ctx = this;
          try {
            const dest = realDestination.call(this),
              bus = this.createGain();
            bus.connect(dest);
            this.__vpBus = bus;
            const onChunk = (frame, data) => {
              // the chunk's place on the wall clock, from the audio clock
              const at = now() - (ctx.currentTime - frame / ctx.sampleRate) * 1000;
              loud.push({ at, rate: ctx.sampleRate, data });
              while (loud.length > 1500) loud.shift();
            };
            const viaScript = () => {
              const sp = ctx.createScriptProcessor(2048, 1, 1),
                mute = ctx.createGain();
              mute.gain.value = 0;
              let frames = 0,
                tail = 0;
              sp.onaudioprocess = (e) => {
                const d = e.inputBuffer.getChannelData(0);
                let peak = 0;
                for (let i = 0; i < d.length; i++) {
                  const v = d[i] < 0 ? -d[i] : d[i];
                  if (v > peak) peak = v;
                }
                if (peak > 2e-4 || tail > 0) {
                  onChunk(Math.round(e.playbackTime * ctx.sampleRate), d.slice(0));
                  tail = peak > 2e-4 ? 3 : tail - 1;
                }
                frames += d.length;
              };
              bus.connect(sp);
              sp.connect(mute);
              mute.connect(dest);
              A.tap = 'script-processor';
            };
            if (this.audioWorklet && this.audioWorklet.addModule) {
              this.audioWorklet
                .addModule('data:text/javascript;charset=utf-8,' + encodeURIComponent(TAP))
                .then(() => {
                  const tap = new AudioWorkletNode(ctx, 'vp-tap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit' }),
                    mute = ctx.createGain();
                  mute.gain.value = 0;
                  bus.connect(tap);
                  tap.connect(mute);
                  mute.connect(dest);
                  tap.port.onmessage = (e) => onChunk(e.data.frame, e.data.data);
                  A.tap = 'audio-worklet';
                })
                .catch(() => {
                  try {
                    viaScript();
                  } catch (e) {}
                });
            } else viaScript();
            this.addEventListener('statechange', () => (A.ctxState = ctx.state));
            A.ctxState = ctx.state;
          } catch (e) {}
        }
        get destination() {
          return this.__vpBus || realDestination.call(this);
        }
      };
      window.AudioContext = Wrapped;
      if (window.webkitAudioContext) window.webkitAudioContext = Wrapped;
    }
  }
  // the output signal during one narration line, as 16-bit mono PCM (base64), with the time of its first audible sample
  function capture(rec) {
    try {
      if (A.tap === 'none') return;
      const from = rec.start - 80,
        to = rec.end + 300,
        mine = loud.filter((c) => c.at + (c.data.length / c.rate) * 1000 >= from && c.at <= to);
      if (!mine.length) {
        A.captures.push({ line: rec.id, silent: true });
        return;
      }
      const rate = mine[0].rate,
        t0 = mine[0].at,
        total = Math.round(((mine[mine.length - 1].at - t0) / 1000) * rate) + mine[mine.length - 1].data.length,
        pcm = new Int16Array(Math.min(total, rate * 40));
      let first = null;
      for (const c of mine) {
        const off = Math.round(((c.at - t0) / 1000) * rate);
        for (let i = 0; i < c.data.length && off + i < pcm.length; i++) {
          const v = c.data[i];
          if (first == null && (v > 0.0032 || v < -0.0032)) first = c.at + (i / rate) * 1000; // −50 dBFS
          pcm[off + i] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
        }
      }
      const u8 = new Uint8Array(pcm.buffer);
      let bin = '';
      for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
      A.captures.push({ line: rec.id, rate, firstSound: first, b64: btoa(bin) });
    } catch (e) {
      A.captures.push({ line: rec.id, error: String(e) });
    }
  }
  // --- the browser's own voice (speechSynthesis)
  if ('speechSynthesis' in window && 'SpeechSynthesisUtterance' in window) {
    const synth = window.speechSynthesis;
    const note = (u) => {
      const rec = { id: ++A.n, api: 'speech-synthesis', narration: true, requested: now(), start: null, end: null, full: null, cut: false, how: null, text: String(u.text || ''), lang: u.lang || '', rate: u.rate, voice: (u.voice && u.voice.name) || '', emulated: !!cfg.emulateSpeech, rev: 1 };
      A.lines.push(rec);
      u.addEventListener('start', () => {
        if (rec.start == null) rec.start = now();
        touch(rec);
      });
      u.addEventListener('end', () => {
        if (rec.end != null) return;
        rec.end = now();
        rec.how = 'ended';
        touch(rec);
      });
      u.addEventListener('error', (e) => {
        if (rec.end != null) return;
        rec.end = now();
        const why = (e && e.error) || 'unknown',
          stopped = /cancel|interrupt/i.test(why); // the page (or the next line) stopped it: not a failure of the voice
        rec.how = stopped ? 'stopped' : 'failed: ' + why;
        rec.cut = stopped && rec.start != null;
        rec.dropped = stopped && rec.start == null; // taken out of the queue before it was spoken
        rec.never = !stopped && rec.start == null;
        touch(rec);
      });
      return rec;
    };
    if (cfg.emulateSpeech) {
      const fake = (name, lang, dflt) => ({ name, lang, default: !!dflt, localService: true, voiceURI: name });
      const voices = (cfg.voices || ['en-GB', 'ja-JP']).map((l, i) => fake((/^ja/.test(l) ? 'Stand-in Japanese voice' : 'Stand-in English voice') + ' (' + l + ')', l, i === 0));
      // a real utterance refuses a voice object the browser did not make: keep the page's choice beside it
      const RealU = window.SpeechSynthesisUtterance;
      const U = class extends RealU {
        get voice() {
          return this.__vpVoice || null;
        }
        set voice(v) {
          this.__vpVoice = v || null;
        }
      };
      window.SpeechSynthesisUtterance = U;
      // nominal length of an utterance: English 170 words a minute, Japanese 7.5 morae a second, at rate 1
      const seconds = (u) => {
        const text = String(u.text || ''),
          rate = Math.max(0.3, Number(u.rate) || 1);
        const kana = (text.match(/[\u3040-\u30ff]/g) || []).length,
          kanji = (text.match(/[\u4e00-\u9fff]/g) || []).length,
          pauses = (text.match(/[。、．，.!?！？,;:]/g) || []).length;
        if (/^ja/i.test(u.lang || '') || kana + kanji > text.length * 0.3) return ((kana + kanji * 1.8) / 7.5 + pauses * 0.25) / rate + 0.1;
        const words = (text.match(/[A-Za-zÀ-ÿ0-9'’-]+/g) || []).length;
        return ((words / 170) * 60 + pauses * 0.18) / rate + 0.1;
      };
      const q = [];
      let cur = null;
      const fire = (u, type, extra) => {
        try {
          const E = type === 'error' ? window.SpeechSynthesisErrorEvent : window.SpeechSynthesisEvent;
          u.dispatchEvent(new E(type, Object.assign({ utterance: u, charIndex: 0, elapsedTime: 0, name: '' }, extra || {})));
        } catch (e) {
          try {
            const ev = new Event(type);
            if (extra) Object.assign(ev, extra);
            u.dispatchEvent(ev);
          } catch (e2) {}
        }
      };
      const next = () => {
        if (cur || !q.length) return;
        const u = q.shift();
        cur = { u, timer: 0 };
        const me = cur;
        // a browser voice needs a moment before the first sound
        me.timer = setTimeout(() => {
          fire(u, 'start');
          me.timer = setTimeout(() => {
            if (cur === me) cur = null;
            fire(u, 'end');
            next();
          }, seconds(u) * 1000);
        }, 120);
      };
      const define = (name, value) => {
        try {
          Object.defineProperty(synth, name, value);
        } catch (e) {}
      };
      define('getVoices', { configurable: true, value: () => voices.slice() });
      define('speak', {
        configurable: true,
        value: (u) => {
          const rec = note(u);
          rec.full = seconds(u);
          q.push(u);
          next();
        },
      });
      define('cancel', {
        configurable: true,
        value: () => {
          const pending = q.splice(0);
          if (cur) {
            clearTimeout(cur.timer);
            const u = cur.u;
            cur = null;
            fire(u, 'error', { error: 'interrupted' });
          }
          for (const u of pending) fire(u, 'error', { error: 'canceled' });
        },
      });
      define('pause', { configurable: true, value: () => {} });
      define('resume', { configurable: true, value: () => {} });
      define('speaking', { configurable: true, get: () => !!cur });
      define('pending', { configurable: true, get: () => q.length > 0 });
      define('paused', { configurable: true, get: () => false });
    } else {
      const speak = synth.speak.bind(synth);
      try {
        Object.defineProperty(synth, 'speak', {
          configurable: true,
          value: (u) => {
            try {
              note(u);
            } catch (e) {}
            return speak(u);
          },
        });
      } catch (e) {}
    }
  }
  const speakingNow = () => {
    const t = now();
    return A.lines.some((l) => l.narration && l.start != null && l.start <= t && l.end == null);
  };

  // ------------------------------------------------------------------ what is on screen
  const ids = new WeakMap(),
    byKey = new Map(); // key -> element (weakly), so that one control can be measured again just before it is pressed
  let idN = 0;
  const key = (el) => {
    let k = ids.get(el);
    if (!k) {
      ids.set(el, (k = 'e' + ++idN));
      try {
        byKey.set(k, new WeakRef(el));
      } catch (e) {}
    }
    return k;
  };
  const elOf = (k) => {
    const r = byKey.get(k),
      el = r && r.deref();
    return el && el.isConnected ? el : null;
  };
  const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  const rectOf = (r) => ({ x: Math.round(r.left * 10) / 10, y: Math.round(r.top * 10) / 10, width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10 });
  const rgba = (s) => {
    const m = /rgba?\(([^)]+)\)/.exec(s || '');
    if (!m) return [0, 0, 0, 0];
    const p = m[1].split(/[,/ ]+/).filter(Boolean).map(Number);
    return [p[0] || 0, p[1] || 0, p[2] || 0, p.length > 3 ? p[3] : 1];
  };
  function opacityOf(el) {
    let o = 1;
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
      const v = parseFloat(getComputedStyle(e).opacity);
      if (!isNaN(v)) o *= v;
      if (o < 0.02) break;
    }
    return o;
  }
  // does an element draw something of its own at a point (a background, a picture, a border box with text)?
  function paints(el) {
    if (el === document.documentElement || el === document.body) return false;
    const tag = el.tagName;
    if (/^(CANVAS|IMG|SVG|VIDEO|INPUT|SELECT|TEXTAREA|BUTTON|IFRAME)$/i.test(tag)) return true;
    const cs = getComputedStyle(el);
    if (rgba(cs.backgroundColor)[3] > 0.04) return true;
    if (cs.backgroundImage && cs.backgroundImage !== 'none') return true;
    for (const n of el.childNodes) if (n.nodeType === 3 && n.nodeValue.trim()) return true;
    return false;
  }
  function topAt(x, y) {
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return null;
    const list = document.elementsFromPoint(x, y);
    for (const el of list) if (paints(el)) return el;
    return list[0] || null;
  }
  // what covers the 3D picture at a point: like topAt, but words that merely lie on the picture (text with no background of
  // its own) do not hide it; the eye sees the picture through them
  function solidAt(x, y) {
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return null;
    for (const el of document.elementsFromPoint(x, y)) {
      if (el === document.documentElement || el === document.body) continue;
      if (/^(CANVAS|IMG|SVG|VIDEO|INPUT|SELECT|TEXTAREA|BUTTON|IFRAME)$/i.test(el.tagName)) return el;
      const cs = getComputedStyle(el);
      if (rgba(cs.backgroundColor)[3] > 0.04 || (cs.backgroundImage && cs.backgroundImage !== 'none')) return el;
    }
    return null;
  }
  const related = (top, el) => !!top && (top === el || el.contains(top) || top.contains(el));
  // a short description of an element in the learner's words: the words that can be read on it, never an id; its
  // name for screen readers only where it shows no words at all (and then it is said to be that)
  function describe(el) {
    if (!el) return 'nothing';
    if (el.tagName === 'CANVAS') {
      const r = el.getBoundingClientRect();
      if (r.width > innerWidth * 0.5 && r.height > innerHeight * 0.4) return 'the 3D picture';
    }
    let e = el;
    for (let i = 0; i < 4 && e && e !== document.body; i++, e = e.parentElement) {
      const txt = clean(e.innerText || '');
      if (txt) return 'the panel that reads “' + txt.slice(0, 40) + (txt.length > 40 ? '…' : '') + '”';
      const lab = e.getAttribute && (e.getAttribute('aria-label') || '');
      if (lab) return 'a layer without words (its name for screen readers is “' + clean(lab).slice(0, 40) + '”)';
    }
    return 'an unlabelled layer';
  }
  function regionOf(el) {
    for (let e = el.parentElement; e && e !== document.body; e = e.parentElement) {
      const role = e.getAttribute('role') || '',
        lab = e.getAttribute('aria-label'),
        lb = e.getAttribute('aria-labelledby');
      const dialog = role === 'dialog' || role === 'alertdialog' || e.tagName === 'DIALOG';
      if (lab || lb || dialog) {
        // the name a learner sees: the heading it is labelled by, or its own first heading; else its (unseen) label
        let name = lb ? clean(lb.split(/\s+/).map((i) => (document.getElementById(i) || {}).innerText || '').join(' ')) : '';
        if (!name) {
          const h = e.querySelector('h1,h2,h3');
          name = h && h.getBoundingClientRect().height > 0 ? clean(h.innerText) : '';
        }
        if (!name) name = clean(lab);
        return { key: key(e), name: name.slice(0, 80), dialog, modal: e.getAttribute('aria-modal') === 'true' };
      }
    }
    return null;
  }
  // the top-level panel an element belongs to (a child of <body>): tells a window in front from a neighbour that overlaps
  function rootOf(el) {
    let e = el;
    while (e && e.parentElement && e.parentElement !== document.body) e = e.parentElement;
    return e ? key(e) : '';
  }
  // the heading that stands over an element inside its panel ("Key poses", "Jump to a step")
  function groupOf(el) {
    for (let e = el; e && e !== document.body; e = e.parentElement) {
      for (let s = e.previousElementSibling; s; s = s.previousElementSibling) {
        if (/^H[1-6]$/.test(s.tagName)) return clean(s.innerText).slice(0, 60);
      }
      if (e.getAttribute('role') === 'dialog' || /^(SECTION|ASIDE|DIALOG)$/.test(e.tagName)) break;
    }
    return '';
  }
  function visibleBox(el) {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return null;
    const cs = getComputedStyle(el);
    if (cs.visibility !== 'visible' || cs.display === 'none') return null;
    if (r.width <= 2 && r.height <= 2) return null; // visually hidden (screen-reader only)
    if (cs.clip && /rect\(0(px)?[, ]+0(px)?[, ]+0(px)?[, ]+0(px)?\)/.test(cs.clip)) return null;
    if (opacityOf(el) < 0.1) return null;
    return { r, cs };
  }
  const CONTROL_SEL =
    'button, a[href], input:not([type=hidden]), select, textarea, summary, [role=button], [role=radio], [role=checkbox], [role=switch], [role=tab], [role=link], [role=slider], [role=option], [role=menuitem], [tabindex]:not([tabindex="-1"])';
  function controlName(el) {
    let n = el.getAttribute('aria-label') || '';
    if (!n) {
      const lb = el.getAttribute('aria-labelledby');
      if (lb) n = lb.split(/\s+/).map((i) => (document.getElementById(i) || {}).innerText || '').join(' ');
    }
    if (!n && el.labels && el.labels.length) n = Array.from(el.labels, (l) => l.innerText).join(' ');
    if (!n && /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) {
      const l = el.closest('label');
      if (l) n = l.innerText;
    }
    if (!n && el.tagName !== 'SELECT') n = el.innerText || '';
    if (!n) n = el.getAttribute('title') || el.getAttribute('alt') || el.getAttribute('placeholder') || '';
    if (!n && el.tagName === 'INPUT' && /^(button|submit|reset)$/.test(el.type)) n = el.value;
    return clean(n).slice(0, 140);
  }
  // the words a sighted learner sees on a control (its own text, or the text of the label it sits in); '' for a picture
  function shownLabel(el) {
    let t = '';
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) {
      const l = el.closest('label') || (el.labels && el.labels[0]);
      if (l) t = l.innerText || '';
      if (!t && el.tagName === 'INPUT' && /^(button|submit|reset)$/.test(el.type)) t = el.value;
      if (el.tagName === 'SELECT' && t) for (const o of el.options) t = t.replace(o.textContent, ' ');
    } else t = el.innerText || '';
    return clean(t).slice(0, 140);
  }
  // does following this link leave the lesson: another site, or a new tab?
  function leavesBy(el) {
    if (el.tagName !== 'A' || !el.getAttribute('href')) return undefined;
    const why = [];
    try {
      const u = new URL(el.href, location.href);
      if (/^https?:$/.test(u.protocol) && u.host !== location.host) why.push('it goes to another site (' + u.host + ')');
      else if (/^(mailto|tel):$/.test(u.protocol)) why.push('it opens another program');
    } catch (e) {}
    if (/^_blank$/i.test(el.getAttribute('target') || '')) why.push('it opens a new tab');
    return why.length ? why.join(' and ') : undefined;
  }
  function controlKind(el) {
    const role = el.getAttribute('role'),
      tag = el.tagName;
    if (role && role !== 'presentation' && role !== 'none' && role !== 'listitem' && role !== 'group') return role;
    if (tag === 'INPUT') return el.type === 'radio' ? 'radio' : el.type === 'checkbox' ? 'checkbox' : el.type === 'range' ? 'slider' : /^(button|submit|reset)$/.test(el.type) ? 'button' : 'textbox';
    if (tag === 'SELECT') return 'select';
    if (tag === 'A') return 'link';
    if (tag === 'SUMMARY') return 'disclosure';
    if (tag === 'TEXTAREA') return 'textbox';
    return 'button';
  }
  // the box an element scrolls in, when it has one that can scroll (a tall window, a strip of pictures, the page itself)
  function scrollerOf(el) {
    for (let e = el.parentElement; e && e !== document.documentElement; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if ((/auto|scroll/.test(cs.overflowY) && e.scrollHeight > e.clientHeight + 2) || (/auto|scroll/.test(cs.overflowX) && e.scrollWidth > e.clientWidth + 2)) {
        const r = e.getBoundingClientRect();
        return { left: Math.max(0, r.left), top: Math.max(0, r.top), right: Math.min(innerWidth, r.right), bottom: Math.min(innerHeight, r.bottom) };
      }
    }
    const d = document.scrollingElement;
    if (d && (d.scrollHeight > innerHeight + 2 || d.scrollWidth > innerWidth + 2)) return { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    return null;
  }
  // how an element and what is inside and around it is drawn, as one short string: when this differs between the focused
  // and the unfocused state, focus can be seen (an outline, a ring drawn by a child, a change of background)
  function lookSig(el) {
    const nodes = [el];
    for (let e = el.parentElement, i = 0; e && i < 3 && e !== document.body; e = e.parentElement, i++) nodes.push(e);
    const inside = el.querySelectorAll('*');
    for (let i = 0; i < inside.length && i < 24; i++) nodes.push(inside[i]);
    let h = 2166136261 >>> 0;
    for (const n of nodes) {
      const cs = getComputedStyle(n),
        str = [cs.outlineStyle, cs.outlineStyle === 'none' ? 0 : cs.outlineWidth, cs.outlineColor, cs.boxShadow, cs.backgroundColor, cs.borderTopColor, cs.borderTopWidth, cs.filter, cs.opacity, cs.color, cs.textDecorationLine].join('|');
      for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619) >>> 0;
    }
    return h.toString(36);
  }
  function controlInfo(el) {
    // a visually hidden input (a radio inside a card) is shown and clicked through its label or card
    let box = visibleBox(el),
      shown = el;
    if (!box && /^(INPUT)$/.test(el.tagName)) {
      const lab = el.closest('label') || (el.labels && el.labels[0]);
      if (lab) {
        box = visibleBox(lab);
        shown = lab;
      }
    }
    if (!box) return null;
    const { r, cs } = box;
    const bg = rgba(cs.backgroundColor),
      max = Math.max(bg[0], bg[1], bg[2]),
      min = Math.min(bg[0], bg[1], bg[2]),
      filled = bg[3] > 0.5 && max - min > 40,
      disabled = !!(el.disabled || el.getAttribute('aria-disabled') === 'true' || el.closest('[inert]') || (el.closest('fieldset[disabled]') && true));
    // what a finger can use: a tick box or radio button together with the label it sits in
    let tap = r;
    if (shown === el && el.tagName === 'INPUT' && /^(checkbox|radio)$/.test(el.type)) {
      const lab = el.closest('label') || (el.labels && el.labels[0]),
        lb = lab && visibleBox(lab);
      if (lb) {
        const a = lb.r;
        tap = { left: Math.min(r.left, a.left), top: Math.min(r.top, a.top), right: Math.max(r.right, a.right), bottom: Math.max(r.bottom, a.bottom) };
        tap.width = tap.right - tap.left;
        tap.height = tap.bottom - tap.top;
      }
    }
    const out = {
      key: key(el),
      name: controlName(el),
      shown: shownLabel(el),
      kind: controlKind(el),
      rect: rectOf(r),
      tap: tap === r ? undefined : { width: Math.round(tap.width * 10) / 10, height: Math.round(tap.height * 10) / 10 },
      leaves: leavesBy(el),
      // a button that says it opens or closes something else (a panel, a menu, a window) rather than doing a task
      opens: el.getAttribute('aria-expanded') != null || !!el.getAttribute('aria-haspopup') || !!el.getAttribute('aria-controls') || undefined,
      popup: el.getAttribute('aria-haspopup') || undefined,
      hit: 'ok',
      disabled,
      fontPx: parseFloat(cs.fontSize),
      filled,
      bg: [Math.round(bg[0]), Math.round(bg[1]), Math.round(bg[2]), Math.round(bg[3] * 100) / 100],
      animated: cs.animationName && cs.animationName !== 'none',
      prominence: Math.round(r.width * r.height * (filled ? 2 : 1) * (cs.animationName && cs.animationName !== 'none' ? 1.5 : 1)),
      region: regionOf(el),
      inDialog: !!el.closest('[role=dialog], [role=alertdialog], dialog, [aria-modal=true]'),
      group: groupOf(shown),
      root: rootOf(el),
      focused: document.activeElement === el,
    };
    if (cfg.focusMarks) out.sig = lookSig(el);
    const pressed = el.getAttribute('aria-pressed'),
      checked = el.getAttribute('aria-checked'),
      expanded = el.getAttribute('aria-expanded');
    if (pressed != null) out.pressed = pressed === 'true';
    if (checked != null) out.checked = checked === 'true';
    else if (el.tagName === 'INPUT' && (el.type === 'radio' || el.type === 'checkbox')) out.checked = el.checked;
    if (expanded != null) out.expanded = expanded === 'true';
    if (el.getAttribute('aria-current')) out.current = true;
    if (el.tagName === 'SELECT') {
      out.options = Array.from(el.options, (o) => clean(o.textContent));
      out.index = el.selectedIndex;
      out.value = out.options[el.selectedIndex] || '';
    } else if (el.tagName === 'INPUT' && el.type === 'range') {
      out.value = el.getAttribute('aria-valuetext') || el.value;
    } else if (el.tagName === 'SUMMARY') out.expanded = !!(el.parentElement && el.parentElement.open);
    // out of view: outside the screen, or scrolled out of the box it lives in. It can be reached by scrolling when
    // that box scrolls (scroll.dy: how far, to bring it to the middle of the box)
    const cx = r.left + r.width / 2,
      cy = r.top + r.height / 2,
      sc = scrollerOf(shown),
      onScreen = cx >= 0 && cy >= 0 && cx < innerWidth && cy < innerHeight,
      inBox = !sc || (cy > sc.top && cy < sc.bottom && cx > sc.left && cx < sc.right);
    if (!onScreen || !inBox) {
      out.hit = sc ? 'scrolled-out' : 'offscreen';
      if (sc) out.scroll = { x: Math.round((sc.left + sc.right) / 2), y: Math.round((sc.top + sc.bottom) / 2), dy: Math.round(cy - (sc.top + sc.bottom) / 2), dx: Math.round(cx - (sc.left + sc.right) / 2), height: Math.round(sc.bottom - sc.top), width: Math.round(sc.right - sc.left) };
      return out;
    }
    // five points of the part of the control that its box shows (a picture half scrolled out of a strip is not "covered")
    const vis = sc ? { left: Math.max(r.left, sc.left), top: Math.max(r.top, sc.top), right: Math.min(r.right, sc.right), bottom: Math.min(r.bottom, sc.bottom) } : r,
      vw = vis.right - vis.left,
      vh = vis.bottom - vis.top;
    const pts = [
      [0.5, 0.5],
      [0.25, 0.5],
      [0.75, 0.5],
      [0.5, 0.25],
      [0.5, 0.75],
    ].map(([fx, fy]) => [vis.left + vw * fx, vis.top + vh * fy]);
    // two questions at each point: can the learner SEE the control there (nothing drawn over it), and would a click or
    // tap there REACH it (an invisible layer can swallow the click)?
    let free = 0,
      reach = 0,
      cover = null,
      blocker = null,
      point = null,
      seenPoint = null;
    for (const [x, y] of pts) {
      const top = topAt(x, y),
        hitEl = x >= 0 && y >= 0 && x < innerWidth && y < innerHeight ? document.elementFromPoint(x, y) : null,
        sees = related(top, shown) || related(top, el),
        hits = !!hitEl && (related(hitEl, shown) || related(hitEl, el));
      if (sees) {
        free++;
        if (!seenPoint) seenPoint = [Math.round(x), Math.round(y)];
        if (hits) {
          reach++;
          if (!point) point = [Math.round(x), Math.round(y)];
        } else if (!blocker) blocker = hitEl;
      } else if (!cover) cover = top;
    }
    out.hit = free === pts.length ? 'ok' : free ? 'partly' : 'covered';
    out.point = point || seenPoint;
    if (free > 0 && reach === 0) out.blocked = blocker ? describe(blocker) : 'something';
    // what marks keyboard focus: compared between the focused and the unfocused state
    out.mark = [cs.outlineStyle, cs.outlineWidth, cs.outlineColor, cs.boxShadow, cs.borderColor, cs.backgroundColor].join('|');
    if (cover) {
      out.coveredBy = describe(cover);
      out.coverRoot = rootOf(cover);
    }
    return out;
  }
  const SKIP_TAGS = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|OPTION|TITLE|svg)$/i;
  const walkFilter = {
    acceptNode(n) {
      if (n.nodeType === 3) return NodeFilter.FILTER_ACCEPT;
      if (SKIP_TAGS.test(n.tagName)) return NodeFilter.FILTER_REJECT;
      // a closed panel: do not walk into it at all
      if (n.hidden && getComputedStyle(n).display === 'none') return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_SKIP;
    },
  };
  function textBlocks() {
    const blocks = new Set(),
      w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, walkFilter);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (!/\S/.test(n.nodeValue)) continue;
      let e = n.parentElement;
      if (!e) continue;
      while (e.parentElement && e !== document.body && getComputedStyle(e).display === 'inline') e = e.parentElement;
      blocks.add(e);
    }
    return blocks;
  }
  // the part of the screen in which an element can show: the screen itself, cut down by every ancestor that clips or scrolls
  let clipCache = null; // per sample: blocks with the same parent share one answer
  function clipOf(el) {
    const parent = el.parentElement;
    if (clipCache && clipCache.has(parent)) return clipCache.get(parent);
    const c = { left: 0, top: 0, right: innerWidth, bottom: innerHeight, box: null };
    if (clipCache) clipCache.set(parent, c);
    for (let e = el.parentElement; e && e !== document.documentElement; e = e.parentElement) {
      const cs = getComputedStyle(e),
        cx = cs.overflowX !== 'visible',
        cy = cs.overflowY !== 'visible';
      if (!cx && !cy) continue;
      const r = e.getBoundingClientRect();
      if (cx) (c.left = Math.max(c.left, r.left + e.clientLeft)), (c.right = Math.min(c.right, r.left + e.clientLeft + e.clientWidth));
      if (cy) {
        const top = r.top + e.clientTop,
          bottom = top + e.clientHeight;
        // the innermost box that cuts the text off below or above, and whether it scrolls
        if (!c.box && (bottom < c.bottom || top > c.top)) c.box = { el: e, scrolls: /auto|scroll/.test(cs.overflowY) && e.scrollHeight > e.clientHeight + 2, height: Math.round(e.clientHeight), left: r.left, right: r.right, top, bottom };
        c.top = Math.max(c.top, top);
        c.bottom = Math.min(c.bottom, bottom);
      }
    }
    return c;
  }
  // which words of a block lie inside its clip box: the words a learner can see, and how many lines are cut off
  function visibleWords(el, clip, xr) {
    const shown = [],
      hidden = new Set(),
      lines = new Set(),
      rg = document.createRange(),
      w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let hiddenWords = 0,
      below = 0;
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const re = /\S+/g;
      let m;
      if (xr && n.parentElement && n.parentElement.closest(CONTROL_SEL)) continue; // (a column is asked for: running text only)
      while ((m = re.exec(n.nodeValue))) {
        // (a long run of characters without spaces, as in Japanese, is taken in pieces of eight)
        for (let i = 0; i < m[0].length; i += 8) {
          const a = m.index + i,
            b = Math.min(m.index + m[0].length, a + 8);
          rg.setStart(n, a);
          rg.setEnd(n, b);
          const q = rg.getClientRects()[0];
          if (!q || q.height < 1) continue;
          if (xr && (q.right < xr[0] || q.left > xr[1])) continue; // only the column asked for
          const cy = q.top + q.height / 2,
            cx = q.left + Math.min(q.width / 2, 6),
            line = Math.round(q.top / 3);
          lines.add(line);
          // readable: all but the outer 15 % of the line's height is inside the box (a line cut through its letters is not)
          if (q.top + q.height * 0.15 >= clip.top - 0.5 && q.top + q.height * 0.85 <= clip.bottom + 0.5 && cx > clip.left - 1 && cx < clip.right + 1) shown.push(n.nodeValue.slice(a, b) + (b === m.index + m[0].length ? ' ' : ''));
          else {
            hiddenWords++;
            hidden.add(line);
            if (cy >= clip.top) below = Math.max(below, q.bottom - clip.bottom);
          }
        }
      }
    }
    return { text: clean(shown.join('')), hiddenWords, hiddenLines: hidden.size, lines: lines.size, below: Math.round(below) };
  }
  function textInfo(el) {
    const box = visibleBox(el);
    if (!box) return null;
    const { r, cs } = box;
    if (r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || r.top >= innerHeight) return null;
    let text = clean(el.innerText);
    if (!text) return null;
    // cut off above or below by a box that clips or scrolls: only the lines inside that box can be read
    let cut;
    const clip = clipOf(el);
    if (clip.box && (r.bottom > clip.bottom + 3 || r.top < clip.top - 3)) {
      const v = visibleWords(el, clip);
      if (v.hiddenWords > 0) {
        const b = clip.box;
        cut = { hiddenLines: v.hiddenLines, lines: v.lines, hiddenWords: v.hiddenWords, boxHeight: b.height, scrolls: b.scrolls, below: v.below, full: text.length, at: [Math.round((Math.max(0, b.left) + Math.min(innerWidth, b.right)) / 2), Math.round((Math.max(0, b.top) + Math.min(innerHeight, b.bottom)) / 2)], box: key(b.el) };
        text = v.text;
        if (!text) return null; // none of it is inside the box
      }
    }
    const y = r.top + Math.min(r.height / 2, 12),
      pts = [
        [r.left + r.width / 2, r.top + r.height / 2],
        [r.left + Math.min(10, r.width / 2), y],
        [r.right - Math.min(10, r.width / 2), y],
      ];
    let free = 0,
      cover = null;
    for (const [x, yy] of pts) {
      const top = topAt(x, yy);
      if (related(top, el)) free++;
      else if (!cover) cover = top;
    }
    const col = rgba(cs.color),
      ctl = el.closest(CONTROL_SEL),
      live = el.closest('[aria-live]:not([aria-live="off"]), [role=status], [role=alert], [role=log]');
    const out = {
      key: key(el),
      text,
      rect: rectOf(r),
      fontPx: Math.round(parseFloat(cs.fontSize) * 100) / 100,
      color: [col[0], col[1], col[2]],
      alpha: Math.round(col[3] * opacityOf(el) * 100) / 100,
      seen: free > 0,
      live: !!live,
      heading: /^H[1-6]$/.test(el.tagName) || el.getAttribute('role') === 'heading',
      lang: (el.closest('[lang]') || {}).lang || '',
      region: regionOf(el),
      inDialog: !!el.closest('[role=dialog], [role=alertdialog], dialog, [aria-modal=true]'),
      // text cut off by its own box (an ellipsis or a clipped line)
      clipped: (cs.overflowX !== 'visible' && el.scrollWidth > el.clientWidth + 2) || undefined,
      // text cut off above or below by a box that clips or scrolls (only the visible words are in `text`)
      cut,
      offscreen: r.left < -2 || r.right > innerWidth + 2 || undefined,
    };
    out.root = rootOf(el);
    if (ctl) out.control = key(ctl);
    if (free === 0 && cover) out.coveredBy = describe(cover);
    // the boxes of the letters themselves (for measuring the contrast behind them)
    try {
      const rg = document.createRange();
      rg.selectNodeContents(el);
      out.ink = Array.from(rg.getClientRects())
        .filter((q) => q.width > 6 && q.height > 6)
        .slice(0, 6)
        .map(rectOf);
    } catch (e) {}
    return out;
  }
  // thin bars that fill up (a lesson's progress, a foam meter): their filled share
  function bars() {
    const out = [];
    for (const el of document.querySelectorAll('progress, [role=progressbar], i, span, div')) {
      const p = el.parentElement;
      if (!p) continue;
      if (el.tagName === 'PROGRESS' || el.getAttribute('role') === 'progressbar') {
        const b = visibleBox(el);
        if (b) out.push({ key: key(el), rect: rectOf(b.r), value: el.tagName === 'PROGRESS' ? el.position : Number(el.getAttribute('aria-valuenow')) / (Number(el.getAttribute('aria-valuemax')) || 100) });
        continue;
      }
      if (el.childElementCount || p.childElementCount !== 1 || el.textContent) continue;
      const pr = p.getBoundingClientRect();
      if (pr.height < 2 || pr.height > 16 || pr.width < 60) continue;
      const pcs = getComputedStyle(p);
      if (pcs.visibility !== 'visible' || pcs.display === 'none' || opacityOf(p) < 0.1) continue;
      if (rgba(getComputedStyle(el).backgroundColor)[3] < 0.2) continue;
      const r = el.getBoundingClientRect();
      const top = topAt(pr.left + pr.width / 2, pr.top + pr.height / 2);
      out.push({ key: key(p), rect: rectOf(pr), value: Math.round((r.width / pr.width) * 1000) / 1000, seen: related(top, p) });
    }
    return out;
  }

  // ---- the recorder: every change of visible text, with its time
  const R = (VP.rec = { events: [], last: new Map(), samples: 0, ms: 0 });
  function sampleTexts() {
    const t0 = realNow(),
      t = now(),
      cur = new Map();
    clipCache = new Map();
    for (const el of textBlocks()) {
      const info = textInfo(el);
      if (info && info.seen) cur.set(info.key, info);
    }
    clipCache = null;
    for (const [k, info] of cur) {
      const old = R.last.get(k);
      if (!old) R.events.push(Object.assign({ t, ev: 'appear' }, info));
      else if (old.text !== info.text) R.events.push(Object.assign({ t, ev: 'change', was: old.text }, info));
    }
    for (const [k, old] of R.last) if (!cur.has(k)) R.events.push({ t, ev: 'gone', key: k, text: old.text, live: old.live, control: old.control });
    R.last = cur;
    R.samples++;
    R.ms += realNow() - t0;
    if (R.events.length > 5000) R.events.splice(0, R.events.length - 5000);
  }
  // a change of the page's text is sampled at once (so its time is exact), but not more often than every 30 ms
  let sampleQueued = false,
    lastSample = 0;
  const sampleSoon = () => {
    if (sampleQueued) return;
    sampleQueued = true;
    const go = () => {
      sampleQueued = false;
      lastSample = realNow();
      try {
        sampleTexts();
      } catch (e) {}
    };
    const wait = 30 - (realNow() - lastSample);
    if (wait <= 0) Promise.resolve().then(go);
    else setTimeout(go, wait);
  };
  const startRecorder = () => {
    try {
      new MutationObserver(sampleSoon).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['hidden', 'open', 'aria-hidden'] });
    } catch (e) {}
    setInterval(() => {
      try {
        sampleTexts();
      } catch (e) {}
    }, 100);
  };
  if (document.body) startRecorder();
  else document.addEventListener('DOMContentLoaded', startRecorder);

  // ---- ground truth from the page's debug hook, when the page has one (logged beside the learner's view, never used to act)
  function truth() {
    const S = window.__sado;
    if (!S) return null;
    const out = {};
    const safe = (f) => {
      try {
        return f();
      } catch (e) {
        return undefined;
      }
    };
    out.teacher = safe(() => S.teacher());
    out.guest = safe(() => S.dbg());
    out.closeup = safe(() => S.closeup && S.closeup.state && S.closeup.state());
    if (!VP.stepsTold) {
      out.steps = safe(() => S.STEPS.map((s) => ({ title: s.title, seconds: s.dur, lines: s.lines.length, interactive: !!s.interactive })));
      VP.stepsTold = true;
    }
    // where the hands and the utensils are on screen, through the camera matrices three.js gave to WebGL
    out.points = safe(() => {
      const T = window.THREE,
        canvases = Array.from(document.querySelectorAll('canvas')).filter((c) => c.__vpP && c.__vpV);
      if (!T || !canvases.length) return undefined;
      const c = canvases.sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0],
        cr = c.getBoundingClientRect(),
        P = new T.Matrix4().fromArray(c.__vpP),
        V = new T.Matrix4().fromArray(c.__vpV),
        PV = new T.Matrix4().multiplyMatrices(P, V),
        v = new T.Vector4();
      const project = (w) => {
        v.set(w.x, w.y, w.z, 1).applyMatrix4(PV);
        if (v.w <= 0) return { behind: true };
        const x = cr.left + ((v.x / v.w + 1) / 2) * cr.width,
          y = cr.top + ((1 - v.y / v.w) / 2) * cr.height,
          inside = x >= 0 && y >= 0 && x < innerWidth && y < innerHeight,
          top = inside ? topAt(x, y) : null;
        return { x: Math.round(x), y: Math.round(y), onScreen: inside, covered: inside && top !== c ? describe(top) : undefined };
      };
      const pts = {},
        O = S.O || {},
        w = new T.Vector3();
      let scene = null;
      for (const k of ['bowl', 'chasen', 'natsume', 'chashaku', 'hishaku', 'fukusa', 'chakin', 'kensui', 'kama', 'sensu', 'kaishi', 'kuromoji', 'kashiki']) {
        const o = O[k];
        if (!o || !o.isObject3D) continue;
        let vis = true;
        for (let e = o; e; e = e.parent) {
          if (!e.visible) vis = false;
          if (!e.parent) scene = e;
        }
        if (!vis) continue;
        o.getWorldPosition(w);
        pts[k] = Object.assign(project(w), { world: [w.x, w.y, w.z].map((n) => Math.round(n * 1000) / 1000) });
      }
      if (O.sweets && O.sweets[0] && O.sweets[0].visible) {
        O.sweets[0].getWorldPosition(w);
        pts.sweet = project(w);
      }
      // the hands: grip points in the host's own frame (the host group is the scene's group that is not the stage)
      const body = S.body && S.body(),
        stage = O.bowl && O.bowl.parent;
      let stageRoot = stage;
      while (stageRoot && stageRoot.parent && stageRoot.parent !== scene) stageRoot = stageRoot.parent;
      const host = scene && scene.children.find((g) => g.isGroup && g !== stageRoot && g.children.length);
      if (body && host) {
        host.updateWorldMatrix(true, false);
        for (const [name, side] of [
          ['leftHand', 'L'],
          ['rightHand', 'R'],
        ]) {
          const g = body[side] && body[side].grip;
          if (!g) continue;
          w.set(g[0], g[1], g[2]);
          host.localToWorld(w);
          pts[name] = Object.assign(project(w), { world: [w.x, w.y, w.z].map((n) => Math.round(n * 1000) / 1000) });
        }
      }
      return pts;
    });
    return out;
  }

  // ---- one look at the screen (called by the participant about four times a second)
  VP.look = function (opts) {
    opts = opts || {};
    const out = { now: now(), vw: innerWidth, vh: innerHeight, dpr: devicePixelRatio, scrollW: document.documentElement.scrollWidth, scrollH: document.documentElement.scrollHeight, bodyScrollW: document.body ? document.body.scrollWidth : 0, hidden: document.visibilityState === 'hidden' };
    sampleTexts();
    out.texts = Array.from(R.last.values());
    // text that is on the page and laid out but covered by something else (dimmed behind a window)
    const controls = [],
      seen = new Set();
    for (const el of document.querySelectorAll(CONTROL_SEL)) {
      if (seen.has(el)) continue;
      seen.add(el);
      // a card that wraps its own radio button is one control: keep the inner input, skip a wrapper without a role
      const info = controlInfo(el);
      if (info) controls.push(info);
    }
    out.controls = controls;
    out.bars = bars();
    const ae = document.activeElement;
    if (ae && ae !== document.body && ae !== document.documentElement) {
      const marks = [];
      for (let e = ae, i = 0; e && i < 4 && e !== document.body; e = e.parentElement, i++) {
        const cs = getComputedStyle(e),
          r = e.getBoundingClientRect();
        marks.push({ outline: cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0 && rgba(cs.outlineColor)[3] > 0.2, outlineWidth: parseFloat(cs.outlineWidth) || 0, outlineColor: cs.outlineColor, shadow: cs.boxShadow !== 'none', size: [Math.round(r.width), Math.round(r.height)] });
      }
      let fv = false;
      try {
        fv = ae.matches(':focus-visible');
      } catch (e) {}
      out.focus = { key: key(ae), name: controlName(ae), kind: controlKind(ae), tag: ae.tagName.toLowerCase(), focusVisible: fv, marks, sig: lookSig(ae), rect: rectOf(ae.getBoundingClientRect()) };
    }
    // the 3D picture: where it is, and which parts of it nothing covers
    const pic = VP.picture();
    if (pic) out.picture = pic;
    // moving pictures in view: a video, or a frame that could hold one
    out.media = Array.from(document.querySelectorAll('video, iframe, embed, object'))
      .map((m) => {
        const b = visibleBox(m);
        if (!b || b.r.width < 40 || b.r.height < 30) return null;
        const cx = b.r.left + b.r.width / 2,
          cy = b.r.top + b.r.height / 2;
        if (!related(topAt(cx, cy), m)) return null;
        const o = { key: key(m), kind: m.tagName === 'VIDEO' ? 'video' : 'frame', rect: rectOf(b.r), root: rootOf(m), point: [Math.round(cx), Math.round(cy)] };
        if (m.tagName === 'VIDEO') Object.assign(o, { seconds: isFinite(m.duration) ? Math.round(m.duration * 10) / 10 : null, at: Math.round(m.currentTime * 10) / 10, paused: m.paused, ended: m.ended, ready: m.readyState, failed: !!m.error || m.networkState === 3, hasControls: m.controls, source: !!(m.currentSrc || m.getAttribute('src')) });
        return o;
      })
      .filter(Boolean);
    out.speaking = speakingNow();
    out.events = R.events.splice(0);
    out.lines = A.lines.filter((l) => !A.sent.has(l.id + ':' + l.rev)).map((l) => {
      A.sent.add(l.id + ':' + l.rev);
      return Object.assign({}, l);
    });
    out.captures = A.captures.splice(0);
    out.audio = { contexts: A.contexts, mediaElements: A.mediaElements, tap: A.tap, output: A.ctxState, emulatedVoice: A.emulatedVoice };
    out.frames = { drawn: F.drawn, logic: F.logic, since: F.since, jsMs: Math.round(F.jsMs), clock: Math.round(F.clock * 100) / 100, real: Math.round(F.real * 100) / 100, maxGapMs: F.maxGapMs, drawBlockMs: F.drawBlockMs || 0, pacer: F.pacer };
    F.maxGapMs = 0;
    out.recorder = { samples: R.samples, ms: Math.round(R.ms) };
    if (opts.truth !== false) {
      try {
        out.truth = truth();
      } catch (e) {
        out.truth = null;
      }
    }
    return out;
  };
  // the 3D picture is the large canvas; a small canvas inside a card (a close-up, a flip-book) is not it
  function mainPicture() {
    return (
      Array.from(document.querySelectorAll('canvas'))
        .map((c) => ({ c, b: visibleBox(c) }))
        .filter((x) => x.b && x.b.r.width > innerWidth * 0.5 && x.b.r.height > innerHeight * 0.4)
        .sort((a, b) => b.b.r.width * b.b.r.height - a.b.r.width * a.b.r.height)[0] || null
    );
  }
  // where the 3D picture is and which parts of it nothing covers, in a grid of 16 by 12 cells.
  // free: nothing is drawn over the picture there; blocked: free to the eye, but a click or touch there would land on
  // another (invisible) element and never reach the picture
  VP.picture = function () {
    const cv = mainPicture();
    if (!cv) return null;
    const r = cv.b.r,
      free = [],
      blocked = [],
      nx = 16,
      ny = 12;
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const x = r.left + ((i + 0.5) / nx) * r.width,
          y = r.top + ((j + 0.5) / ny) * r.height;
        if (solidAt(x, y) !== cv.c) continue;
        free.push([Math.round(x), Math.round(y)]);
        if (document.elementFromPoint(x, y) !== cv.c) blocked.push([Math.round(x), Math.round(y)]);
      }
    return { rect: rectOf(r), free, blocked, cells: nx * ny, nx, ny, label: cv.c.getAttribute('aria-label') || '' };
  };
  // what is at one point of the screen: what the eye sees there, and what a click or touch there would reach
  VP.at = function (x, y) {
    const main = mainPicture(),
      top = solidAt(x, y),
      hit = x >= 0 && y >= 0 && x < innerWidth && y < innerHeight ? document.elementFromPoint(x, y) : null,
      isPicture = (el) => !!el && !!main && el === main.c;
    let hitText = '';
    if (hit && !isPicture(hit)) hitText = clean(hit.innerText || '').slice(0, 90);
    return { sees: describe(top), seesPicture: isPicture(top), reaches: describe(hit), reachesPicture: isPicture(hit), reachesText: hitText };
  };
  // Text in the same box and column as an element that lies outside the box's edge. A block that is wholly cut off (the
  // translation under an answer, say) is not among the texts a learner sees, so it is counted here, in lines, without
  // being read.
  VP.hiddenNear = function (k) {
    const el = elOf(k);
    if (!el) return null;
    clipCache = null;
    const clip = clipOf(el),
      b = clip.box;
    if (!b) return null;
    const r = el.getBoundingClientRect(),
      v = visibleWords(b.el, clip, [r.left - 4, r.right + 4]);
    if (!v.hiddenLines) return null;
    return { hiddenLines: v.hiddenLines, lines: v.lines, below: v.below, boxHeight: b.height, scrolls: b.scrolls, at: [Math.round((Math.max(0, b.left) + Math.min(innerWidth, b.right)) / 2), Math.round((Math.max(0, b.top) + Math.min(innerHeight, b.bottom)) / 2)], box: key(b.el) };
  };
  // one control measured again just before it is pressed: is the place I aim at still on it, and can I still see it there?
  VP.aim = function (k, x, y) {
    const el = elOf(k);
    if (!el) return { gone: true };
    const info = controlInfo(el);
    if (!info) return { gone: true };
    let shown = el;
    if (!visibleBox(el) && el.tagName === 'INPUT') shown = el.closest('label') || (el.labels && el.labels[0]) || el;
    const r = info.rect,
      inside = x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height,
      top = inside ? topAt(x, y) : null,
      sees = inside && (related(top, shown) || related(top, el));
    return { ok: !!sees, rect: r, point: info.point || null, hit: info.hit, disabled: info.disabled, name: info.name, focused: document.activeElement === el };
  };
  VP.atMany = function (points) {
    return points.map(([x, y]) => VP.at(x, y));
  };
  // the bytes of recorded clips not yet handed over (base64), for loudness and bitrate measurements outside the page
  VP.takeClips = function (max) {
    const out = [];
    for (const c of A.clips.values()) {
      if (c.given || !c.wanted) continue;
      let bin = '';
      for (let i = 0; i < c.bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, c.bytes.subarray(i, i + 0x8000));
      out.push({ id: c.id, mime: c.mime, b64: btoa(bin) });
      c.given = true;
      if (out.length >= (max || 4)) break;
    }
    return out;
  };
  VP.wantClips = function (list) {
    for (const c of A.clips.values()) if (list.includes(c.id)) c.wanted = true;
  };
};
