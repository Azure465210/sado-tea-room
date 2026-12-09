// Narration output probe: plays part of a lesson with the voice on and reports how the speech reaches the speakers.
//   node tools/audio-probe.js dist/sado-tea-room.html [--teacher shizue] [--lang en,ja] [--seconds 40] [--gesture-policy]
//   node tools/audio-probe.js dist/sado-tea-room.html --steps [--teacher shizue] [--lang en,ja]
// For each language it enters the room (intro Next → "Hear the greeting" for 2 s → Enter the tea room), lets the lesson run
// for the given time (pressing Next at the end of a step) and logs: how many AudioContexts were made and their state, whether
// the keep-alive was running between lines, buffer sources started per line and the delay from the line's cue to its
// first sample, overlapping sources, decode-ahead hits, levelling gains, HTMLAudio / Web Speech fallbacks and console errors.
// Chromium runs with --autoplay-policy=no-user-gesture-required unless --gesture-policy is given (then only the clicks start
// audio, as in a normal browser). Exit code 2 when a check fails.
// --steps instead runs the scene clock at real-time pace, presses Next as soon as each step's first line has started (all 9
// steps), then goes through the guest part (fan, sweet, whisking with the arrow keys, every Drink button), and reports for
// each step's first line and each guest-part line whether its recording was already decoded when it was due.
const { chromium } = require('playwright');
const path = require('path');
const argv = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = argv.indexOf('--' + name);
  return i < 0 ? dflt : argv[i + 1];
};
const html = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'dist/sado-tea-room.html';
const teacher = opt('teacher', 'shizue');
const langs = opt('lang', 'en,ja').split(',');
const seconds = Number(opt('seconds', 40));
const gesturePolicy = argv.includes('--gesture-policy');
const stepsMode = argv.includes('--steps');

// runs in the page before its own scripts: counts contexts and records every source start/stop on the audio clock
const instrument = () => {
  const P = (window.__probe = { contexts: 0, ctx: null, sources: [], constants: [], html: 0, speech: 0, says: [] });
  const AC = window.AudioContext;
  if (AC) {
    window.AudioContext = class extends AC {
      constructor(...a) {
        super(...a);
        P.contexts++;
        P.ctx = this;
        P.latencyHint = a[0] && a[0].latencyHint;
      }
    };
    const B = AudioBufferSourceNode.prototype,
      start = B.start,
      stop = B.stop;
    B.start = function (when = 0, ...rest) {
      const now = this.context.currentTime;
      const rec = { start: Math.max(when, now), dur: this.buffer ? this.buffer.duration : 0, loop: this.loop, stop: null, ended: null };
      this.__rec = rec;
      P.sources.push(rec);
      this.addEventListener('ended', () => (rec.ended = this.context.currentTime));
      return start.call(this, when, ...rest);
    };
    B.stop = function (when = 0) {
      if (this.__rec) this.__rec.stop = Math.max(when, this.context.currentTime);
      return stop.call(this, when);
    };
    const C = ConstantSourceNode.prototype,
      cstart = C.start,
      cstop = C.stop;
    C.start = function (when = 0) {
      this.__rec = { start: this.context.currentTime, stop: null, offset: this.offset.value };
      P.constants.push(this.__rec);
      return cstart.call(this, when);
    };
    C.stop = function (when = 0) {
      if (this.__rec) this.__rec.stop = this.context.currentTime;
      return cstop.call(this, when);
    };
  }
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    P.html++;
    return play.call(this);
  };
  if (window.speechSynthesis) {
    const speak = speechSynthesis.speak.bind(speechSynthesis);
    speechSynthesis.speak = (u) => {
      P.speech++;
      return speak(u);
    };
  }
};

async function run(browser, lang) {
  const p = await browser.newPage({ viewport: { width: 900, height: 600 } });
  const errors = [],
    warnings = [];
  p.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text());
    if (m.type() === 'warning') warnings.push(m.text());
  });
  p.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
  await p.addInitScript(instrument);
  await p.route(/three(\.min)?\.js/, (r) => r.fulfill({ path: path.resolve(__dirname, '../vendor/three.min.js'), contentType: 'application/javascript' }));
  await p.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await p.goto('file://' + path.resolve(html) + '#teacher=' + teacher);
  await p.waitForSelector('#teacherCards [data-id]');
  const before = await p.evaluate(() => window.__probe.contexts);
  await p.click('#introContinue');
  await p.locator('#introGuide').waitFor();
  await p.selectOption('#introLanguage', lang);
  await p.check('#voiceStart');
  const intro = await p.evaluate(() => ({ contexts: window.__probe.contexts, ...window.__sado.tts.audioDebug() }));
  // the sample greeting for 2 s; Enter the tea room then cuts it off (with a fade)
  await p.click('#introHear');
  await p.waitForTimeout(2000);
  await p.click('#start');
  // record every line the lesson says, with the audio clock and the number of sources started so far
  await p.evaluate(() => {
    const P = window.__probe,
      tts = window.__sado.tts,
      say = tts.say;
    tts.say = function (unit, o) {
      P.says.push({ at: P.ctx ? P.ctx.currentTime : 0, sources: P.sources.length, text: (typeof unit === 'string' ? unit : (window.__sado.tts.languageFor(window.__sado.teacher()) === 'ja' && unit.ja) || unit.en || '').slice(0, 44) });
      return say.call(this, unit, o);
    };
  });
  const routeNow = await p.evaluate(() => window.__sado.tts.route(window.__sado.teacher()).engine);
  const t0 = Date.now();
  const gaps = { samples: 0, keep: 0, running: 0, constRunning: 0 };
  let nexts = 0;
  while (Date.now() - t0 < seconds * 1000) {
    await p.waitForTimeout(250);
    const s = await p.evaluate(() => {
      const d = window.__sado.tts.audioDebug(),
        P = window.__probe;
      return { busy: window.__sado.tts.busy, keep: d.keepAlive, state: d.state, constRunning: P.constants.filter((c) => c.stop == null).length, finished: document.getElementById('next').classList.contains('pulse') };
    });
    if (!s.busy) {
      gaps.samples++;
      if (s.keep) gaps.keep++;
      if (s.state === 'running') gaps.running++;
      if (s.constRunning >= 1) gaps.constRunning++;
    }
    if (s.finished && !s.busy) {
      await p.click('#next');
      nexts++;
    } else await p.evaluate(() => window.__sado.tick(0.25)); // a little faster than the software-drawn frames alone
  }
  // the controls: Voice volume, Voice off and on, the page hidden and shown again
  const out = () => p.evaluate(() => {
    const d = window.__sado.tts.audioDebug();
    return (d.keepAlive ? 'keep-alive on' : 'keep-alive off') + ', ' + d.state;
  });
  const controls = {};
  await p.click('#settingsToggle');
  await p.fill('#voiceVolume', '150');
  controls.volume = await p.evaluate(() => [window.__sado.tts.volume, localStorage.getItem('sado.voiceVolume'), document.getElementById('voiceVolumeOut').textContent]);
  await p.click('#voice');
  await p.waitForTimeout(700);
  controls.off = await out();
  await p.click('#voice');
  await p.waitForTimeout(300);
  controls.on = await out();
  const visibility = (state) =>
    p.evaluate((state) => {
      Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }, state);
  await visibility('hidden');
  await p.waitForTimeout(300);
  controls.hidden = await out();
  await visibility('visible');
  await p.waitForTimeout(300);
  controls.visible = await out();
  const r = await p.evaluate(() => {
    const P = window.__probe;
    return { P: { contexts: P.contexts, latencyHint: P.latencyHint, sources: P.sources, constants: P.constants, html: P.html, speech: P.speech, says: P.says, now: P.ctx && P.ctx.currentTime }, d: window.__sado.tts.audioDebug(), step: document.getElementById('stepTitle').textContent };
  });
  await p.close();

  // ---- report ----
  const say = (...a) => console.log(...a);
  const { P, d } = r;
  const clips = P.sources.filter((s) => !s.loop);
  const fx = (x, n = 3) => (x == null ? '-' : x.toFixed(n));
  const endOf = (s) => Math.min(s.start + s.dur, s.stop == null ? Infinity : s.stop, s.ended == null ? Infinity : s.ended);
  let overlaps = 0;
  const sorted = clips.slice().sort((a, b) => a.start - b.start);
  for (let i = 1; i < sorted.length; i++) if (sorted[i].start < endOf(sorted[i - 1]) - 0.001) overlaps++;
  // sources per line: between one say() and the next (the greeting before Enter is not a lesson line)
  const perLine = P.says.map((s, i) => {
    const next = P.says[i + 1];
    const mine = clips.slice(s.sources, next ? next.sources : clips.length);
    const first = mine[0];
    const entry = first && d.log.find((e) => e.start != null && Math.abs(e.start - first.start) < 0.002);
    return { text: s.text, n: mine.length, delayMs: first ? Math.round((first.start - s.at) * 1000) : null, cut: first && first.stop != null && first.stop < first.start + first.dur - 0.01, entry };
  });
  const cacheCount = (k) => d.log.filter((e) => e.cache === k).length;
  say(`=== ${teacher} · narration ${lang} · ${seconds} s${gesturePolicy ? ' · default autoplay policy' : ' · --autoplay-policy=no-user-gesture-required'}`);
  say(`AudioContexts: before any click ${before}, after intro Next ${intro.contexts} (${intro.state}, keep-alive ${intro.keepAlive ? 'on' : 'off'}), at the end ${P.contexts} (${d.state}) | latencyHint ${P.latencyHint} | ${d.sampleRate} Hz, base latency ${fx(d.baseLatency * 1000, 1)} ms`);
  say(`keep-alive sources started ${P.constants.length}, offset ${P.constants.length ? P.constants[0].offset.toExponential(2) : '-'}; between lines: keep-alive on ${gaps.keep}/${gaps.samples} samples, constant source running ${gaps.constRunning}/${gaps.samples}, context running ${gaps.running}/${gaps.samples}`);
  if (routeNow !== 'recorded') say(`route: ${routeNow} voice: lines are spoken by the browser (Web Speech), so the per-line source checks do not apply`);
  say(`lines said: ${P.says.length} (Next pressed ${nexts}×, now at "${r.step}") | buffer sources: ${clips.length} | overlapping sources: ${overlaps}`);
  perLine.forEach((l, i) => {
    const e = l.entry || {};
    say(`  line ${String(i + 1).padStart(2)}: sources ${l.n} | cue→sound ${l.delayMs == null ? '-' : l.delayMs + ' ms'} | decoded ahead: ${e.cache || '-'} | clip RMS ${e.rmsDb ?? '-'} dBFS, peak ${e.peakDb ?? '-'} → gain ${e.gainDb ?? '-'} dB${l.cut ? (i === perLine.length - 1 ? ' | cut by the Voice off check below' : ' | cut by the next line') : ''} | ${l.text}`);
  });
  say(`decode-ahead (all clips incl. greeting): ready ${cacheCount('ready')}, pending ${cacheCount('pending')}, miss ${cacheCount('miss')} | decoded ${d.stats.decoded}, prefetched ${d.stats.prefetched}, cached ${d.cached}`);
  const levelled = d.log.filter((e) => e.gainDb != null);
  const after = levelled.map((e) => e.rmsDb + e.gainDb),
    peaks = levelled.map((e) => e.peakDb + e.gainDb);
  if (levelled.length) say(`levelled speech RMS ${fx(Math.min(...after), 1)} … ${fx(Math.max(...after), 1)} dBFS (target −18), highest levelled peak ${fx(Math.max(...peaks), 1)} dBFS (limit −1)`);
  say(`HTMLAudio plays: ${P.html} | Web Speech utterances: ${P.speech} | Web Audio fallbacks: ${d.stats.fallbacks} | cancelled with a fade: ${d.stats.cancelled}${d.lastError ? ' | last error: ' + d.lastError : ''}`);
  const audioWarnings = warnings.filter((w) => /audio|autoplay|speech/i.test(w));
  say(`audio console warnings: ${audioWarnings.length}${audioWarnings.length ? ' ' + JSON.stringify(audioWarnings.slice(0, 3)) : ''} (other warnings: ${warnings.length - audioWarnings.length})`);
  say(`controls: Voice volume ${controls.volume[2]} (TTS.volume ${controls.volume[0]}, saved "${controls.volume[1]}") | Voice off → ${controls.off} | Voice on → ${controls.on} | page hidden → ${controls.hidden} | shown again → ${controls.visible}`);
  say('ERRORS', JSON.stringify(errors));
  const fails = [];
  if (controls.volume[0] !== 1.5 || controls.volume[1] !== '1.5') fails.push('Voice volume not applied or not saved');
  if (controls.off !== 'keep-alive off, suspended' || controls.hidden !== 'keep-alive off, suspended') fails.push('output not put to sleep with the voice off or the page hidden');
  if (controls.on !== 'keep-alive on, running' || controls.visible !== 'keep-alive on, running') fails.push('output not woken again');
  if (P.contexts !== 1) fails.push('expected exactly one AudioContext');
  if (before !== 0) fails.push('an AudioContext was made before any click');
  if (d.state !== 'running') fails.push('context not running at the end');
  if (gaps.samples && gaps.keep < gaps.samples) fails.push('keep-alive not running between lines');
  if (overlaps) fails.push('overlapping sources');
  if (routeNow === 'recorded' && perLine.some((l) => l.n !== 1)) fails.push('a line did not play exactly one source');
  if (routeNow === 'recorded' && (P.html || d.stats.fallbacks)) fails.push('fell back to HTMLAudio');
  if (errors.length) fails.push('console errors');
  if (!P.says.length) fails.push('no lines were said');
  say(fails.length ? 'FAIL: ' + fails.join('; ') : 'OK');
  return fails.length;
}

// --steps: was each step's first line, and each guest-part line, decoded before it was due?
async function runSteps(browser, lang) {
  const p = await browser.newPage({ viewport: { width: 900, height: 600 } });
  const errors = [];
  p.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text());
  });
  p.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
  await p.addInitScript(instrument);
  await p.route(/three(\.min)?\.js/, (r) => r.fulfill({ path: path.resolve(__dirname, '../vendor/three.min.js'), contentType: 'application/javascript' }));
  await p.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await p.goto('file://' + path.resolve(html) + '#teacher=' + teacher);
  await p.waitForSelector('#teacherCards [data-id]');
  await p.click('#introContinue');
  await p.locator('#introGuide').waitFor();
  await p.selectOption('#introLanguage', lang);
  await p.check('#voiceStart');
  await p.click('#start');
  await p.evaluate((lang) => {
    const P = window.__probe,
      tts = window.__sado.tts,
      say = tts.say;
    tts.say = function (unit, o) {
      const text = typeof unit === 'string' ? unit : (lang === 'ja' && (unit.yomi || unit.ja)) || unit.en || '';
      P.says.push({ at: P.ctx ? P.ctx.currentTime : null, step: document.getElementById('stepTitle').textContent, text });
      return say.call(this, unit, o);
    };
    // headless software drawing gives only a few frames a second: keep the scene clock near real time
    setInterval(() => window.__sado.tick(0.05), 50);
  }, lang);
  const routeNow = await p.evaluate(() => window.__sado.tts.route(window.__sado.teacher()).engine);
  const rows = [];
  let seen = 0;
  // the lines said since the last call, each with the playback log entry made for it
  const collect = async (where) => {
    await p.waitForTimeout(600);
    const got = await p.evaluate((seen) => {
      const P = window.__probe,
        log = window.__sado.tts.audioDebug().log;
      return P.says.slice(seen).map((s) => {
        const e = log.filter((x) => x.key && x.key.includes(s.text.slice(0, 20))).pop() || {};
        return { step: s.step, text: s.text, cache: e.cache, delayMs: e.start != null && s.at != null ? Math.round((e.start - s.at) * 1000) : null };
      });
    }, seen);
    seen += got.length;
    got.forEach((g, k) => rows.push({ where: k ? where + ' (next)' : where, ...g }));
  };
  const saysNow = () => p.evaluate(() => window.__probe.says.length);
  const waitSay = (n) => p.waitForFunction((n) => window.__probe.says.length > n, n, { timeout: 60000, polling: 50 });
  for (let i = 0; i < 9; i++) {
    const n = await saysNow();
    if (i) await p.click('#next');
    await waitSay(n);
    await collect(`step ${i + 1} first line`);
  }
  // the guest part, at a person's pace
  const phase = () => p.evaluate(() => window.__sado.dbg().phase);
  const waitPhase = async (k) => {
    for (let j = 0; j < 200 && (await phase()) < k; j++) await p.waitForTimeout(150);
  };
  await p.click('#drink'); // greet with the fan
  await waitPhase(1);
  await collect('guest: the sweet');
  await p.waitForTimeout(1000);
  await p.click('#drink'); // take the sweet
  await waitPhase(2);
  await collect('guest: whisking');
  for (let k = 0; k < 400 && !(await p.$('#drink')); k++) {
    await p.keyboard.press(k % 2 ? 'ArrowLeft' : 'ArrowRight');
    await p.waitForTimeout(40);
  }
  await collect('guest: foam ready');
  await p.waitForTimeout(1000);
  for (let k = 0; k < 16; k++) {
    const d = await p.$('#drink');
    if (!d) break;
    const label = (await d.textContent()).trim();
    await d.click();
    await collect(`guest: after "${label}"`);
    await p.waitForTimeout(1200);
  }
  await p.close();
  const say = (...a) => console.log(...a);
  say(`=== ${teacher} · narration ${lang} · every step's first line and the guest part (route: ${routeNow})`);
  rows.forEach((r) => say(`  ${r.where.padEnd(28)} decoded ahead: ${String(r.cache || '-').padEnd(7)} | cue→sound ${r.delayMs == null ? '-' : r.delayMs + ' ms'} | ${r.text.slice(0, 50)}`));
  say('ERRORS', JSON.stringify(errors));
  const fails = [];
  const firsts = rows.filter((r) => / first line$/.test(r.where));
  if (firsts.length !== 9) fails.push(`expected 9 step first lines, got ${firsts.length}`);
  if (routeNow === 'recorded') {
    const late = rows.filter((r) => r.cache !== 'ready');
    if (late.length) fails.push(`${late.length} line(s) not decoded before they were due`);
  }
  if (errors.length) fails.push('console errors');
  say(fails.length ? 'FAIL: ' + fails.join('; ') : 'OK');
  return fails.length;
}

(async () => {
  const args = ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
  if (!gesturePolicy) args.push('--autoplay-policy=no-user-gesture-required');
  const browser = await chromium.launch({ args });
  let fails = 0;
  for (const lang of langs) fails += await (stepsMode ? runSteps : run)(browser, lang);
  await browser.close();
  if (fails) process.exit(2);
})().catch((e) => {
  console.error(String((e && e.stack) || e).slice(0, 800));
  process.exit(1);
});
