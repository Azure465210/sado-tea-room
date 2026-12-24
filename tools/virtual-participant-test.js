#!/usr/bin/env node
// Checks the simulated participant itself, in two halves.
//   1. Clean runs: every persona goes through each build given (quick runs) and must come out at the end card with every
//      task of "Your turn" done, without getting stuck, giving up, a tool error or a run cut short.
//   2. Seeded faults: copies of the FIRST build with one fault each are served, the participant is sent through them, and
//      every fault must produce its finding, while the unpatched build must not. A fault case also fails when its run did
//      not get as far as the fault.
//   node tools/virtual-participant-test.js [page.html ...] [--only name,name] [--jobs 2] [--dir <folder>] [--keep]
//                                          [--clean-only] [--faults-only]
// Pages: built pages on disk (default dist/sado-tea-room.html). Give more than one to check the tool against every build
// under study, for example the live site's build and the newest one:
//   node tools/virtual-participant-test.js dist/sado-tea-room.html /path/to/main/dist/online/index.html --clean-only
// Faults (each is injected into a copy of the page; the build's own files are never changed):
//   next-hidden        the lesson's Next button is hidden                      -> stuck (and a missing control)
//   caption-flash      every caption line is removed 0.3 s after it appears    -> caption-too-short, severity high
//   no-whisk-hint      the whisking instruction and its hint are removed       -> stuck in the last step
//   tiny-control       the Repeat button is shrunk to 20 px (phone persona)    -> small-touch-target lists a 20 px control
//   pale-caption       captions are drawn light grey on the light panel        -> caption-contrast
//   drink-covered      a box lies over the Drink button                        -> control-covered or control-blocked for "Drink"
//   silent-voice       every narration clip is replaced by silence             -> silent-narration
//   dead-question      the questions swallow their clicks                      -> dead-click on a question (while captions run)
//   next-untabbable    Next is taken out of the Tab order (keyboard persona)   -> keyboard-unreachable names Next, critical
//   answer-box-cut     the box of the answers is made 96 px high               -> answer-cut-off
//   back-only-window   a window appears whose only button is "Back to the lesson" -> left by that button, no stuck moment
// pale-caption and silent-voice are seeded into one copy (they do not touch the flow). Not part of npm test: one build
// takes about a quarter of an hour and needs a browser. Exit code 1 when a check fails.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const argv = process.argv.slice(2);
const VALUE = new Set(['--only', '--jobs', '--dir']);
const opt = (name, dflt) => {
  const i = argv.indexOf('--' + name);
  return i < 0 ? dflt : argv[i + 1];
};
const given = [];
for (let i = 0; i < argv.length; i++) {
  if (VALUE.has(argv[i])) i++;
  else if (!argv[i].startsWith('--')) given.push(argv[i]);
}
const pages = (given.length ? given : [path.join(__dirname, '../dist/sado-tea-room.html')]).map((p) => path.resolve(p));
const only = opt('only', '') ? opt('only', '').split(',') : null;
const jobs = Math.max(1, Number(opt('jobs', 2)) || 2);
const keep = argv.includes('--keep');
const cleanOnly = argv.includes('--clean-only'),
  faultsOnly = argv.includes('--faults-only');

// ---- the seeded faults: small scripts and styles that find their target by what it says on screen
const inLesson = `(el) => !el.closest('[role=dialog], [aria-modal=true], dialog')`;
const every = (fn) => `setInterval(${fn}, 60);`;
const FAULTS = {
  'next-hidden': {
    script: every(`() => { const ok = ${inLesson}; for (const b of document.querySelectorAll('button')) if (b.textContent.trim() === 'Next' && ok(b)) b.style.setProperty('display', 'none', 'important'); }`),
  },
  'caption-flash': {
    script: `addEventListener('DOMContentLoaded', () => { const ok = ${inLesson}; for (const live of document.querySelectorAll('[aria-live]')) { if (!ok(live)) continue; let timer = 0; new MutationObserver(() => { if (!live.textContent.trim()) return; clearTimeout(timer); timer = setTimeout(() => { live.textContent = ''; }, 300); }).observe(live, { childList: true, characterData: true, subtree: true }); } });`,
  },
  'no-whisk-hint': {
    script: every(`() => { const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) { if (n.parentElement.closest('script, style')) continue; if (/move your pointer|arrow keys/i.test(n.nodeValue) && n.nodeValue.length < 400) n.nodeValue = ''; } }`),
  },
  'tiny-control': {
    script: every(`() => { const ok = ${inLesson}; for (const b of document.querySelectorAll('button')) if (b.textContent.trim() === 'Repeat' && ok(b)) b.style.cssText += ';width:20px!important;height:20px!important;min-width:0!important;padding:0!important;overflow:hidden!important;font-size:8px!important;box-sizing:border-box!important'; }`),
  },
  'pale-caption': {
    style: `[aria-live]{color:#cfcfc6 !important}`,
  },
  'drink-covered': {
    script: every(`() => { let cover = document.getElementById('seeded-cover'); const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Drink'); if (!b) { if (cover) cover.remove(); return; } if (!cover) { cover = document.createElement('div'); cover.id = 'seeded-cover'; cover.textContent = 'notice'; cover.style.cssText = 'position:fixed;z-index:99999;background:#d9d2c0;color:#6b6457;font:12px sans-serif;display:grid;place-items:center;border-radius:8px'; document.body.appendChild(cover); } const r = b.getBoundingClientRect(); cover.style.left = r.left - 6 + 'px'; cover.style.top = r.top - 6 + 'px'; cover.style.width = r.width + 12 + 'px'; cover.style.height = r.height + 12 + 'px'; }`),
  },
  'silent-voice': {
    // Web Audio: decoded clips are emptied; HTMLAudio: every clip is swapped for two seconds of silence
    script: `(() => { const B = window.BaseAudioContext; if (B) { const d = B.prototype.decodeAudioData; const mute = (ab) => { try { for (let c = 0; c < ab.numberOfChannels; c++) ab.getChannelData(c).fill(0); } catch (e) {} return ab; }; B.prototype.decodeAudioData = function (buf, ok, err) { const p = d.call(this, buf, (ab) => ok && ok(mute(ab)), err); return p && p.then ? p.then(mute) : p; }; }
      const wav = (() => { const n = 16000, b = new Uint8Array(44 + n); const s = (o, t) => { for (let i = 0; i < t.length; i++) b[o + i] = t.charCodeAt(i); }; const u32 = (o, v) => { b[o] = v & 255; b[o + 1] = (v >> 8) & 255; b[o + 2] = (v >> 16) & 255; b[o + 3] = (v >> 24) & 255; }; s(0, 'RIFF'); u32(4, 36 + n); s(8, 'WAVEfmt '); u32(16, 16); b[20] = 1; b[22] = 1; u32(24, 8000); u32(28, 8000); b[32] = 1; b[34] = 8; s(36, 'data'); u32(40, n); b.fill(128, 44); let bin = ''; for (let i = 0; i < b.length; i++) bin += String.fromCharCode(b[i]); return 'data:audio/wav;base64,' + btoa(bin); })();
      const A = window.Audio; window.Audio = function (src) { return new A(src && /^data:audio/.test(src) ? wav : src); }; window.Audio.prototype = A.prototype; })();`,
  },
  'dead-question': {
    // a dead button: the questions take the click and do nothing with it
    script: `addEventListener('click', (e) => { const b = e.target.closest && e.target.closest('button'); if (b && /\\?\\s*$/.test(b.textContent)) { e.stopImmediatePropagation(); e.preventDefault(); } }, true);`,
  },
  'next-untabbable': {
    script: every(`() => { const ok = ${inLesson}; for (const b of document.querySelectorAll('button')) if (b.textContent.trim() === 'Next' && ok(b)) b.tabIndex = -1; }`),
  },
  'answer-box-cut': {
    // the box that holds the questions (and shows the answers) is made low and scrolling
    script: every(`() => { const b = [...document.querySelectorAll('button')].find((x) => /\\?\\s*$/.test(x.textContent) && x.getBoundingClientRect().height > 0); const box = b && (b.closest('aside, section') || b.parentElement.parentElement); if (box) box.style.cssText += ';max-height:96px!important;overflow:auto!important'; }`),
  },
  'back-only-window': {
    // once, four seconds into the first step: a window in front whose only button is "Back to the lesson"
    script: `(() => { let since = 0, done = false; setInterval(() => { if (done) return; const lesson = [...document.querySelectorAll('span, div, h1, h2, h3')].some((e) => /^Step 1\\b/.test(e.textContent.trim()) && e.getBoundingClientRect().height > 0) && !document.querySelector('[role=dialog]:not([hidden]) [aria-modal], [aria-modal=true]:not([hidden])')?.getBoundingClientRect().height; if (!lesson) { since = 0; return; } if (!since) since = Date.now(); if (Date.now() - since < 4000) return; done = true; const d = document.createElement('dialog'); d.setAttribute('aria-labelledby', 'seeded-note-h'); d.style.cssText = 'padding:20px 24px;border:1px solid #999;border-radius:12px;max-width:420px;font:16px sans-serif;background:#fff;color:#222'; d.innerHTML = '<h2 id="seeded-note-h" style="margin:0 0 8px;font-size:18px">A note</h2><p style="margin:0 0 14px">This note has nothing to go on with. It can only be left.</p><button type="button" style="padding:8px 14px;font:inherit">Back to the lesson</button>'; document.body.appendChild(d); d.querySelector('button').addEventListener('click', () => d.close()); d.addEventListener('close', () => d.remove()); d.showModal(); }, 200); })();`,
  },
};

// ---- what is checked
const has = (f, type, test) => f.findings.some((x) => x.type === type && (!test || test(x)));
const tinyRepeat = (f) => has(f, 'small-touch-target', (x) => (x.items || []).some((i) => Math.min(i.width, i.height) <= 22 && /Repeat/.test(i.name)));
const deadQuestion = (f) => has(f, 'dead-click', (x) => /\?”?$/.test(x.title));
// every clean run, whatever the persona: it must get through
const CLEAN_ALL = [
  ['the outcome is “finished” (exit code 0)', (f, r) => f.summary.outcome === 'finished' && r.code === 0],
  ['the end card is reached', (f) => f.summary.endCardReached],
  ['every task of “Your turn” is done', (f) => f.summary.stages.length >= 3 && f.summary.stages.every((s) => s.done)],
  ['no stuck moment', (f) => !has(f, 'stuck')],
  ['no giving up, no blocked task', (f) => !has(f, 'gave-up') && !has(f, 'task-blocked')],
  ['no tool error and no run cut short', (f) => !has(f, 'tool-error') && !has(f, 'run-cut-short')],
  ['no request left the lesson', (f) => !has(f, 'left-the-lesson')],
];
// what a clean run must NOT show (the same checks the faulty runs must pass), per persona
const MUST_NOT = {
  'first-timer': [
    ['missing-control', (f) => has(f, 'missing-control')],
    ['caption-too-short (high)', (f) => has(f, 'caption-too-short', (x) => x.severity === 'high')],
    ['caption-contrast', (f) => has(f, 'caption-contrast')],
    ['silent-narration', (f) => has(f, 'silent-narration')],
    ['control-covered', (f) => has(f, 'control-covered') || has(f, 'control-blocked')],
    ['dead-click on a question', deadQuestion],
    ['answer-cut-off', (f) => has(f, 'answer-cut-off')],
  ],
  'phone-hurry': [['small-touch-target for a 20 px Repeat button', tinyRepeat]],
  'keyboard-large-text': [['keyboard-unreachable', (f) => has(f, 'keyboard-unreachable', (x) => /Next/.test(x.detail))]],
};
const PERSONAS = ['first-timer', 'phone-hurry', 'japanese-listener', 'keyboard-large-text', 'tea-club'];
const stepsSeen = (f, n) => f.summary.stepsReached.includes(n);
const FAULT_RUNS = [
  { name: 'next-hidden', faults: ['next-hidden'], persona: 'first-timer', minutes: 3, reached: (f) => stepsSeen(f, 1), expect: [['stuck', (f) => has(f, 'stuck')], ['missing-control', (f) => has(f, 'missing-control', (x) => /Next/.test(x.detail))]] },
  { name: 'caption-flash', faults: ['caption-flash'], persona: 'first-timer', reached: (f) => f.summary.captionLines >= 3, expect: [['caption-too-short (high)', (f) => has(f, 'caption-too-short', (x) => x.severity === 'high')]] },
  { name: 'no-whisk-hint', faults: ['no-whisk-hint'], persona: 'first-timer', reached: (f) => stepsSeen(f, f.summary.stepsExpected) && f.summary.stages.length >= 2, expect: [['stuck in the last step', (f) => has(f, 'stuck', (x) => x.step === f.summary.stepsExpected)]] },
  { name: 'tiny-control', faults: ['tiny-control'], persona: 'phone-hurry', reached: (f) => stepsSeen(f, 1), expect: [['small-touch-target of 20 px', tinyRepeat]] },
  { name: 'pale-and-silent', faults: ['pale-caption', 'silent-voice'], persona: 'first-timer', reached: (f) => f.summary.captionLines >= 3 && f.summary.spokenLines >= 1, expect: [['caption-contrast', (f) => has(f, 'caption-contrast')], ['silent-narration', (f) => has(f, 'silent-narration')]] },
  { name: 'drink-covered', faults: ['drink-covered'], persona: 'first-timer', minutes: 6, reached: (f) => f.summary.stages.some((s) => /\bdrink\b/i.test(s.instruction + ' ' + s.readable)), expect: [['Drink covered or blocked', (f) => has(f, 'control-covered', (x) => /Drink/.test(x.title)) || has(f, 'control-blocked', (x) => /Drink/.test(x.title))], ['the run was not ended by the time limit', (f) => f.summary.outcome !== 'time-limit']] },
  { name: 'dead-question', faults: ['dead-question'], persona: 'first-timer', reached: (f, log) => log.actions.some((a) => /\?$/.test(a.label)), expect: [['dead-click on a question', deadQuestion]] },
  { name: 'next-untabbable', faults: ['next-untabbable'], persona: 'keyboard-large-text', minutes: 3, reached: (f) => stepsSeen(f, 1), expect: [['keyboard-unreachable names Next (critical)', (f) => has(f, 'keyboard-unreachable', (x) => /Next/.test(x.detail) && x.severity === 'critical')]] },
  { name: 'answer-box-cut', faults: ['answer-box-cut'], persona: 'first-timer', reached: (f, log) => log.actions.some((a) => /\?$/.test(a.label)), expect: [['answer-cut-off', (f) => has(f, 'answer-cut-off')]] },
  {
    name: 'back-only-window',
    faults: ['back-only-window'],
    persona: 'first-timer',
    reached: (f, log) => log.events.some((e) => e.type === 'window' && /A note/.test(e.heading)),
    expect: [
      ['left by “Back to the lesson”', (f, log) => log.actions.some((a) => /Back to the lesson/.test(a.label) && a.changed)],
      ['no stuck moment', (f) => !has(f, 'stuck')],
      ['the end card is reached', (f) => f.summary.endCardReached],
    ],
  },
];

function patched(html, faults) {
  let head = '',
    body = '';
  for (const name of faults) {
    const f = FAULTS[name];
    if (f.style) head += `<style data-seeded-fault="${name}">${f.style}</style>\n`;
    if (f.script) body += `<script data-seeded-fault="${name}">${f.script}</script>\n`;
  }
  if (!faults.length) return html;
  let out = html.replace(/<\/head>/i, () => head + '</head>');
  // before the page's own scripts, so that a fault is in place from the first moment
  out = out.replace(/<body[^>]*>/i, (m) => m + '\n' + body);
  return out;
}
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8', '.mp4': 'video/mp4' };

async function main() {
  for (const p of pages) {
    if (!fs.existsSync(p)) {
      console.error(`no such page: ${p}\nBuild it first (npm run build) or pass the path of a built page.`);
      process.exit(64);
    }
  }
  // the patched copies and the runs' outputs: a temporary folder, or the one given with --dir (then it is kept)
  const dirGiven = opt('dir', null);
  const dir = dirGiven ? path.resolve(dirGiven) : fs.mkdtempSync(path.join(os.tmpdir(), 'vp-selftest-'));
  fs.mkdirSync(dir, { recursive: true });
  // ---- the runs: clean ones for every build and persona, faulty ones on the first build
  const runs = [];
  pages.forEach((page, i) => {
    if (!faultsOnly) for (const persona of PERSONAS) runs.push({ name: `build${i + 1}-clean-${persona}`, short: `clean-${persona}`, build: i, faults: [], persona, clean: true, minutes: 6 });
  });
  if (!cleanOnly) for (const r of FAULT_RUNS) runs.push(Object.assign({ build: 0, short: r.name }, r));
  const chosen = runs.filter((r) => !only || only.includes(r.short) || only.includes(r.name));
  const htmlOf = pages.map((p) => fs.readFileSync(p, 'utf8'));
  for (const r of chosen) {
    fs.mkdirSync(path.join(dir, 'b' + (r.build + 1)), { recursive: true });
    fs.writeFileSync(path.join(dir, 'b' + (r.build + 1), r.name + '.html'), patched(htmlOf[r.build], r.faults));
  }
  // serve the copies over http, as a learner gets the page; files beside a build (its 3D library) come from its own folder
  const server = http.createServer((req, res) => {
    const m = /^\/b(\d+)\/(.+)$/.exec(decodeURIComponent(req.url.split('?')[0]));
    const send = (file) => {
      res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
      fs.createReadStream(file).pipe(res);
    };
    if (m && pages[m[1] - 1]) {
      const copy = path.join(dir, 'b' + m[1], path.basename(m[2])),
        root = path.dirname(pages[m[1] - 1]),
        beside = path.resolve(root, m[2]);
      if (/\.html$/.test(m[2]) && !m[2].includes('/') && fs.existsSync(copy)) return send(copy);
      if (beside.startsWith(root + path.sep) && fs.existsSync(beside) && fs.statSync(beside).isFile()) return send(beside);
    }
    res.writeHead(404);
    res.end('not found');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  console.log('self-test of the simulated participant');
  pages.forEach((p, i) => console.log(`  build ${i + 1}: ${path.relative(process.cwd(), p) || p}${i === 0 && !cleanOnly ? ' (the seeded faults go into copies of this one)' : ''}`));
  console.log(`${chosen.length} quick runs, ${jobs} at a time; copies served from http://127.0.0.1:${port}/ (${dir}); load average ${os.loadavg()[0].toFixed(2)} on ${os.cpus().length} cores`);
  const results = new Map();
  const runOne = (r) =>
    new Promise((resolve) => {
      const out = path.join(dir, 'out-' + r.name);
      const t0 = Date.now();
      const child = spawn(process.execPath, [path.join(__dirname, 'virtual-participant.js'), `http://127.0.0.1:${port}/b${r.build + 1}/${r.name}.html`, '--persona', r.persona, '--out', out, '--fast', '--max-minutes', String(r.minutes || 5)], { stdio: ['ignore', 'pipe', 'pipe'] });
      let text = '';
      child.stdout.on('data', (d) => (text += d));
      child.stderr.on('data', (d) => (text += d));
      child.on('close', (code) => {
        let findings = null,
          log = null;
        try {
          findings = JSON.parse(fs.readFileSync(path.join(out, 'findings.json'), 'utf8'));
          log = JSON.parse(fs.readFileSync(path.join(out, 'log.json'), 'utf8'));
        } catch (e) {}
        results.set(r.name, { code, findings, log, text, seconds: Math.round((Date.now() - t0) / 1000), out });
        console.log(`  ran ${r.name.padEnd(34)} ${String(Math.round((Date.now() - t0) / 1000)).padStart(4)} s  exit ${code}  ${findings ? findings.summary.outcome + '; ' + findings.summary.reached : 'NO FINDINGS FILE'}`);
        resolve();
      });
    });
  const queue = chosen.slice();
  await Promise.all(
    Array.from({ length: jobs }, async () => {
      while (queue.length) await runOne(queue.shift());
    })
  );
  server.close();

  // ---- the checks
  let failed = 0,
    count = 0;
  const line = (ok, text) => {
    count++;
    if (!ok) failed++;
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${text}`);
  };
  console.log('\nchecks');
  for (const r of chosen) {
    const res = results.get(r.name);
    if (!res.findings || !res.log) {
      line(false, `${r.name}: the run produced no findings.json\n${res.text.slice(-600)}`);
      continue;
    }
    const f = res.findings,
      log = res.log;
    if (r.clean) {
      for (const [what, test] of CLEAN_ALL) line(!!test(f, res), `${r.name}: ${what}${test(f, res) ? '' : ` (${f.summary.outcome}; ${f.summary.reached}; ${f.findings.filter((x) => ['stuck', 'gave-up', 'task-blocked', 'tool-error', 'run-cut-short', 'left-the-lesson'].includes(x.type)).map((x) => x.title).join(' | ')})`}`);
      for (const [what, test] of MUST_NOT[r.persona] || []) line(!test(f), `${r.name}: unpatched page shows no “${what}”`);
      // the hand-out must hold the packet and its pictures only, and must not give away how the page is built, which
      // build it is, or what the tool concluded
      try {
        const hand = path.join(res.out, 'handout'),
          packet = fs.readFileSync(path.join(hand, 'packet.md'), 'utf8');
        const leak = /file:\/\/|127\.0\.0\.1|__sado|debug hook|HTMLAudio|Web Audio|media-element|web-audio|\bclip\d+\b|#[a-z]+[A-Z][A-Za-z]*\b|\.html\b|the line I used|threshold|\bseverity\b|\[(critical|high|medium|low)\]/.exec(packet);
        line(!leak, `${r.name}: the packet names no file, address, element id, internal part or verdict${leak ? ` (found “${leak[0]}”)` : ''}`);
        const embeds = packet.match(/!\[picture \d+\]/g) || [],
          pictures = new Set(embeds).size;
        line(pictures >= 20 && pictures <= 70 && embeds.length === pictures, `${r.name}: the packet shows between 20 and 70 pictures, each of them once (${pictures} pictures, shown ${embeds.length} times; a real-time run aims at 40 to 70)`);
        const extra = fs.readdirSync(hand).filter((x) => x !== 'packet.md' && x !== 'shots'),
          shown = new Set((packet.match(/shots\/\d+\.png/g) || []).map((x) => x.slice(6))),
          inFolder = fs.readdirSync(path.join(hand, 'shots'));
        line(!extra.length && inFolder.every((x) => shown.has(x)) && [...shown].every((x) => inFolder.includes(x)), `${r.name}: the hand-out folder holds packet.md and exactly the pictures it shows (${inFolder.length})`);
      } catch (e) {
        line(false, `${r.name}: no hand-out (${e.message})`);
      }
    } else {
      const got = !!r.reached(f, log);
      line(got, `${r.name}: the run got as far as the seeded fault${got ? '' : ` (${f.summary.outcome}; ${f.summary.reached})`}`);
      for (const [what, test] of r.expect) line(got && !!test(f, log), `${r.name}: seeded fault produces “${what}”`);
    }
  }
  console.log(failed ? `\n${failed} of ${count} check(s) FAILED` : `\nall ${count} checks passed`);
  if (failed || keep || dirGiven) console.log(`outputs kept in ${dir}`);
  else fs.rmSync(dir, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(String((e && e.stack) || e));
  process.exit(1);
});
