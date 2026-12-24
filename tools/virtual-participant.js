#!/usr/bin/env node
// A simulated participant: goes through the whole lesson the way a learner does and writes down what was confusing or broken.
//   node tools/virtual-participant.js <page.html or URL> --persona <id> --out <dir> [--speed 1] [--max-minutes 40] [--fast]
// Personas: tools/participant/personas.json (first-timer, phone-hurry, japanese-listener, keyboard-large-text, tea-club).
// Output in <dir>: report.html (one page for this run), findings.json (automatic findings), log.json (the time line),
// after-answers.md (the findings as a sheet for a reader who has answered), shots/NNN.png (all screenshots), audio/
// (measured clips), and the hand-out for a persona reader in a folder of its own: <dir>/handout/ (packet.md, the visit
// in the first person, and only the pictures it shows). --handout <dir> puts the hand-out elsewhere, under a neutral name.
// Other options: --no-pacer (let the lesson run at the speed this machine can draw it), --voices en-GB,ja-JP (the browser
// voices to stand in for when the browser has none), --real-voices (never stand in), --verbose (print the time line).
// Exit code: 0 the participant finished; 2 it gave up; 3 the run was cut short by its time limit; 4 the tool failed or
// the page did not load; 5 the test machine was too slow; 64 wrong usage. Only 0 and 2 say something about the page.
// What it is and is not: docs/virtual-participants.md. It is a pre-test that finds problems early; it does not replace
// a study with real learners.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');
const pageAgent = require('./participant/lib/page-agent.js');
const { Participant } = require('./participant/lib/flow.js');
const audioFacts = require('./participant/lib/audio-facts.js');
const { findings: makeFindings } = require('./participant/lib/findings.js');
const report = require('./participant/lib/report.js');

function parseArgs(argv) {
  const o = { target: null, persona: null, out: null, handout: null, speed: 1, maxMinutes: 40, fast: false, pacer: true, verbose: false, voices: ['en-GB', 'ja-JP'], realVoices: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--persona') o.persona = argv[++i];
    else if (a === '--out') o.out = argv[++i];
    else if (a === '--handout') o.handout = argv[++i];
    else if (a === '--speed') o.speed = Number(argv[++i]) || 1;
    else if (a === '--max-minutes') o.maxMinutes = Number(argv[++i]) || 40;
    else if (a === '--fast') o.fast = true;
    else if (a === '--no-pacer') o.pacer = false;
    else if (a === '--verbose') o.verbose = true;
    else if (a === '--voices') o.voices = argv[++i].split(',').filter(Boolean);
    else if (a === '--real-voices') o.realVoices = true;
    else if (!a.startsWith('--') && !o.target) o.target = a;
    else throw new Error('unknown option ' + a);
  }
  return o;
}
function usage(msg) {
  if (msg) console.error(msg);
  const ids = JSON.parse(fs.readFileSync(path.join(__dirname, 'participant/personas.json'), 'utf8')).personas.map((p) => p.id);
  console.error('usage: node tools/virtual-participant.js <page.html or URL> --persona <' + ids.join('|') + '> --out <dir> [--handout <dir>] [--speed 1] [--max-minutes 40] [--fast]');
  process.exit(64);
}

async function run(o) {
  const personas = JSON.parse(fs.readFileSync(path.join(__dirname, 'participant/personas.json'), 'utf8')).personas;
  const persona = personas.find((p) => p.id === o.persona);
  if (!o.target || !persona || !o.out) usage(!persona && o.persona ? `no persona called "${o.persona}"` : '');
  const outDir = path.resolve(o.out);
  fs.rmSync(path.join(outDir, 'shots'), { recursive: true, force: true });
  fs.rmSync(path.join(outDir, 'audio'), { recursive: true, force: true });
  fs.mkdirSync(path.join(outDir, 'shots'), { recursive: true });
  fs.mkdirSync(path.join(outDir, 'audio'), { recursive: true });
  fs.rmSync(path.join(outDir, 'packet.md'), { force: true }); // (the packet of an earlier version of the tool)
  const handDir = path.resolve(o.handout || path.join(outDir, 'handout'));
  const isUrl = /^https?:\/\//i.test(o.target);
  const url = isUrl ? o.target : 'file://' + path.resolve(o.target);
  if (!isUrl && !fs.existsSync(path.resolve(o.target))) usage('no such file: ' + o.target);

  const browser = await chromium.launch();
  const d = persona.device;
  // does this browser have speech voices of its own? (headless Chromium has none: then a silent stand-in keeps the timing)
  let ownVoices = 0;
  {
    const probe = await browser.newPage();
    ownVoices = await probe.evaluate(() => new Promise((res) => {
      const n = () => (window.speechSynthesis ? speechSynthesis.getVoices().length : 0);
      if (n()) return res(n());
      setTimeout(() => res(n()), 700);
    }));
    await probe.close();
  }
  const emulateSpeech = !o.realVoices && ownVoices === 0;
  const context = await browser.newContext({
    viewport: d.viewport,
    deviceScaleFactor: d.deviceScaleFactor || 1,
    hasTouch: !!d.touch,
    isMobile: !!d.touch,
    reducedMotion: d.reducedMotion ? 'reduce' : 'no-preference',
    locale: 'en-GB',
    userAgent: d.touch ? 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36' : undefined,
  });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  let P = null;
  const errors = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    // the web fonts are blocked by this tool (see below): their failed requests are not the page's fault
    if (/Failed to load resource/.test(text) && /fonts\.(googleapis|gstatic)|ERR_FAILED|ERR_BLOCKED/.test(text + (m.location().url || ''))) return;
    errors.push({ t: Date.now(), kind: 'console', text: text.slice(0, 500), url: (m.location().url || '').slice(0, 200) });
  });
  page.on('pageerror', (e) => errors.push({ t: Date.now(), kind: 'exception', text: String(e.message || e).slice(0, 500) }));
  await page.addInitScript(pageAgent, { pacerHz: o.pacer ? 24 : 0, drawHz: 4, emulateSpeech, voices: o.voices, focusMarks: persona.input === 'keyboard' });
  // the 3D library comes from a CDN: the same file is served from vendor/ so that the run needs no internet; web fonts are
  // not loaded (a learner who is offline, and the published site, see the fallback fonts too)
  // The participant never follows a link out of the lesson (flow.js). Behind that rule there is a second lock: a request
  // to any host other than the page's own is refused and written into the log, and a new tab or window is closed at once.
  // (The page's own machine, 127.0.0.1 or localhost, is let through: the lesson may look there for a local voice engine.)
  const home = isUrl ? new URL(url).host : '',
    guard = { blocked: [], newPages: 0 },
    local = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;
  await context.route('**/*', (r) => {
    let u;
    try {
      u = new URL(r.request().url());
    } catch (e) {
      return r.continue();
    }
    if (!/^https?:$/.test(u.protocol) || u.host === home || local.test(u.host)) return r.continue();
    if (/cdnjs\.cloudflare\.com$/.test(u.host) && /three(\.min)?\.js$/.test(u.pathname)) return r.fulfill({ path: path.resolve(__dirname, '../vendor/three.min.js'), contentType: 'application/javascript' });
    if (!/^fonts\.(googleapis|gstatic)\.com$/.test(u.host)) {
      const e = guard.blocked.find((x) => x.host === u.host);
      if (e) e.count++;
      else guard.blocked.push({ host: u.host, count: 1, t: P ? Math.round(P.t() * 10) / 10 : 0, kind: r.request().resourceType() });
    }
    return r.abort();
  });
  context.on('page', (p) => {
    if (p === page) return;
    guard.newPages++;
    p.close().catch(() => {});
  });

  P = new Participant({ page, cdp, persona, outDir, opts: { fast: o.fast, speed: o.speed, maxMinutes: o.maxMinutes, verbose: o.verbose } });
  const browserVersion = browser.version();
  P.log.meta = {
    tool: 'virtual-participant',
    persona: persona.id,
    who: persona.who,
    personaSettings: persona,
    page: isUrl ? o.target : path.resolve(o.target),
    started: new Date().toISOString(),
    mode: o.fast ? 'fast (smoke test: waits shortened, timing findings not meaningful)' : 'real time',
    fast: o.fast,
    speed: o.speed,
    maxMinutes: o.maxMinutes,
    browser: 'Chromium ' + browserVersion + ' (headless, software renderer)',
    device: d,
    input: persona.input,
    pacer: o.pacer ? 'on: the lesson clock is kept at wall-clock pace; the picture is drawn a few times a second' : 'off',
    browserVoice: emulateSpeech ? `stand-in (this browser has no speech voices): silent, nominal length, voices ${o.voices.join(', ')}` : ownVoices ? `the browser's own (${ownVoices} voices)` : 'none',
    honesty: 'A simulated participant is not a person. It cannot hear, feel presence or be bored. Everything here is a recorded fact: a screenshot, a caption, a measured time or a fact about the page. This is a pre-test that finds problems early; it does not replace a study with real learners.',
    handoutNote: o.handout ? 'a folder of its own, given with --handout' : 'the folder handout/ beside this report',
  };
  P.log.machine.loadAtStart = os.loadavg().map((x) => Math.round(x * 100) / 100);
  P.log.guard = guard;
  let crashed = null;
  // loading the page: one more try when the first one fails or takes longer than 45 s (a busy machine, a slow server)
  let loaded = false;
  for (let attempt = 1; attempt <= 2 && !loaded; attempt++) {
    try {
      await page.goto(url, { waitUntil: 'load', timeout: 45000 });
      loaded = true;
    } catch (e) {
      P.note('load-failed', { what: `the page did not load at try ${attempt}: ${String(e.message || e).split('\n')[0].slice(0, 200)}` });
      if (attempt === 2) {
        crashed = e;
        P.note('tool-error', { what: 'the page could not be loaded in two tries, so there was no visit' });
      } else await new Promise((r) => setTimeout(r, 2000));
    }
  }
  P.log.meta.loadTries = loaded && !P.log.events.some((e) => e.type === 'load-failed') ? 1 : 2;
  P.t0 = Date.now();
  if (loaded) {
    try {
      await P.run();
    } catch (e) {
      crashed = e;
      P.note('tool-error', { what: 'the tool itself failed: ' + String((e && e.stack) || e).slice(0, 600) });
    }
  }
  const log = P.log;
  if (crashed) log.meta.toolError = String((crashed && crashed.message) || crashed).split('\n')[0].slice(0, 300);
  log.machine.loadAtEnd = os.loadavg().map((x) => Math.round(x * 100) / 100);
  log.meta.seconds = Math.round(P.t() * 10) / 10;
  log.errors = errors.map((e) => Object.assign(e, { t: Math.round((e.t - P.t0) / 100) / 10 }));
  // ---- the recorded clips and the played signal, for loudness and bitrate
  const clips = [],
    captures = [];
  try {
    await page.evaluate((ids) => window.__vp.wantClips(ids), [...P.clipWanted]);
    for (let guard = 0; guard < 200; guard++) {
      const got = await page.evaluate(() => window.__vp.takeClips(4));
      if (!got.length) break;
      for (const c of got) {
        const buf = Buffer.from(c.b64, 'base64');
        const ext = buf.subarray(0, 4).toString('latin1') === 'RIFF' ? 'wav' : buf.subarray(0, 4).toString('latin1') === 'OggS' ? 'ogg' : 'mp3';
        const file = path.join(outDir, 'audio', c.id + '.' + ext);
        fs.writeFileSync(file, buf);
        clips.push({ id: c.id, file });
      }
    }
  } catch (e) {
    P.note('tool-error', { what: 'could not read the clip bytes from the page: ' + String(e).slice(0, 200) });
  }
  for (const c of P.pcm) {
    const file = path.join(outDir, 'audio', 'played-line-' + c.line + '.wav');
    audioFacts.writeWav(file, Buffer.from(c.b64, 'base64'), c.rate);
    captures.push({ line: c.line, file });
  }
  await browser.close();
  log.narration = [...P.narr.values()].sort((a, b) => a.id - b.id);
  log.audio.facts = audioFacts.analyse({ clips, captures, lines: log.narration });
  // the captured signal is only needed for the measurement: keep three files as samples
  captures.slice(3).forEach((c) => fs.rmSync(c.file, { force: true }));
  log.meta.shots = log.shots.length;
  log.focus = P.focusSeen || {};
  const findings = makeFindings(log, persona);
  log.meta.outcome = findings.summary.outcome;
  fs.writeFileSync(path.join(outDir, 'log.json'), JSON.stringify(log, null, 1));
  fs.writeFileSync(path.join(outDir, 'findings.json'), JSON.stringify(findings, null, 1));
  const packet = report.packet(log, persona, findings);
  // the hand-out for a persona reader: a folder of its own that holds the packet and only the pictures it shows
  // (nothing in it names the page, the build or the tool's verdicts)
  fs.rmSync(path.join(handDir, 'shots'), { recursive: true, force: true });
  fs.mkdirSync(path.join(handDir, 'shots'), { recursive: true });
  fs.writeFileSync(path.join(handDir, 'packet.md'), packet.text);
  for (const n of packet.shots) {
    const f = String(n).padStart(3, '0') + '.png';
    if (fs.existsSync(path.join(outDir, 'shots', f))) fs.copyFileSync(path.join(outDir, 'shots', f), path.join(handDir, 'shots', f));
  }
  fs.writeFileSync(path.join(outDir, 'after-answers.md'), report.sheet(log, persona, findings));
  fs.writeFileSync(path.join(outDir, 'report.html'), report.html(log, persona, findings, packet));
  const sev = (s) => findings.findings.filter((f) => f.severity === s).length,
    S = findings.summary,
    m = S.machine;
  console.log(`${persona.id}: ${S.outcome} | ${S.reached} | ${log.meta.seconds} s | findings: ${sev('critical')} critical, ${sev('high')} high, ${sev('medium')} medium, ${sev('low')} low, ${sev('info')} info | ${log.shots.length} screenshots (${packet.shots.length} in the hand-out)`);
  console.log(`machine: ${m.cpus} cores, load ${m.load ? m.load.start + ' at the start, at most ' + m.load.highest : '?'} | lesson clock ${m.clock ? Math.round(m.clock.lowest * 100) + ' to ' + Math.round(m.clock.highest * 100) + ' % of real time' : 'not measured'}, longest hold-up ${m.longestHoldUpMs == null ? '?' : m.longestHoldUpMs + ' ms'} | ${S.timedFindingsNotReliable} of ${S.timedFindings} timed findings marked not reliable`);
  if (S.outcome !== 'finished') console.log('outcome: ' + S.outcomeText);
  console.log('out: ' + outDir);
  console.log('hand-out for a persona reader: ' + handDir);
  if (crashed) console.error(String((crashed && crashed.stack) || crashed).slice(0, 1500));
  process.exitCode = S.exitCode;
}

if (require.main === module) {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    usage(e.message);
  }
  run(o).catch((e) => {
    console.error(String((e && e.stack) || e).slice(0, 2000));
    process.exit(4);
  });
}
module.exports = { run, parseArgs };
