// The printable gesture sheet: every key gesture's close-up still with its title, Japanese term, rōmaji and how-to.
//   node tools/closeup-sheet.js [dist/sado-tea-room.html] [out-dir] [--teacher shizue,ifu] [--pdf]
// For each teacher it writes into out-dir (default dist/gesture-sheet, or $SADO_SHEET_DIR):
//   gesture-handout-<teacher>.html   one page to print for the class (A4, the pictures are inside the file)
//   <teacher>/step-<n>.png           the same cards as one contact sheet per step (1–8 the host's steps, 9 the guest part)
//   gesture-handout-<teacher>.pdf    with --pdf: the handout as it prints
// The stills are the page's own (the Key gestures cards use the same pictures): the built page is opened in Chromium and each
// still is asked for through __sado.closeup.still(step, id), so the sheet always shows what the lesson shows. It is also the
// visual record of a build: look through the PNGs after changing a gesture or a camera.
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const { openRoom, launchArgs } = require('./closeup-browser.js');

const HONEST = 'Animated illustration – ask your teacher to check your own hands.';
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// everything the sheet shows, read from the page: the steps with their gestures and stills, then the guest part's stage cards
async function collect(p) {
  const steps = await p.evaluate(() => window.__sado.STEPS.map((s, i) => ({ i, title: s.title, jp: s.jp || '', ro: s.ro || '', gloss: s.gloss || '', interactive: !!s.interactive, gestures: s.interactive ? [] : window.__sado.closeup.gestures(i).map((g) => ({ id: g.id, key: g.key, core: !!g.core, title: g.title, jp: g.jp, ro: g.ro, how: g.how })) })));
  for (const s of steps) {
    for (const g of s.gestures) {
      // the step is loaded and held at the key moment first, so the still starts from that step's own clean scene
      g.img = await p.evaluate(
        ([i, id, key]) =>
          new Promise((res) => {
            window.__sado.hold(i, key);
            requestAnimationFrame(() => requestAnimationFrame(() => res(window.__sado.closeup.still(i, id, 'image/jpeg'))));
          }),
        [s.i, g.id, g.key],
      );
      if (!g.img) throw new Error(`no still for ${g.id}`);
    }
  }
  // the guest part: its pictures (key frames of the host's own demonstration, one drawing) are ready once it has started
  const gi = steps.findIndex((s) => s.interactive);
  if (gi >= 0) {
    steps[gi].gestures = await p.evaluate(
      (i) =>
        new Promise((res) => {
          window.__sado.go(i);
          requestAnimationFrame(() => requestAnimationFrame(() => res(window.__sado.closeup.guestStages('image/jpeg').map((g) => ({ ...g, core: true })))));
        }),
      gi,
    );
  }
  return steps;
}

function handout(steps, teacher) {
  const card = (g, n) =>
    `<figure class="card${g.core ? '' : ' extra'}">` +
    (g.img ? `<img src="${g.img}" alt="">` : g.svg ? `<div class="draw">${g.svg}</div>` : `<div class="nopic">${esc(g.title)}</div>`) +
    `<figcaption><div class="t"><span class="n">${n + 1}</span><b>${esc(g.title)}</b>${g.core ? '' : '<span class="tag">extra</span>'}</div>` +
    `<div class="jp"><span lang="ja">${esc(g.jp)}</span> <i>${esc(g.ro)}</i></div><p>${esc(g.how)}</p></figcaption></figure>`;
  const section = (s) =>
    `<section class="step${s.gestures.length <= 6 ? ' short' : ''}" id="step-${s.i + 1}"><h2><span class="sn">Step ${s.i + 1}</span> ${esc(s.title)} <span class="sj"><span lang="ja">${esc(s.jp)}</span>${s.ro ? ` <i>${esc(s.ro)}</i>${s.gloss ? ' · ' + esc(s.gloss) : ''}` : ''}</span></h2>` +
    (s.interactive ? `<p class="note">As the guest. The pictures show how ${esc(teacher)} did the same gesture as the host.</p>` : '') +
    `<div class="grid">${s.gestures.map(card).join('')}</div></section>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sado Tea Room – key gestures with ${esc(teacher)}</title>
<style>
@page{size:A4;margin:11mm 11mm 12mm}
*{box-sizing:border-box}
body{margin:0;background:#fff;color:#22271f;font-family:Inter,system-ui,-apple-system,"Segoe UI",Roboto,"Hiragino Sans","Yu Gothic","Noto Sans JP","IPAPGothic",sans-serif;font-size:13px;line-height:1.4}
main{max-width:1080px;margin:0 auto;padding:24px}
header{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 16px;border-bottom:2px solid #4f7d3a;padding-bottom:8px}
h1{margin:0;font-size:22px}
header .sub{color:#5b6157}
.honest{margin:8px 0 0;padding:6px 10px;border-left:4px solid #4f7d3a;background:#f1f5ea;font-weight:600}
section.step{margin-top:20px}
h2{margin:0 0 8px;font-size:16px;break-after:avoid}
h2 .sn{display:inline-block;padding:1px 9px;margin-right:4px;border-radius:999px;background:#4f7d3a;color:#fff;font-size:12px;vertical-align:2px}
h2 .sj{font-weight:400;font-size:13px;color:#5b6157;margin-left:6px}
.note{margin:-2px 0 8px;color:#5b6157;break-after:avoid}
section.step.short{break-inside:avoid}
.grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
.card{margin:0;border:1.5px solid #4f7d3a;border-radius:8px;overflow:hidden;background:#fff;break-inside:avoid}
.card.extra{border-color:#cfc8b2}
.card img,.card .draw,.card .nopic{display:block;width:100%;aspect-ratio:4/3;background:#e9e3d3}
.card .draw svg{display:block;width:100%;height:100%}
.card .nopic{display:grid;place-items:center;padding:12px;text-align:center;color:#5b6157;font-weight:600}
figcaption{padding:6px 9px 9px}
.t{display:flex;align-items:baseline;gap:6px}
.n{flex:none;min-width:1.5em;padding:0 5px;border-radius:999px;background:#e4ecd9;color:#33551f;font-weight:700;font-size:11px;text-align:center}
.tag{margin-left:auto;color:#8a8472;font-size:10.5px;text-transform:uppercase;letter-spacing:.06em}
.jp{color:#5b6157}
.jp [lang="ja"]{font-weight:700;color:#3a4034}
p{margin:3px 0 0}
footer{margin-top:18px;color:#5b6157;font-size:11.5px}
@media print{main{max-width:none;padding:0}body{font-size:9.6pt}h1{font-size:15pt}h2{font-size:11.5pt}.grid{gap:3.5mm}section.step{margin-top:5mm}}
</style>
</head>
<body>
<main>
<header><h1>Key gestures of the tea ceremony</h1><span class="sub">Sado Tea Room · usucha, Urasenke style · shown by ${esc(teacher)}</span></header>
<p class="honest">${esc(HONEST)}</p>
${steps.map(section).join('\n')}
<footer>Each picture is the lesson's own close-up at the gesture's key moment. In the lesson, press the picture or a card of the Gestures list to replay the gesture slowly. A lighter frame marks an extra gesture, shown only in the list.</footer>
</main>
</body>
</html>
`;
}

(async () => {
  const argv = process.argv.slice(2),
    opt = (n) => {
      const i = argv.indexOf('--' + n);
      if (i < 0) return null;
      return argv.splice(i, 2)[1];
    },
    pdf = argv.includes('--pdf') && !!argv.splice(argv.indexOf('--pdf'), 1),
    teachers = (opt('teacher') || 'shizue,ifu').split(','),
    html = argv.find((a) => a.endsWith('.html')) || 'dist/sado-tea-room.html',
    out = path.resolve(argv.find((a) => !a.endsWith('.html')) || process.env.SADO_SHEET_DIR || path.join(__dirname, '../dist/gesture-sheet'));
  if (!fs.existsSync(html)) throw new Error(`${html} not found: run "npm run build" first`);
  fs.mkdirSync(out, { recursive: true });
  const b = await chromium.launch({ args: launchArgs });
  const errors = [];
  try {
    for (const teacher of teachers) {
      const { p, errs, close } = await openRoom(b, html, { teacher, viewport: { width: 800, height: 600 } });
      const name = await p.evaluate(() => window.__sado.teacherName()),
        steps = (await collect(p)).filter((s) => s.gestures.length);
      errors.push(...errs.map((e) => teacher + ': ' + e));
      await close();
      const file = path.join(out, `gesture-handout-${teacher}.html`);
      fs.writeFileSync(file, handout(steps, name));
      // the contact sheets: the handout's own sections, one picture each
      const ctx = await b.newContext({ viewport: { width: 1128, height: 900 }, deviceScaleFactor: 1 });
      const q = await ctx.newPage();
      await q.goto('file://' + file);
      await q.evaluate(() => Promise.all([...document.images].map((im) => im.decode().catch(() => {}))));
      let pdfFile = null;
      if (pdf) {
        pdfFile = path.join(out, `gesture-handout-${teacher}.pdf`);
        await q.pdf({ path: pdfFile, format: 'A4', printBackground: true, preferCSSPageSize: true });
      }
      fs.mkdirSync(path.join(out, teacher), { recursive: true });
      await q.addStyleTag({ content: 'section.step{margin:0;padding:14px;background:#fff}' }); // a little room round each sheet
      const pngs = [];
      for (const s of steps) {
        const png = path.join(out, teacher, `step-${s.i + 1}.png`);
        await q.locator(`#step-${s.i + 1}`).screenshot({ path: png });
        pngs.push(png);
      }
      await ctx.close();
      const n = steps.reduce((a, s) => a + s.gestures.length, 0);
      console.log(`${name}: ${n} gestures in ${steps.length} steps`);
      console.log('  ' + file + ` (${(fs.statSync(file).size / 1024).toFixed(0)} KB)`);
      if (pdfFile) console.log('  ' + pdfFile);
      for (const f of pngs) console.log('  ' + f);
    }
  } finally {
    await b.close();
  }
  if (errors.length) {
    console.log('ERRORS', JSON.stringify(errors));
    process.exit(1);
  }
  console.log('ERRORS []');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
