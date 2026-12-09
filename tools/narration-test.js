// Exercise the actual lesson scheduler without a renderer or voice installation.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../src/js/90-main.js'), 'utf8');
const scheduler = source.slice(source.indexOf('function advance(dt)'), source.indexOf('  const tt = Math.min(t, s.dur)')) + '}';
function fixture(voiceOn = true) {
  const spoken = [];
  const c = {step:0,t:0,playing:true,paused:false,lineIdx:0,voiceOn,finished:false,
    STEPS:[{dur:4,lines:[[1,'first'],[2,'second'],[3,'last']]},{}],
    TTS:{busy:false,talking:false,prefetch(){}},
    ui:{prog:{style:{}},next:{classList:{add(){}}},hint:{}},
    teacherLines:()=>c.STEPS[0].lines,showLine(){},lineTalk(){},
    speak(line){if(c.voiceOn){assert.equal(c.TTS.busy,false,'must not interrupt a pending job');c.TTS.busy=true;}spoken.push(line);}};
  vm.createContext(c);vm.runInContext(scheduler,c);
  return {c,spoken};
}
{
  const {c,spoken}=fixture();
  c.advance(1);assert.deepEqual(spoken,['first']);
  c.advance(20);assert.equal(c.t,2);assert.equal(c.lineIdx,1);
  // Synthesis is pending although no audible speech has started.
  assert.equal(c.TTS.talking,false);c.advance(20);assert.equal(c.lineIdx,1);
  // Audible speech and inter-sentence silence must also keep the job pending.
  c.TTS.talking=true;c.advance(20);assert.equal(c.lineIdx,1);
  c.TTS.talking=false;c.advance(20);assert.equal(c.lineIdx,1);
  c.TTS.busy=false;c.advance(0.05);assert.deepEqual(spoken,['first','second']);
  c.advance(20);assert.equal(c.t,3);assert.equal(c.lineIdx,2);
  c.TTS.busy=false;c.advance(0.05);assert.deepEqual(spoken,['first','second','last']);
  c.advance(20);assert.equal(c.t,4);assert.equal(c.finished,false);
  c.TTS.busy=false;c.advance(0.05);assert.equal(c.finished,true);
}
{
  const {c,spoken}=fixture(false);c.advance(10);
  assert.deepEqual(spoken,['first','second','last']);assert.equal(c.finished,true);
}
{
  const {c}=fixture();c.advance(1);c.advance(20);
  c.voiceOn=false;c.TTS.busy=false;c.advance(10);assert.equal(c.finished,true);
}
{
  const {c,spoken}=fixture();c.paused=true;c.advance(10);assert.equal(c.t,0);assert.deepEqual(spoken,[]);
}
console.log('PASS: slow synthesis, speech, sentence gaps, final-line completion, muted playback, voice-off recovery, pause.');

// ---- 06-tts narration output, with a fake Web Audio implementation ----
// One AudioContext for the visit, a keep-alive while the voice is on and the page is visible, one buffer source per
// recorded line, a fade on cancel, decoding ahead, levelling limits, the Voice volume, and the HTMLAudio fallbacks.
const root = path.join(__dirname, '..');
const inlineText = (s) => s.replace(/\/\*@TEXT:([^@]+)@\*\//g, (_, p) => JSON.stringify(fs.readFileSync(path.join(root, p), 'utf8')));
const ttsSource = inlineText(fs.readFileSync(path.join(root, 'src/js/05-teachers.js'), 'utf8')) + '\n' + inlineText(fs.readFileSync(path.join(root, 'src/js/06-tts.js'), 'utf8'));
const RATE = 48000;
// a 1.3 s clip: 0.3 s of silence (a pause must not count as speech), then a 220 Hz tone of amplitude amp; spike adds one sample
function toneBuffer(amp, spike = 0) {
  const data = new Float32Array(Math.round(RATE * 1.3));
  for (let i = Math.round(RATE * 0.3); i < data.length; i++) data[i] = amp * Math.sin((2 * Math.PI * 220 * i) / RATE);
  if (spike) data[Math.round(RATE * 0.8)] = spike;
  return { sampleRate: RATE, numberOfChannels: 1, length: data.length, duration: data.length / RATE, getChannelData: () => data };
}
function ttsFixture({ audioContext = true, decodeFails = false } = {}) {
  let clock = 0; // ms
  const timers = [];
  const F = { contexts: [], decodes: [], audios: [], utterances: [], listeners: {}, docListeners: {}, saved: new Map(), nextBuffer: () => toneBuffer(0.05) };
  const setTimeout = (fn, ms) => (timers.push({ id: timers.length + 1, at: clock + (ms || 0), fn }), timers.length);
  const clearTimeout = (id) => {
    const t = timers[id - 1];
    if (t) t.fn = null;
  };
  F.advance = (ms) => {
    const end = clock + ms;
    for (;;) {
      const due = timers.filter((t) => t.fn && t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      clock = due.at;
      const fn = due.fn;
      due.fn = null;
      fn();
    }
    clock = end;
  };
  class Param {
    constructor(v) {
      this.value = v;
      this.events = [];
    }
    setValueAtTime(v, t) { this.events.push(['set', v, t]); }
    linearRampToValueAtTime(v, t) { this.events.push(['ramp', v, t]); }
    setTargetAtTime(v, t, c) { this.events.push(['target', v, t, c]); this.value = v; }
    cancelScheduledValues(t) { this.events.push(['cancel', t]); }
    cancelAndHoldAtTime(t) { this.events.push(['hold', t]); }
  }
  class Node {
    constructor(ctx, kind) { this.ctx = ctx; this.kind = kind; this.outs = []; }
    connect(d) { this.outs.push(d); return d; }
    disconnect() { this.outs = []; }
  }
  class FakeContext {
    constructor(opts) {
      this.opts = opts;
      this.state = 'running'; // made inside a click
      this.sampleRate = RATE;
      this.destination = new Node(this, 'destination');
      this.gains = [];
      this.sources = [];
      this.constants = [];
      this.compressors = [];
      F.contexts.push(this);
    }
    get currentTime() { return clock / 1000; }
    _set(s) { if (this.state !== s) { this.state = s; if (this.onstatechange) this.onstatechange(); } }
    resume() { this._set('running'); return Promise.resolve(); }
    suspend() { this._set('suspended'); return Promise.resolve(); }
    createGain() { const g = new Node(this, 'gain'); g.gain = new Param(1); this.gains.push(g); return g; }
    createDynamicsCompressor() {
      const c = new Node(this, 'compressor');
      for (const k of ['threshold', 'knee', 'ratio', 'attack', 'release']) c[k] = new Param(0);
      this.compressors.push(c);
      return c;
    }
    createConstantSource() {
      const c = new Node(this, 'constant');
      c.offset = new Param(1);
      c.start = () => (c.running = true);
      c.stop = () => (c.running = false);
      this.constants.push(c);
      return c;
    }
    createBufferSource() {
      const s = new Node(this, 'buffer');
      s.start = (t) => { s.startAt = t; s.started = true; };
      s.stop = (t) => { s.stopAt = t; };
      this.sources.push(s);
      return s;
    }
    decodeAudioData(bytes) {
      F.decodes.push(bytes.byteLength);
      return decodeFails ? Promise.reject(new Error('EncodingError')) : Promise.resolve(F.nextBuffer(bytes));
    }
  }
  const on = (map) => (type, fn) => (map[type] = map[type] || []).push(fn);
  const document = { getElementById: () => null, querySelector: () => null, visibilityState: 'visible', addEventListener: on(F.docListeners) };
  F.document = document;
  F.fire = (type) => (F.docListeners[type] || []).concat(F.listeners[type] || []).forEach((fn) => fn({ type }));
  const window = { speechSynthesis: {}, SpeechSynthesisUtterance: function () {} };
  if (audioContext) window.AudioContext = FakeContext;
  const context = vm.createContext({
    location: { hash: '', protocol: 'http:', hostname: '127.0.0.1' }, URLSearchParams, atob,
    localStorage: { getItem: (k) => F.saved.get(k), setItem: (k, v) => F.saved.set(k, v), removeItem: (k) => F.saved.delete(k) },
    document, window, performance: { now: () => clock },
    addEventListener: on(F.listeners),
    speechSynthesis: { getVoices: () => [{ name: 'Microsoft Sonia Natural', lang: 'en-GB' }], addEventListener() {}, cancel() {}, speak: (u) => F.utterances.push(u) },
    SpeechSynthesisUtterance: function (text) { this.text = text; },
    Audio: class {
      constructor(src) { this.src = src; F.audios.push(this); }
      play() { return Promise.resolve(); }
      pause() {}
    },
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, console,
  });
  vm.runInContext(ttsSource + '\nglobalThis.api = { TTS, TEACHERS };', context);
  Object.assign(F, context.api);
  F.TTS.setLanguage('en');
  return F;
}
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
const dB = (x) => 20 * Math.log10(x);
(async () => {
  const F = ttsFixture();
  const { TTS } = F, shizue = F.TEACHERS.shizue, script = shizue.script;
  const lines = script.steps[0].lines.map((l) => l[1]);
  assert.equal(TTS.route(shizue).engine, 'recorded');
  assert.equal(F.contexts.length, 0, 'no audio output before a user gesture');
  // the intro's Next, voice box ticked: one context, keep-alive running, the greeting decoded ahead
  TTS.wake(true);
  assert.equal(F.contexts.length, 1);
  const ctx = F.contexts[0];
  assert.equal(ctx.opts.latencyHint, 'playback');
  const keep = () => ctx.constants.filter((c) => c.running);
  assert.equal(keep().length, 1, 'keep-alive starts with the voice');
  assert.ok(keep()[0].offset.value > 1 / 32768 && keep()[0].offset.value < 1e-4, 'keep-alive: above one 16-bit step, inaudible');
  assert.ok(keep()[0].outs.includes(ctx.destination), 'keep-alive goes straight to the output');
  // master → limiter → output
  const master = ctx.gains[0], limiter = ctx.compressors[0];
  assert.ok(master.outs.includes(limiter) && limiter.outs.includes(ctx.destination));
  assert.ok(limiter.threshold.value <= -1 && limiter.ratio.value >= 8, 'limiter holds the peaks');
  TTS.prefetch(script.greeting, { teacher: shizue });
  await flush();
  assert.equal(F.decodes.length, 1, 'greeting decoded on the intro');
  // Enter the tea room: the voice is on; still the same context and keep-alive
  TTS.on = true;
  assert.equal(F.contexts.length, 1);
  assert.equal(keep().length, 1);
  // line 1, with the next lines prefetched as 90-main does
  const ends = [];
  TTS.say(lines[0], { onEnd: (how) => ends.push(how) });
  TTS.prefetch(lines[1]);
  TTS.prefetch(lines[2]);
  await flush();
  assert.equal(ctx.sources.length, 1, 'a line plays exactly one buffer source');
  const s1 = ctx.sources[0], g1 = s1.outs[0];
  assert.ok(s1.started && s1.startAt > ctx.currentTime - 1e-9, 'scheduled from now');
  assert.ok(g1.outs.includes(master), 'clip gain → master gain');
  const ramp = g1.gain.events.find((e) => e[0] === 'ramp');
  assert.equal(g1.gain.events[0][1], 0, 'fade-in starts from silence');
  assert.ok(ramp[2] - s1.startAt >= 0.01 && ramp[2] - s1.startAt <= 0.02, '10–20 ms fade-in');
  assert.equal(TTS.busy, true);
  assert.equal(TTS.talking, true);
  assert.equal(F.decodes.length, 4, 'the next two lines decoded before they are due');
  // the clip ends: 'done', the output stays awake between lines
  s1.onended();
  await flush();
  assert.deepEqual(ends, ['done']);
  assert.equal(TTS.busy, false);
  F.advance(3000);
  assert.equal(ctx.state, 'running', 'no suspend between lines while the voice is on');
  assert.equal(keep().length, 1, 'keep-alive runs between lines');
  // line 2 comes from the cache: no new decode, one more source
  TTS.say(lines[1], { onEnd: (how) => ends.push(how) });
  await flush();
  assert.equal(F.decodes.length, 4, 'prefetched line: no decode when it is due');
  assert.equal(ctx.sources.length, 2);
  assert.equal(TTS.audioDebug().log.at(-1).cache, 'ready');
  assert.ok(TTS.audioDebug().stats.hits >= 1);
  // cancel: a fade to silence, then stop; 'cancelled' at once
  const s2 = ctx.sources[1], g2 = s2.outs[0];
  const tCancel = ctx.currentTime;
  TTS.cancel();
  assert.deepEqual(ends, ['done', 'cancelled']);
  const fade = g2.gain.events.at(-1);
  assert.ok(g2.gain.events.some((e) => e[0] === 'hold' || e[0] === 'cancel'), 'the current level is held');
  assert.equal(fade[0], 'ramp');
  assert.equal(fade[1], 0);
  assert.ok(fade[2] - tCancel >= 0.01 && fade[2] - tCancel <= 0.06, 'short fade-out');
  assert.ok(s2.stopAt >= fade[2], 'stopped after the fade');
  // a new line after a cancel starts after the fade: never two clips at once
  TTS.say(lines[2]);
  await flush();
  assert.equal(ctx.sources.length, 3);
  assert.ok(ctx.sources[2].startAt >= s2.stopAt, 'no overlap with the faded clip');
  TTS.cancel();
  assert.equal(F.contexts.length, 1, 'one context reused across lines');
  // levelling: a quiet clip is raised to −18 dBFS speech RMS, a clip with a peak is held at −1 dBFS, a loud one is lowered
  const levelled = (buf) => {
    F.nextBuffer = () => buf;
    const unit = { en: script.guestIntro[0].en };
    TTS.say(unit);
    return flush().then(() => {
      const src = ctx.sources.at(-1), gain = src.outs[0].gain.events.find((e) => e[0] === 'ramp')[1];
      TTS.cancel();
      return gain;
    });
  };
  const quiet = await levelled(toneBuffer(0.05));
  assert.ok(Math.abs(dB((0.05 / Math.SQRT2) * quiet) + 18) < 0.3, 'speech RMS levelled to −18 dBFS (pauses not counted)');
  assert.ok(0.05 * quiet <= Math.pow(10, -1 / 20));
  const spiky = await (async () => {
    F.nextBuffer = () => toneBuffer(0.02, 0.8);
    TTS.say({ en: script.guestIntro[2].en });
    await flush();
    const gain = ctx.sources.at(-1).outs[0].gain.events.find((e) => e[0] === 'ramp')[1];
    TTS.cancel();
    return gain;
  })();
  assert.ok(0.8 * spiky <= Math.pow(10, -1 / 20) + 1e-6, 'peak never above −1 dBFS');
  assert.ok(spiky > 1, 'still raised as far as the peak allows');
  const loud = await (async () => {
    F.nextBuffer = () => toneBuffer(0.9);
    TTS.say({ en: script.whiskDone.en });
    await flush();
    const gain = ctx.sources.at(-1).outs[0].gain.events.find((e) => e[0] === 'ramp')[1];
    TTS.cancel();
    return gain;
  })();
  assert.ok(loud >= 0.25 - 1e-9 && loud < 1, 'a loud clip is lowered, by at most 12 dB');
  for (const e of TTS.audioDebug().log) if (e.gainDb != null) assert.ok(e.gainDb >= -12.01 && e.gainDb <= 18.07, 'gain within −12…+18 dB');
  // Voice volume: master gain, remembered, clamped to 50–200 %; browser voices get utterance volume (at most 1)
  TTS.setVolume(1.5);
  assert.equal(master.gain.events.at(-1)[1], 1.5);
  assert.equal(F.saved.get('sado.voiceVolume'), '1.5');
  TTS.setVolume(5);
  assert.equal(TTS.volume, 2);
  TTS.setVolume(0.6);
  TTS.say('Chasen. A bamboo whisk.');
  assert.equal(F.utterances.at(-1).volume, 0.6);
  TTS.cancel();
  // voice off: keep-alive stops, the context is suspended once a fade could have finished
  TTS.on = false;
  assert.equal(keep().length, 0, 'keep-alive stops with the voice');
  F.advance(500);
  assert.equal(ctx.state, 'suspended');
  // voice on again: resumed, keep-alive restarted
  TTS.on = true;
  await flush();
  assert.equal(ctx.state, 'running');
  assert.equal(keep().length, 1);
  // hidden page: keep-alive stops and the output is paused; back: both return
  F.document.visibilityState = 'hidden';
  F.fire('visibilitychange');
  assert.equal(keep().length, 0, 'keep-alive stops while the page is hidden');
  assert.equal(ctx.state, 'suspended');
  F.document.visibilityState = 'visible';
  F.fire('visibilitychange');
  await flush();
  assert.equal(ctx.state, 'running');
  assert.equal(keep().length, 1, 'keep-alive back with the page');
  assert.equal(F.contexts.length, 1, 'still one context');
  // a sample greeting with the voice off: plays through the same graph, the output sleeps again afterwards
  TTS.on = false;
  F.advance(500);
  const greetEnds = [];
  TTS.wake();
  TTS.say(script.greeting, { force: true, teacher: shizue, mouth: false, onEnd: (how) => greetEnds.push(how) });
  await flush();
  assert.equal(ctx.state, 'running');
  ctx.sources.at(-1).onended();
  await flush();
  assert.deepEqual(greetEnds, ['done']);
  F.advance(500);
  assert.equal(ctx.state, 'suspended');
  assert.equal(keep().length, 0);
  // a clip that cannot be decoded plays through HTMLAudio
  const B = ttsFixture({ decodeFails: true });
  B.TTS.wake(true);
  B.TTS.on = true;
  const bEnds = [];
  B.TTS.say(lines[0], { onEnd: (how) => bEnds.push(how) });
  await flush();
  assert.equal(B.audios.length, 1, 'decode failure → HTMLAudio');
  assert.match(B.audios[0].src, /^data:audio\/mpeg;base64,/);
  assert.equal(B.contexts[0].sources.length, 0);
  B.audios[0].onplaying();
  B.audios[0].onended();
  await flush();
  assert.deepEqual(bEnds, ['done']);
  // no AudioContext at all: the old HTMLAudio path, at once
  const C = ttsFixture({ audioContext: false });
  assert.equal(C.TTS.wake(true), false);
  C.TTS.on = true;
  C.TTS.setVolume(0.8);
  C.TTS.say(lines[0]);
  assert.equal(C.audios.length, 1, 'no Web Audio → HTMLAudio');
  assert.equal(C.audios[0].volume, 0.8);
  console.log('PASS: one audio context, keep-alive with voice/visibility, one source per line, fade on cancel, decode-ahead, levelling limits, voice volume, HTMLAudio fallbacks.');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
