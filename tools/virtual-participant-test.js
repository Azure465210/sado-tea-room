#!/usr/bin/env node
// Proves that the simulated participant's findings are not vacuous: it serves copies of a build with one seeded fault each,
// sends the participant through them (quick runs), and checks that every fault produces its finding and that the
// unpatched build does not.
//   node tools/virtual-participant-test.js [dist/sado-tea-room.html] [--only name,name] [--jobs 2] [--dir <folder>] [--keep]
// Faults (each is injected into a copy of the page; the build's own files are never changed):
//   next-hidden        the lesson's Next button is hidden                      -> stuck (and a missing control)
//   caption-flash      every caption line is removed 0.3 s after it appears    -> caption-too-short, severity high
//   no-whisk-hint      the whisking instruction and its hint are removed       -> stuck in the last step
//   tiny-control       the Repeat button is shrunk to 20 px (phone persona)    -> small-touch-target lists a 20 px control
//   pale-caption       captions are drawn light grey on the light panel        -> caption-contrast
//   drink-covered      a box lies over the Drink button                        -> control-covered or control-blocked for "Drink"
//   silent-voice       every narration clip is replaced by silence             -> silent-narration
// pale-caption and silent-voice are seeded into one copy (they do not touch the flow). Not part of npm test: it needs
// about ten minutes and a browser. Exit code 1 when a check fails.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const argv = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = argv.indexOf('--' + name);
  return i < 0 ? dflt : argv[i + 1];
};
const page = path.resolve(argv[0] && !argv[0].startsWith('--') ? argv[0] : path.join(__dirname, '../dist/sado-tea-room.html'));
const only = opt('only', '') ? opt('only', '').split(',') : null;
const jobs = Math.max(1, Number(opt('jobs', 2)) || 2);
const keep = argv.includes('--keep');

// ---- the seeded faults: small scripts and styles that find their target by what it says on screen
const inLesson = `(el) => !el.closest('[role=dialog], [aria-modal=true]')`;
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
};

// ---- the runs: which page copy, which persona, and what must (or must not) be found
const has = (f, type, test) => f.findings.some((x) => x.type === type && (!test || test(x)));
const RUNS = [
  { name: 'clean-laptop', faults: [], persona: 'first-timer', clean: true },
  { name: 'clean-phone', faults: [], persona: 'phone-hurry', clean: true },
  { name: 'next-hidden', faults: ['next-hidden'], persona: 'first-timer', minutes: 3, expect: [['stuck', (f) => has(f, 'stuck')], ['missing-control', (f) => has(f, 'missing-control', (x) => /Next/.test(x.detail))]] },
  { name: 'caption-flash', faults: ['caption-flash'], persona: 'first-timer', expect: [['caption-too-short (high)', (f) => has(f, 'caption-too-short', (x) => x.severity === 'high')]] },
  { name: 'no-whisk-hint', faults: ['no-whisk-hint'], persona: 'first-timer', expect: [['stuck in the last step', (f) => has(f, 'stuck', (x) => x.step === f.summary.stepsExpected)]] },
  { name: 'tiny-control', faults: ['tiny-control'], persona: 'phone-hurry', expect: [['small-touch-target of 20 px', (f) => has(f, 'small-touch-target', (x) => (x.items || []).some((i) => Math.min(i.width, i.height) <= 22 && /Repeat/.test(i.name)))]] },
  { name: 'pale-and-silent', faults: ['pale-caption', 'silent-voice'], persona: 'first-timer', expect: [['caption-contrast', (f) => has(f, 'caption-contrast')], ['silent-narration', (f) => has(f, 'silent-narration')]] },
  { name: 'drink-covered', faults: ['drink-covered'], persona: 'first-timer', expect: [['Drink covered or blocked', (f) => has(f, 'control-covered', (x) => /Drink/.test(x.title)) || has(f, 'control-blocked', (x) => /Drink/.test(x.title))]] },
];
// what a clean run must NOT show (the same checks the faulty runs must pass), per persona
const MUST_NOT = {
  'first-timer': [
    ['stuck', (f) => has(f, 'stuck')],
    ['missing-control', (f) => has(f, 'missing-control')],
    ['gave-up', (f) => has(f, 'gave-up')],
    ['caption-too-short (high)', (f) => has(f, 'caption-too-short', (x) => x.severity === 'high')],
    ['caption-contrast', (f) => has(f, 'caption-contrast')],
    ['silent-narration', (f) => has(f, 'silent-narration')],
    ['control-covered', (f) => has(f, 'control-covered') || has(f, 'control-blocked')],
    ['end card not reached', (f) => !f.summary.endCardReached],
  ],
  'phone-hurry': [['small-touch-target for a 20 px Repeat button', (f) => has(f, 'small-touch-target', (x) => (x.items || []).some((i) => Math.min(i.width, i.height) <= 22 && /Repeat/.test(i.name)))]],
};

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

async function main() {
  if (!fs.existsSync(page)) {
    console.error(`no such page: ${page}\nBuild it first (npm run build) or pass the path of a built page.`);
    process.exit(64);
  }
  const html = fs.readFileSync(page, 'utf8');
  // the patched copies and the runs' outputs: a temporary folder, or the one given with --dir (then it is kept)
  const given = opt('dir', null);
  const dir = given ? path.resolve(given) : fs.mkdtempSync(path.join(os.tmpdir(), 'vp-selftest-'));
  fs.mkdirSync(dir, { recursive: true });
  const runs = RUNS.filter((r) => !only || only.includes(r.name));
  for (const r of runs) fs.writeFileSync(path.join(dir, r.name + '.html'), patched(html, r.faults));
  // serve the copies (the participant then also exercises its URL mode)
  const server = http.createServer((req, res) => {
    const file = path.join(dir, path.basename(decodeURIComponent(req.url.split('?')[0])));
    if (!file.startsWith(dir) || !fs.existsSync(file) || !/\.html$/.test(file)) {
      res.writeHead(404);
      return res.end('not found');
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  console.log(`self-test of the simulated participant on ${path.relative(process.cwd(), page) || page}`);
  console.log(`${runs.length} quick runs, ${jobs} at a time; copies served from http://127.0.0.1:${port}/ (${dir})`);
  const results = new Map();
  const runOne = (r) =>
    new Promise((resolve) => {
      const out = path.join(dir, 'out-' + r.name);
      const t0 = Date.now();
      const child = spawn(process.execPath, [path.join(__dirname, 'virtual-participant.js'), `http://127.0.0.1:${port}/${r.name}.html`, '--persona', r.persona, '--out', out, '--fast', '--max-minutes', String(r.minutes || 4)], { stdio: ['ignore', 'pipe', 'pipe'] });
      let text = '';
      child.stdout.on('data', (d) => (text += d));
      child.stderr.on('data', (d) => (text += d));
      child.on('close', (code) => {
        let findings = null;
        try {
          findings = JSON.parse(fs.readFileSync(path.join(out, 'findings.json'), 'utf8'));
        } catch (e) {}
        results.set(r.name, { code, findings, text, seconds: Math.round((Date.now() - t0) / 1000), out });
        console.log(`  ran ${r.name.padEnd(16)} ${String(Math.round((Date.now() - t0) / 1000)).padStart(4)} s  ${findings ? findings.summary.reached : 'NO FINDINGS FILE (exit ' + code + ')'}`);
        resolve();
      });
    });
  const queue = runs.slice();
  await Promise.all(
    Array.from({ length: jobs }, async () => {
      while (queue.length) await runOne(queue.shift());
    })
  );
  server.close();

  // ---- the checks
  let failed = 0;
  const line = (ok, text) => {
    if (!ok) failed++;
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${text}`);
  };
  console.log('\nchecks');
  for (const r of runs) {
    const res = results.get(r.name);
    if (!res.findings) {
      line(false, `${r.name}: the run produced no findings.json\n${res.text.slice(-600)}`);
      continue;
    }
    const f = res.findings;
    if (r.clean) {
      for (const [what, test] of MUST_NOT[r.persona]) line(!test(f), `${r.name}: unpatched page shows no “${what}”`);
      // the packet must not give away how the page is built
      try {
        const packet = fs.readFileSync(path.join(res.out, 'packet.md'), 'utf8');
        const leak = /file:\/\/|127\.0\.0\.1|__sado|debug hook|HTMLAudio|Web Audio|media-element|web-audio|\bclip\d+\b|#[a-z]+[A-Z][A-Za-z]*\b|\.html\b/.exec(packet);
        line(!leak, `${r.name}: the packet names no file, address, element id or internal part${leak ? ` (found “${leak[0]}”)` : ''}`);
        const pictures = (packet.match(/!\[picture/g) || []).length;
        line(pictures >= 20 && pictures <= 70, `${r.name}: the packet shows between 20 and 70 pictures (${pictures}; a real-time run aims at 40 to 70)`);
      } catch (e) {
        line(false, `${r.name}: no packet.md`);
      }
    } else for (const [what, test] of r.expect) line(test(f), `${r.name}: seeded fault produces “${what}”`);
  }
  console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
  if (failed || keep || given) console.log(`outputs kept in ${dir}`);
  else fs.rmSync(dir, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(String((e && e.stack) || e));
  process.exit(1);
});
