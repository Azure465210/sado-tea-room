// Is the action clear of the caption box? Measures, in the default Guest view, how often the host's hands (steps 1 to 8) or
// the thing the guest is asked to use (step 9) lie under a panel or outside the picture.
//   node tools/framing-test.js --browser dist/sado-tea-room.html [--teacher shizue,ifu] [--size 1366x768,390x844] [--only hands,after,guest,pick]
//     [--steps 3,5]     only these of the steps 1 to 8
//     [--view close]    the same hands in another view: close, top or master (as pressed in Settings; numbers only)
//     [--report]        only print the numbers (no limits; also works on older builds, for a before / after comparison)
//     [--json <file>]   write every number
//     [--jobs n]        pages at a time (default 2: about a minute and a half on a slow CPU; --size splits the work further)
// Sections:
//   hands – steps 1 to 8: the lesson runs from its start to its end and is looked at once a second. A hand counts as hidden
//           when its grip point (the middle of the palm) is under a panel or outside the canvas; "any part" is the same for
//           the wrist and the fingers. The panels' places are read with getBoundingClientRect, the hands' places are projected
//           with the page's own main camera.
//   after – the same for steps 3 to 8 on the way many learners take: "Watch avatar" in step 3, then Next (that button opens a
//           closer camera, which must not stay for the steps after it).
//   guest – step 9 from the fan to the last bow: the item of the task (fan, sweet, paper, pick, whisk, bowl), once a second
//           while the task waits and every fifth of a second while it moves. Hidden = less than half of it can be seen: under
//           a panel, outside the picture or behind something in the room.
//   pick  – what the learner sees is what a tap hits: the fan is tapped where it is drawn and starts its task; the pointer
//           over the drawn bowl holds the whisk over the bowl; a drag and the wheel keep their meaning.
// Nothing is drawn for the measuring (__sado.tick moves the scene), so the numbers do not depend on the machine's speed.
// Exit code 1 when a limit is exceeded or a check fails.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const { launchArgs } = require('./closeup-browser.js');

const argv = process.argv.slice(2);
const opt = (n, d) => {
  const i = argv.indexOf('--' + n);
  return i < 0 ? d : argv[i + 1];
};
const html = argv.find((a) => a.endsWith('.html')) || 'dist/sado-tea-room.html';
const teachers = opt('teacher', 'shizue,ifu').split(',');
const sizes = opt('size', '1366x768,1280x800,390x844,844x390').split(',');
const only = opt('only') ? new Set(opt('only').split(',')) : null;
const steps = opt('steps') ? opt('steps').split(',').map((n) => n - 1) : [0, 1, 2, 3, 4, 5, 6, 7];
const view = opt('view', null);
const report = argv.includes('--report') || !!view;
const want = (x) => !only || only.has(x);

// The largest share of samples with a hidden hand, for a step and for all eight together.
// item: on an upright phone the hand's end of the pick may leave the picture for a moment, where a bite reaches the mouth
const LIMITS = { laptop: { step: 0.1, all: 0.05, item: 0 }, phone: { step: 0.1, all: 0.05, item: 0.05 } };
const kind = (size) => (Math.min(...size.split('x')) > 600 ? 'laptop' : 'phone');

const fails = [];
const ok = (cond, msg) => {
  if (!cond) fails.push(msg);
  return !!cond;
};

// Every perspective camera of the page is remembered, so the main one can be found without a hook in the page.
const THREE_SRC =
  fs.readFileSync(path.join(__dirname, '../vendor/three.min.js'), 'utf8') +
  ';(function(){var P=THREE.PerspectiveCamera,all=(window.__cams=[]);THREE.PerspectiveCamera=class extends P{constructor(){super(...arguments);all.push(this)}}})();';

async function openPage(b, size, teacher, reducedMotion) {
  const [width, height] = size.split('x').map(Number);
  const ctx = await b.newContext({ viewport: { width, height }, deviceScaleFactor: 1, reducedMotion: reducedMotion || 'no-preference' });
  const p = await ctx.newPage();
  const errs = [];
  p.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && errs.push(m.text()));
  p.on('pageerror', (e) => errs.push('PAGEERROR ' + e.message));
  await p.route(/three(\.min)?\.js/, (r) => r.fulfill({ body: THREE_SRC, contentType: 'application/javascript' }));
  await p.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await p.goto('file://' + path.resolve(html) + '#closeups=off&teacher=' + teacher);
  await p.waitForSelector('#introContinue');
  await p.waitForTimeout(400);
  await p.click('#introContinue');
  await p.uncheck('#voiceStart');
  await p.click('#start');
  if ((await p.evaluate(() => window.__sado.teacher())) !== teacher) await p.evaluate((t) => window.__sado.setTeacher(t), teacher);
  await p.evaluate(() => {
    const S = window.__sado,
      T = THREE,
      cam = window.__cams.find((c) => c.near === 0.05 && c.far === 50),
      canvas = document.getElementById('c'),
      v = new T.Vector3();
    const panels = () => {
      const out = [];
      for (const [sel, name] of [['.brand', 'header'], ['#gesturesToggle', 'header'], ['#settingsToggle', 'header'], ['#meter.on', 'hint'], ['.sub', 'caption'], ['#ask', 'questions'], ['.ctrl button', 'buttons'], ['#replayBar', 'replay bar']])
        for (const el of document.querySelectorAll(sel)) {
          const r = el.getBoundingClientRect();
          if (r.width && r.height) out.push({ name, x0: r.left, y0: r.top, x1: r.right, y1: r.bottom });
        }
      return out;
    };
    // where a world point is: null in the free picture, else what hides it
    const at = (w, P) => {
      cam.updateMatrixWorld(true);
      v.copy(w).project(cam);
      const r = canvas.getBoundingClientRect(),
        x = r.left + ((v.x + 1) / 2) * r.width,
        y = r.top + ((1 - v.y) / 2) * r.height;
      if (v.z > 1 || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return { x, y, by: 'outside' };
      const c = P.find((q) => x >= q.x0 && x <= q.x1 && y >= q.y0 && y <= q.y1);
      return { x, y, by: c ? c.name : null };
    };
    const F = (window.__framing = { cam, panels, at });
    F.hands = () => {
      const P = panels(),
        body = S.body(),
        root = window.__sadoAvatar().headG.parent,
        out = {};
      let any = null;
      root.updateWorldMatrix(true, false);
      for (const k of ['L', 'R']) {
        const grip = new T.Vector3(...body[k].grip),
          wrist = new T.Vector3(...body[k].wrist),
          tips = grip.clone().add(grip.clone().sub(wrist)); // the fingers go on past the grip point
        out[k] = at(root.localToWorld(grip), P).by;
        for (const q of [wrist, tips]) any = any || at(root.localToWorld(q), P).by;
      }
      return { L: out.L, R: out.R, any: any || out.L || out.R };
    };
    const ray = new T.Raycaster(),
      under = (o, root) => {
        for (; o; o = o.parent) if (o === root) return true;
        return false;
      },
      shown = (o) => {
        for (; o; o = o.parent) if (!o.visible) return false;
        return true;
      };
    // a thing seen or not: points all over it, each checked against the panels, the edge of the picture and whatever stands
    // in front of it in the room (its own far side does not count as hidden)
    F.item = (o) => {
      const P = panels(),
        pts = [],
        by = {};
      o.updateWorldMatrix(true, true);
      o.traverse((m) => {
        if (!m.isMesh || !m.visible) return;
        const pos = m.geometry.attributes.position,
          n = Math.min(pos.count, 14);
        for (let k = 0; k < n; k++) pts.push(m.localToWorld(new T.Vector3().fromBufferAttribute(pos, Math.floor(((k + 0.5) * pos.count) / n))));
      });
      const step = Math.max(1, Math.floor(pts.length / 28));
      let n = 0,
        seen = 0;
      const mid = new T.Vector3();
      for (const q of pts) mid.addScaledVector(q, 1 / pts.length);
      for (let k = 0; k < pts.length; k += step) {
        const q = pts[k];
        n++;
        let why = at(q, P).by;
        if (!why) {
          const d = q.distanceTo(cam.position);
          ray.set(cam.position, q.clone().sub(cam.position).divideScalar(d));
          ray.far = d - 0.004;
          const h = ray.intersectObject(S.closeup.scene(), true).find((h) => h.object.isMesh && shown(h.object) && !under(h.object, o) && h.object.userData.biteX === undefined && !(o.userData.biteX !== undefined && under(h.object, S.O.kuromoji)) && !(h.object.material.transparent && h.object.material.opacity < 0.5));
          if (h) {
            let x = h.object;
            while (x && !x.userData.name) x = x.parent;
            why = 'behind ' + (x ? x.userData.name : 'something in the room');
          }
        }
        if (why) by[why] = (by[why] || 0) + 1;
        else seen++;
      }
      const c = at(mid, P);
      return { seen: seen / n, by: Object.keys(by).sort((x, y) => by[y] - by[x])[0] || null, x: c.x, y: c.y };
    };
  });
  return { p, errs, close: () => ctx.close() };
}

const tally = () => ({ n: 0, hidden: 0, any: 0, by: {} });
const add = (t, by, any) => {
  t.n++;
  if (by) {
    t.hidden++;
    t.by[by] = (t.by[by] || 0) + 1;
  }
  if (any) t.any++;
};
const pct = (t) => (t.n ? Math.round((100 * t.hidden) / t.n) + ' %' : '-');
const why = (t) => Object.entries(t.by).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ');

async function hands(p, afterAvatar) {
  const out = {};
  if (view) await p.evaluate((id) => document.getElementById(id).click(), 'cam' + view[0].toUpperCase() + view.slice(1));
  for (const i of steps) {
    if (afterAvatar && i < 2) continue;
    const rows = await p.evaluate(([i, after]) => {
      const S = window.__sado,
        rows = [];
      if (after && i === 2) {
        S.go(2);
        document.getElementById('watchFukusaAvatar').click();
      } else if (after && S.now().step === i - 1) document.getElementById('next').click();
      else S.go(i);
      S.tick(1e-6); // lay the scene out
      for (let k = S.now().t; k <= S.STEPS[i].dur; k++) {
        if (rows.length) S.tick(1);
        rows.push({ t: +S.now().t.toFixed(2), ...window.__framing.hands() });
      }
      return rows;
    }, [i, afterAvatar]);
    const t = tally();
    for (const r of rows) add(t, r.L || r.R, r.any);
    t.times = rows.filter((r) => r.L || r.R).map((r) => r.t);
    out[i + 1] = t;
  }
  return out;
}

async function guest(p) {
  const out = {};
  // look at the task's item n times, dt seconds apart (0: as it is), without drawing in between
  // `until`: stop as soon as this phase begins (in the same call: the page goes on by itself between two calls)
  const look = async (task, item, n, dt, until = 99) => {
    const tasks = [].concat(task),
      items = [].concat(item);
    const found = await p.evaluate(
      ([items, n, dt, until]) => {
        const S = window.__sado,
          O = S.O,
          pieces = () => {
            // the sweet, or once it is cut the pieces of it that are left
            const all = [];
            O.bowl.parent.traverse((m) => m.isMesh && m.visible && m.userData.biteX !== undefined && all.push(m));
            return O.sweets[0].visible ? [O.sweets[0]] : all;
          };
        const rows = items.map(() => []);
        for (let k = 0; k < n; k++) {
          if (dt) S.tick(dt);
          if (S.dbg().phase >= until) return { rows, over: true };
          items.forEach((item, i) => {
            for (const o of item === 'sweet' ? pieces() : [O[item]]) rows[i].push(window.__framing.item(o));
          });
        }
        return { rows, over: false };
      },
      [items, n, dt, until],
    );
    tasks.forEach((task, i) => {
      const rows = found.rows[i],
        t = (out[task] = out[task] || tally());
      t.item = items[i];
      t.least = Math.min(t.least === undefined ? 1 : t.least, ...rows.map((r) => r.seen));
      for (const r of rows) add(t, r.seen < 0.5 ? r.by : null, r.seen < 1);
    });
    return found.over;
  };
  const press = () => p.evaluate(() => document.getElementById('drink').click());
  await p.evaluate(() => (window.__sado.go(7), window.__sado.tick(1), window.__sado.go(8)));
  await look('fan: waiting', 'sensu', 8, 1);
  await press();
  await look('fan: laid down', 'sensu', 10, 0.2);
  for (let k = 0; k < 100 && (await p.evaluate(() => window.__sado.dbg().phase)) < 1; k++) {
    await look('fan: the bow', 'sensu', 1, 0.05); // the bow runs on a timer of its own
    await p.waitForTimeout(80);
  }
  await look('sweet: waiting', 'sweet', 8, 1);
  await press();
  for (let k = 0; k < 24; k++) if (await look(['sweet: cut and eaten', 'sweet: the paper', 'sweet: the pick'], ['sweet', 'kaishi', 'kuromoji'], 5, 0.2, 2)) break;
  await look('whisking: the bowl', 'bowl', 8, 1);
  await look('whisking: the whisk', 'chasen', 1, 0);
  for (let k = 0; k < 200 && !(await p.evaluate(() => !!document.getElementById('drink'))); k++) {
    await p.evaluate((k) => dispatchEvent(new KeyboardEvent('keydown', { key: k % 2 ? 'ArrowLeft' : 'ArrowRight', bubbles: true })), k);
    if (k % 5 === 0) await look('whisking: the whisk', 'chasen', 1, 0.2);
  }
  await press();
  for (let k = 0; k < 12; k++) {
    const name = await p.evaluate(() => (document.getElementById('drink') || {}).textContent);
    if (!name) break;
    await look('drinking: ' + name, 'bowl', 4, 0.5);
    await press();
    await look('drinking: ' + name, 'bowl', 5, 0.2);
  }
  return out;
}

async function pick(p, L) {
  // the fan is tapped where it is seen
  await p.evaluate(() => (window.__sado.go(8), window.__sado.tick(3)));
  const fan = await p.evaluate(() => window.__framing.item(window.__sado.O.sensu));
  if (!ok(fan.seen > 0.5, `${L}: the fan cannot be tapped (${fan.by})`)) return;
  await p.mouse.click(fan.x, fan.y);
  ok(await p.evaluate(() => window.__sado.dbg().busy), `${L}: a tap on the fan where it is drawn should start the greeting`);
  // whisking: the pointer over the drawn bowl
  await p.evaluate(async () => {
    const S = window.__sado;
    S.tick(3);
    for (let k = 0; k < 80 && S.dbg().phase < 1; k++) await new Promise((r) => setTimeout(r, 50));
    document.getElementById('drink').click();
    for (let k = 0; k < 90 && S.dbg().phase < 2; k++) S.tick(0.5);
    S.tick(3);
  });
  const bowl = await p.evaluate(() => {
    const o = window.__sado.O.bowl;
    return window.__framing.at(o.localToWorld(new THREE.Vector3(0, 0.05, 0)), []);
  });
  await p.mouse.move(bowl.x, bowl.y);
  await p.waitForTimeout(50);
  const off = await p.evaluate(() => {
    const { bowl, chasen } = window.__sado.O;
    return Math.hypot(bowl.position.x - chasen.position.x, bowl.position.z - chasen.position.z);
  });
  ok(off < 0.006, `${L}: with the pointer on the drawn bowl the whisk should stand in its middle (${(off * 100).toFixed(1)} cm off)`);
  // the wheel and a drag still move the view about its subject
  const c0 = await p.evaluate(() => (document.getElementById('camGuest').click(), window.__sado.go(3, 5), window.__sado.tick(3), window.__sado.cam.r));
  await p.mouse.move(bowl.x, 200);
  await p.mouse.wheel(0, 300);
  await p.waitForTimeout(150);
  ok((await p.evaluate(() => window.__sado.cam.r)) > c0 * 1.1, `${L}: the wheel should zoom`);
}

async function one(b, size, teacher) {
  const { p, errs, close } = await openPage(b, size, teacher);
  const L = `${size} ${teacher}`,
    lim = LIMITS[kind(size)],
    res = { size, teacher };
  const lines = [`=== ${L}`];
  for (const part of ['hands', 'after']) {
    if (!want(part)) continue;
    if (part === 'after') lines.push('  after "Watch avatar":');
    const H = (res[part] = await hands(p, part === 'after'));
    const all = tally();
    for (const [i, t] of Object.entries(H)) {
      all.n += t.n;
      all.hidden += t.hidden;
      all.any += t.any;
      lines.push(`  step ${i}: a hand hidden in ${String(t.hidden).padStart(2)} of ${String(t.n).padStart(2)} looks (${pct(t).padStart(5)}), any part of a hand ${String(Math.round((100 * t.any) / t.n)).padStart(3)} %${t.hidden ? `  [${why(t)}] at ${t.times.join(' ')} s` : ''}`);
      if (!report) ok(t.hidden <= lim.step * t.n, `${L}: ${part === 'after' ? 'after Watch avatar, ' : ''}step ${i}: a hand is hidden in ${pct(t)} of the looks (limit ${lim.step * 100} %; ${why(t)})`);
    }
    res[part + 'All'] = all;
    lines.push(`  steps together: ${all.hidden} of ${all.n} (${pct(all)}), any part ${Math.round((100 * all.any) / all.n)} %`);
    if (!report) ok(all.hidden <= lim.all * all.n, `${L}: a hand is hidden in ${pct(all)} of all looks (limit ${lim.all * 100} %)`);
  }
  if (want('guest')) {
    const G = (res.guest = await guest(p));
    for (const [task, t] of Object.entries(G)) {
      lines.push(`  step 9, ${task}: the ${t.item} hidden in ${t.hidden} of ${t.n} looks (${pct(t)}), at least ${Math.round(100 * t.least)} % of it seen${t.hidden ? `  [${why(t)}]` : ''}`);
      if (!report) ok(t.hidden <= lim.item * t.n, `${L}: step 9, ${task}: the ${t.item} is hidden in ${t.hidden} of ${t.n} looks (${why(t)})`);
    }
    const n = Object.values(G);
    lines.push(`  step 9 together: the item in use hidden in ${n.reduce((s, t) => s + t.hidden, 0)} of ${n.reduce((s, t) => s + t.n, 0)} looks`);
  }
  if (want('pick') && !report) await pick(p, L);
  ok(!errs.length, `${L}: page errors ${JSON.stringify(errs)}`);
  await close();
  console.log(lines.join('\n'));
  return res;
}

(async () => {
  const t0 = Date.now(),
    b = await chromium.launch({ args: launchArgs }),
    todo = sizes.flatMap((s) => teachers.map((t) => [s, t])),
    results = [];
  try {
    await Promise.all(
      Array.from({ length: Math.max(1, +opt('jobs', 2)) }, async () => {
        for (let x; (x = todo.shift()); ) results.push(await one(b, ...x));
      }),
    );
  } finally {
    await b.close();
  }
  if (opt('json')) fs.writeFileSync(opt('json'), JSON.stringify(results, null, 1));
  for (const f of fails) console.log('FAIL ' + f);
  console.log(`framing-test: ${fails.length ? fails.length + ' checks failed' : report ? 'measured' : 'all checks passed'} (${sizes.join(', ')}; ${teachers.join(', ')}; ${((Date.now() - t0) / 1000).toFixed(0)} s)`);
  process.exit(fails.length ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
