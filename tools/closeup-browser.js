// Browser checks of the gesture close-ups (Playwright, Chromium with software GL, one browser, both teachers):
//   node tools/closeup-test.js --browser dist/sado-tea-room.html [--teacher shizue,ifu] [--only framing,layout,...]
// Sections (all by default):
//   framing  – every gesture at its key moment, both teachers: the look points in the inset's frame (|NDC| < 0.9), nothing but
//              the gesture's own objects, the hands or the cloth in front of them (line of sight), and the hanging cloth seen
//              face-on (≥ 0.8) for G2c and G2k. The camera is placed exactly as the inset places it; the scene is read
//              through __sado.closeup.
//   layout   – 1280×800, 1024×768, 768×1024, 390×844, 360×640, 844×390: the inset or its chip stays on screen and clear of the
//              header, the caption, the questions, the buttons, the meter and the hands it shows; 844×390 gets the chip.
//   show     – the inset appears 0.2 s after a window opens and goes 0.5 s after it closes; "Close-ups: off" hides it and stops
//              its renders; seeking with __sado.go makes the new gesture due in the next frame; tiers (software renderer
//              starts on stills with no live renders; a forced live tier keeps its spacing).
//   replay   – key C at step 3, t 15: a replay at ×0.5, TTS cancelled and nothing said, tick(2) = 1 s, Space pauses without
//              pressing Next, Escape restores step, time, line, caption and camera exactly; a line the replay cut off is said
//              again once; focus goes back to the card or picture that started it.
//   master   – Master's view starts with the chip; the expanded inset renders with her body visible.
//   a11y     – names of the inset, the chip and the cards; the live region announces a gesture once.
//   guest    – the guest part, with close-ups on and off: no scene evaluation at other moments, the same bowl, tea and whisk
//              at the end, and each stage shows its flipbook, drawing or live view.
//   reduced  – prefers-reduced-motion: no transitions, the replay camera cuts, the flipbooks wait for a press.
// Exit code 1 when a check fails.
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

const fails = [];
const ok = (cond, msg) => {
  if (!cond) fails.push(msg);
  return !!cond;
};
const log = (...a) => console.log(...a);

function threeFile(html) {
  const dir = path.dirname(path.resolve(html));
  for (const c of [path.join(dir, '../vendor/three.min.js'), path.join(dir, '../../vendor/three.min.js'), path.join(dir, 'three.min.js'), path.join(__dirname, '../vendor/three.min.js')])
    if (fs.existsSync(c)) return c;
  throw new Error('three.min.js not found');
}
async function openRoom(b, html, { teacher = 'shizue', viewport = { width: 1024, height: 768 }, hash = '', reducedMotion, voice = false } = {}) {
  const ctx = await b.newContext({ viewport, deviceScaleFactor: 1, reducedMotion: reducedMotion || 'no-preference' });
  const p = await ctx.newPage();
  const errs = [];
  p.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errs.push(m.text());
  });
  p.on('pageerror', (e) => errs.push('PAGEERROR ' + e.message));
  await p.route(/three(\.min)?\.js/, (r) => r.fulfill({ path: threeFile(html), contentType: 'application/javascript' }));
  await p.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await p.goto('file://' + path.resolve(html) + '#teacher=' + teacher + (hash ? '&' + hash : ''));
  await p.waitForSelector('#introContinue');
  await p.waitForTimeout(500);
  await p.click('#introContinue');
  if (voice) await p.check('#voiceStart');
  else await p.uncheck('#voiceStart');
  await p.click('#start');
  await p.waitForTimeout(300);
  if ((await p.evaluate(() => window.__sado.teacher())) !== teacher) await p.evaluate((t) => window.__sado.setTeacher(t), teacher);
  return { p, errs, close: () => ctx.close() };
}
const ev = (p, f, a) => p.evaluate(f, a);
const state = (p) => ev(p, () => window.__sado.closeup.state());
const frames = (p, n = 2) => ev(p, (n) => new Promise((res) => { const f = () => (--n <= 0 ? res() : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);
async function until(p, fn, arg, timeout = 8000) {
  try {
    await p.waitForFunction(fn, arg, { timeout, polling: 40 });
    return true;
  } catch (e) {
    return false;
  }
}
async function setting(p, sel) {
  if (!(await p.locator('#settingsPanel').isVisible())) await p.click('#settingsToggle');
  await p.click(sel);
  if (await p.locator('#settingsPanel').isVisible()) await p.click('#settingsClose');
}
const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

// ---- framing, line of sight, face-on (method of the design's checker, ported) ----
async function framing(p, teacher) {
  await ev(p, () => {
    const S = window.__sado,
      T = THREE,
      O = S.O,
      CU = S.closeup;
    S.setMotion('smooth');
    const F = (window.__cuf = {});
    F.cam = new T.PerspectiveCamera(30, 4 / 3, 0.02, 6);
    F.ray = new T.Raycaster();
    const isVisible = (o) => {
      for (let x = o; x; x = x.parent) if (!x.visible) return false;
      return true;
    };
    const under = (o, roots) => {
      for (let x = o; x; x = x.parent) if (roots.has(x)) return true;
      return false;
    };
    const oName = new Map(Object.entries(O).map(([k, v]) => [v, k]));
    F.nameOf = (o) => {
      for (let x = o; x; x = x.parent) {
        if (oName.has(x)) return oName.get(x);
        if (x.userData && x.userData.name) return x.userData.name;
      }
      const av = window.__sadoAvatar();
      if (under(o, new Set([av.headG]))) return 'avatar head';
      if (under(o, new Set([av.trunkG]))) return 'avatar trunk';
      if (av.parts().sleeves.includes(o)) return 'avatar sleeve';
      if (under(o, new Set([av.headG.parent]))) return 'avatar arm';
      return o.type;
    };
    // the avatar's hand meshes: small, next to a palm, not sleeves, head or trunk
    F.handSet = () => {
      const av = window.__sadoAvatar(),
        root = av.headG.parent,
        parts = av.parts(),
        sleeves = new Set(parts.sleeves),
        palms = parts.hands,
        set = new Set(palms),
        b = new T.Box3(),
        cc = new T.Vector3(),
        pp = new T.Vector3(),
        sz = new T.Vector3();
      root.updateMatrixWorld(true);
      for (const m of root.children) {
        if (!m.isMesh || sleeves.has(m) || m === av.headG || m === av.trunkG) continue;
        b.setFromObject(m);
        b.getCenter(cc);
        b.getSize(sz);
        if (sz.length() / 2 <= 0.045 && palms.some((q) => cc.distanceTo(q.getWorldPosition(pp)) < 0.12)) set.add(m);
      }
      return set;
    };
    F.check = (i, id) => {
      const g = CU.gestures(i).find((x) => x.id === id);
      S.sample(i, g.key, 0);
      for (let k = 0; k < 10; k++) S.sample(i, g.key, 1 / 60);
      const scene = CU.scene();
      scene.updateMatrixWorld(true);
      const pts = g.look.map((n) => new T.Vector3(...CU.point(n))),
        target = pts.reduce((a, q) => a.add(q), new T.Vector3()).multiplyScalar(1 / pts.length),
        [th, ph, r] = g.cam,
        s = Math.sin(ph),
        cam = F.cam;
      cam.position.set(target.x + r * s * Math.sin(th), target.y + r * Math.cos(ph), target.z + r * s * Math.cos(th));
      cam.up.set(0, 1, 0);
      cam.lookAt(target);
      cam.updateMatrixWorld(true);
      cam.updateProjectionMatrix();
      let ndc = 0;
      const v = new T.Vector3();
      for (const q of pts) {
        v.copy(q).project(cam);
        ndc = Math.max(ndc, Math.abs(v.x), Math.abs(v.y), v.z > 1 || v.z < -1 ? 9 : 0);
      }
      // line of sight: only the target (look objects and what the looking hands hold), the hands or cloth may lie in front
      const roots = new Set(g.look.filter((n) => O[n]).map((n) => O[n])),
        hands = g.look.filter((n) => n === 'handL' || n === 'handR').map((n) => n.slice(4));
      if (g.look.includes('chasenTips')) roots.add(O.chasen);
      for (const h of S.STEPS[i].holds || []) if (hands.includes(h.hand) && g.key >= h.t0 - 0.4 && g.key <= h.t1 + 0.4 && O[h.o]) roots.add(O[h.o]);
      const handSet = F.handSet(),
        cloth = new Set([O.fukusa, O.chakin].filter(Boolean)),
        av = window.__sadoAvatar();
      av.headG.parent.traverse((m) => m.isMesh && m.geometry.computeBoundingSphere());
      O.fukusa.geometry.computeBoundingSphere();
      const blocked = [],
        dir = new T.Vector3();
      pts.forEach((q, k) => {
        const d = q.distanceTo(cam.position);
        dir.subVectors(q, cam.position).normalize();
        F.ray.set(cam.position, dir);
        F.ray.near = 0;
        F.ray.far = d - 0.004;
        for (const h of F.ray.intersectObject(scene, true)) {
          const o = h.object;
          if (!o.isMesh || !isVisible(o) || o.layers.mask === 2) continue; // layer 1 only: the close-up's own trails
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          if (mats.every((m) => !m.visible || (m.transparent && m.opacity < 0.5))) continue;
          if (handSet.has(o) || under(o, roots) || under(o, cloth)) continue;
          blocked.push(g.look[k] + ' behind ' + F.nameOf(o));
          break;
        }
      });
      // face-on: the drawn cloth's area-weighted normal against the camera's direction
      let faceOn = null;
      if (g.faceOn) {
        const f = O.fukusa,
          geo = f.geometry,
          pos = geo.attributes.position,
          I = geo.index.array;
        f.updateMatrixWorld(true);
        const P = [];
        for (let k = 0; k < pos.count; k++) P.push(new T.Vector3().fromBufferAttribute(pos, k).applyMatrix4(f.matrixWorld));
        const N = [],
          e1 = new T.Vector3(),
          e2 = new T.Vector3();
        let best = null,
          bestA = 0;
        for (let k = 0; k < I.length; k += 3) {
          e1.subVectors(P[I[k + 1]], P[I[k]]);
          e2.subVectors(P[I[k + 2]], P[I[k]]);
          const n = new T.Vector3().crossVectors(e1, e2),
            a = n.length();
          if (a > bestA) {
            bestA = a;
            best = n;
          }
          N.push(n);
        }
        const sum = new T.Vector3();
        for (const n of N) sum.addScaledVector(n, n.dot(best) < 0 ? -1 : 1);
        faceOn = Math.abs(sum.normalize().dot(new T.Vector3().subVectors(target, cam.position).normalize()));
      }
      return { ndc, blocked, faceOn, want: g.faceOn || null, core: g.core };
    };
  });
  const list = await ev(p, () => [0, 1, 2, 3, 4, 5, 6, 7].flatMap((i) => window.__sado.closeup.gestures(i).map((g) => [i, g.id])));
  let worst = 0;
  for (const [i, id] of list) {
    const r = await ev(p, ([i, id]) => window.__cuf.check(i, id), [i, id]);
    worst = Math.max(worst, r.ndc);
    ok(r.ndc < 0.9, `${teacher} ${id}: look points out of frame (|NDC| ${r.ndc.toFixed(2)})`);
    ok(!r.blocked.length, `${teacher} ${id}: line of sight blocked: ${r.blocked.join(', ')}`);
    if (r.want) ok(r.faceOn >= 0.8, `${teacher} ${id}: cloth face-on ${r.faceOn && r.faceOn.toFixed(2)} < 0.8`);
    if (r.want) log(`  ${teacher} ${id} face-on ${r.faceOn.toFixed(2)}`);
  }
  log(`  ${teacher}: ${list.length} gestures framed, worst |NDC| ${worst.toFixed(2)}`);
  await ev(p, () => window.__sado.setMotion('pictures'));
}

// ---- layout ----
async function layout(p) {
  const sizes = [[1280, 800], [1024, 768], [768, 1024], [390, 844], [360, 640], [844, 390]];
  for (const [w, h] of sizes) {
    await p.setViewportSize({ width: w, height: h });
    await frames(p, 2);
    await ev(p, () => window.__sado.hold(2, 15.0));
    await until(p, () => window.__sado.closeup.state().shown === 'G2c' && window.__sado.closeup.state().rect, null, 10000);
    // let the placement settle (resize is debounced 150 ms; placement is checked every 300 ms)
    let prev = '';
    for (let k = 0; k < 12; k++) {
      await p.waitForTimeout(350);
      const r = JSON.stringify((await state(p)).rect);
      if (r === prev) break;
      prev = r;
    }
    const res = await ev(p, () => {
      const st = window.__sado.closeup.state(),
        rect = (sel) => {
          const el = document.querySelector(sel);
          if (!el || el.hidden) return null;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 ? { sel, x: r.left, y: r.top, w: r.width, h: r.height } : null;
        };
      return {
        mode: st.mode,
        rect: st.rect,
        focus: window.__sado.closeup.focusBox('G2c'),
        obs: ['.brand', '#settingsToggle', '#gesturesToggle', '.sub', '.ctrl', '#ask', '#meter', '#drink'].map(rect).filter(Boolean),
      };
    });
    const L = `layout ${w}×${h}`;
    if (!ok(res.rect, `${L}: no inset or chip shown (mode ${res.mode})`)) continue;
    const r = res.rect;
    ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= w + 0.5 && r.y + r.h <= h + 0.5, `${L}: the ${res.mode} is off screen ${JSON.stringify(r)}`);
    for (const o of res.obs) ok(!hit(r, o), `${L}: the ${res.mode} covers ${o.sel}`);
    if (res.focus && res.mode === 'inset') ok(!hit(r, res.focus), `${L}: the inset covers the hands it shows`);
    if (w === 844) ok(res.mode === 'chip', `${L}: expected the chip, got ${res.mode}`);
    log(`  ${L}: ${res.mode} ${Math.round(r.w)}×${Math.round(r.h)} at ${Math.round(r.x)},${Math.round(r.y)}`);
  }
  await p.setViewportSize({ width: 1024, height: 768 });
  await frames(p, 2);
}

// ---- auto show / hide, off, seeking, tiers ----
async function showHide(p, teacher) {
  const st0 = await ev(p, () => window.__sado.closeup.stats());
  if (st0.tier === 'still' || (await ev(p, () => window.__sado.closeup.state().software))) {
    ok(st0.tier === 'still', `${teacher}: a software renderer should start on the still tier (got ${st0.tier})`);
  }
  await ev(p, () => window.__sado.hold(2, 9.0));
  await p.waitForTimeout(700);
  ok(!(await state(p)).shown, `${teacher}: an inset at t 9.0, before the first window`);
  // the window of G2a opens at 9.5 (shown from 9.25): appear after 0.2 s
  const appear = await ev(p, () =>
    new Promise((res) => {
      window.__sado.hold(2, 9.3);
      const t0 = performance.now();
      const f = () => {
        const s = window.__sado.closeup.state();
        if (s.shown === 'G2a') return res(performance.now() - t0);
        if (performance.now() - t0 > 8000) return res(-1);
        requestAnimationFrame(f);
      };
      requestAnimationFrame(f);
    }),
  );
  ok(appear >= 190 && appear < 6000, `${teacher}: the inset should appear 0.2 s after the window opens (took ${appear.toFixed(0)} ms)`);
  const gone = await ev(p, () =>
    new Promise((res) => {
      window.__sado.hold(2, 29.2); // after G2i (ends 28.6, shown until 29.1); G2j starts at 29.8
      const t0 = performance.now();
      const f = () => {
        if (!window.__sado.closeup.state().shown) return res(performance.now() - t0);
        if (performance.now() - t0 > 8000) return res(-1);
        requestAnimationFrame(f);
      };
      requestAnimationFrame(f);
    }),
  );
  ok(gone >= 490 && gone < 6000, `${teacher}: the inset should go 0.5 s after the window closes (took ${gone.toFixed(0)} ms)`);
  log(`  ${teacher}: appears after ${appear.toFixed(0)} ms, goes after ${gone.toFixed(0)} ms`);
  // seeking: the gesture at the new time is due in the next frame
  await ev(p, () => window.__sado.go(2, 20.0));
  await frames(p, 1);
  ok((await state(p)).due === 'G2e', `${teacher}: after __sado.go(2, 20) G2e should be due (got ${(await state(p)).due})`);
  if (teacher !== 'shizue') return;
  // software renderer: no live renders so far
  ok((await ev(p, () => window.__sado.closeup.stats().renders)) === 0, 'still tier: no live renders expected');
  // forced live tier: renders, spaced at least 50 ms apart
  await ev(p, () => {
    window.__sado.closeup.setTier('live');
    window.__sado.setMotion('smooth');
    window.__sado.go(2, 13.0); // playing: the scene changes every frame
  });
  await until(p, () => window.__sado.closeup.state().shown);
  await p.waitForTimeout(2500);
  const live = await ev(p, () => window.__sado.closeup.stats());
  ok(live.renders >= 3, `live tier: expected live renders (got ${live.renders})`);
  ok(live.minGap == null || live.minGap >= 50, `live tier: renders closer than 50 ms (${live.minGap} ms)`);
  log(`  live tier: ${live.renders} renders, shortest gap ${live.minGap} ms, ${live.msPerRender} ms each`);
  // Close-ups: off hides the inset and stops the renders
  await setting(p, '#closeupBtn');
  await frames(p, 2);
  const a = await ev(p, () => window.__sado.closeup.stats().renders);
  await p.waitForTimeout(1500);
  const s1 = await state(p),
    b = await ev(p, () => window.__sado.closeup.stats().renders);
  ok(!s1.on && s1.hiddenBy === 'off' && s1.mode === 'hidden', `off: the inset should be hidden (${s1.hiddenBy}, ${s1.mode})`);
  ok(a === b, `off: renders went on (${a} -> ${b})`);
  ok((await ev(p, () => localStorage.getItem('sado.closeups'))) === 'off', 'off: the setting should be remembered');
  await setting(p, '#closeupBtn');
  ok((await state(p)).on, 'Close-ups: auto again');
  await ev(p, () => {
    window.__sado.closeup.setTier('still');
    window.__sado.setMotion('pictures');
  });
}

// ---- slow replay ----
async function replay(p, teacher) {
  const L = `${teacher} replay`;
  if (teacher === 'shizue') await setting(p, '#voice'); // the voice on, so "nothing is said" means something
  await ev(p, () => {
    window.__sado.go(2, 15.0);
    window.__sado.hold(2, 15.0); // keeps the line and caption of go(), stops the clock: the way back can be compared exactly
  });
  await until(p, () => window.__sado.closeup.state().shown === 'G2c');
  const before = await ev(p, () => {
    const S = window.__sado,
      c = S.cam,
      spy = (window.__spy = { say: [], cancel: 0 });
    const tts = S.tts,
      say = tts.say,
      cancel = tts.cancel;
    tts.say = function (u, o) {
      spy.say.push(typeof u === 'string' ? u : u && u.en);
      return say.call(this, u, o);
    };
    tts.cancel = function () {
      spy.cancel++;
      return cancel.call(this);
    };
    return { now: S.now(), cam: { target: c.target.toArray(), theta: c.theta, phi: c.phi, r: c.r, fov: c.fov, goal: c.goal && { target: c.goal.target.toArray(), theta: c.goal.theta, phi: c.goal.phi, r: c.goal.r } } };
  });
  await p.locator('body').press('c');
  await frames(p, 1);
  let s = await state(p);
  ok(s.replay && s.replay.rate === 0.5 && s.replay.id === 'G2c', `${L}: key C should replay G2c at ×0.5 (${JSON.stringify(s.replay)})`);
  ok(s.hiddenBy === 'replay' && s.mode === 'hidden', `${L}: the inset should give way to the replay`);
  ok(!(await p.locator('#replayBar').isHidden()), `${L}: the replay bar should show`);
  ok((await p.textContent('#line')).startsWith('Slow replay ×0.5 · Diagonal upright · '), `${L}: the caption should say "Slow replay ×0.5 · Diagonal upright · …"`);
  const moved = await ev(p, () => {
    const C = window.__sado.closeup,
      a = C.state().replay.t;
    window.__sado.tick(2);
    return C.state().replay.t - a;
  });
  ok(Math.abs(moved - 1) < 0.06, `${L}: tick(2) should move the replay by about 1 s (moved ${moved.toFixed(3)})`);
  // a question's answer is not spoken during a replay
  const q = p.locator('#qs button').first();
  if (ok(await q.isVisible(), `${L}: no question to ask`)) {
    await q.click();
    ok((await state(p)).replay, `${L}: a question should not end the replay`);
  }
  // Space pauses (focus on the pause button: its own click), and again with the focus on the page: Next is not pressed
  await p.focus('#rpPlay');
  await p.keyboard.press(' ');
  s = await state(p);
  ok(s.replay && s.replay.paused, `${L}: Space should pause`);
  await ev(p, () => document.activeElement && document.activeElement.blur());
  await p.keyboard.press(' ');
  ok((await state(p)).replay.paused === false, `${L}: Space (focus on the page) should play again`);
  await p.keyboard.press('k');
  const tp = (await state(p)).replay.t;
  await ev(p, () => window.__sado.tick(1));
  ok((await state(p)).replay.t === tp, `${L}: paused replay moved`);
  await p.keyboard.press('ArrowRight');
  ok(Math.abs((await state(p)).replay.t - tp - 0.25) < 1e-6, `${L}: → should step 0.25 s while paused`);
  await p.keyboard.press('1');
  ok((await state(p)).replay.rate === 0.25, `${L}: key 1 should set ×0.25`);
  ok((await ev(p, () => window.__sado.now().step)) === 2, `${L}: the keys must not press Next`);
  const spy1 = await ev(p, () => window.__spy);
  ok(spy1.cancel >= 1, `${L}: TTS.cancel should be called`);
  ok(spy1.say.length === 0, `${L}: nothing may be said during a replay (${spy1.say.join(' | ')})`);
  await p.keyboard.press('Escape');
  await frames(p, 1);
  const after = await ev(p, () => {
    const S = window.__sado,
      c = S.cam;
    return { now: S.now(), replay: S.closeup.state().replay, cam: { fov: c.fov, goal: c.goal && { target: c.goal.target.toArray(), theta: c.goal.theta, phi: c.goal.phi, r: c.goal.r }, target: c.target.toArray(), theta: c.theta, phi: c.phi, r: c.r } };
  });
  ok(!after.replay, `${L}: Escape should end the replay`);
  for (const k of ['step', 't', 'lineIdx', 'caption', 'motion', 'masterView', 'paused', 'playing'])
    ok(JSON.stringify(after.now[k]) === JSON.stringify(before.now[k]), `${L}: ${k} not restored (${JSON.stringify(before.now[k])} -> ${JSON.stringify(after.now[k])})`);
  const want = before.cam.goal || before.cam,
    got = after.cam.goal || after.cam;
  ok(after.cam.fov === before.cam.fov, `${L}: camera lens not restored`);
  ok(['theta', 'phi', 'r'].every((k) => Math.abs(got[k] - want[k]) < 1e-9) && got.target.every((v, k) => Math.abs(v - want.target[k]) < 1e-9), `${L}: camera goal not restored exactly (${JSON.stringify(want)} -> ${JSON.stringify(got)})`);
  ok((await ev(p, () => window.__spy.say.length)) === 0, `${L}: the way back said a line that was not cut off`);
  // a line the replay cut off is said again, once
  await ev(p, () => {
    const tts = window.__sado.tts;
    window.__busyDesc = Object.getOwnPropertyDescriptor(tts, 'busy');
    Object.defineProperty(tts, 'busy', { get: () => true, configurable: true });
  });
  await p.locator('body').press('c');
  await frames(p, 1);
  await ev(p, () => Object.defineProperty(window.__sado.tts, 'busy', window.__busyDesc));
  ok((await state(p)).replay && (await state(p)).replay.saved.busy, `${L}: the replay should note the line in progress`);
  await p.keyboard.press('Escape');
  await ev(p, () => window.__sado.tick(0.5));
  const said = await ev(p, () => ({ say: window.__spy.say, line: window.__sado.now().line }));
  if (teacher === 'shizue') ok(said.say.length === 1 && said.say[0] === (said.line.en || said.line), `${L}: the cut-off line should be said again once (${JSON.stringify(said.say)})`);
  // focus goes back to what started the replay: a card of the panel, the inset's picture
  await p.keyboard.press('g');
  await until(p, () => !document.getElementById('gesturesPanel').hidden);
  const card = p.locator('#gesturesList .gcard').nth(4);
  await card.click();
  ok((await state(p)).replay && (await state(p)).replay.id === 'G2e', `${L}: a card should replay its own gesture`);
  ok(await p.locator('#gesturesPanel').isHidden(), `${L}: the panel steps aside during the replay`);
  await p.keyboard.press('Escape');
  ok(!(await p.locator('#gesturesPanel').isHidden()), `${L}: the panel should come back after the replay`);
  ok(await ev(p, () => document.activeElement === document.querySelectorAll('#gesturesList .gcard')[4]), `${L}: focus should go back to the card`);
  await p.keyboard.press('Escape');
  ok(await p.locator('#gesturesPanel').isHidden(), `${L}: Escape should close the panel`);
  ok(await ev(p, () => document.activeElement.id === 'gesturesToggle'), `${L}: focus should go back to the Gestures button`);
  if (ok(await until(p, () => window.__sado.closeup.state().mode === 'inset'), `${L}: the inset should come back after the panel closes`)) {
    await p.click('#closeupPic');
    ok((await state(p)).replay, `${L}: the inset's picture should start a replay`);
    await p.keyboard.press('Escape');
    ok(await ev(p, () => document.activeElement.id === 'closeupPic'), `${L}: focus should go back to the inset's picture (${await ev(p, () => document.activeElement.id)})`);
  }
  // Next ends a replay without going back, then does its own work
  await p.locator('body').press('c');
  await p.click('#next');
  const n = await ev(p, () => ({ step: window.__sado.now().step, replay: window.__sado.closeup.state().replay }));
  ok(n.step === 3 && !n.replay, `${L}: Next should end the replay and go to step 4 (${JSON.stringify(n)})`);
  // not offered in the guest part
  await ev(p, () => window.__sado.go(8));
  ok((await ev(p, () => window.__sado.closeup.play('G2c'))) === false, `${L}: no replay in the guest part`);
  if (teacher === 'shizue') await setting(p, '#voice');
  await ev(p, () => window.__sado.go(2, 15));
}

// ---- Master's view ----
async function master(p) {
  await ev(p, () => window.__sado.hold(2, 15.0));
  await setting(p, '#camMaster');
  await until(p, () => window.__sado.closeup.state().shown);
  await frames(p, 3);
  let s = await state(p);
  ok(s.mode === 'chip', `master: the inset should start as the chip (got ${s.mode})`);
  ok(/^Close-up: Diagonal upright\. /.test(await p.getAttribute('#closeupChipMain', 'aria-label')), 'master: the chip should be named "Close-up: <title>. <how-to>"');
  await p.click('#closeupChipExpand');
  await ev(p, () => {
    window.__sado.closeup.setTier('live');
    window.__sado.go(2, 15.0); // playing, so the inset has something new to render
  });
  await p.waitForTimeout(1500);
  const st = await ev(p, () => window.__sado.closeup.stats());
  s = await state(p);
  ok(s.mode === 'inset', `master: expanded inset (got ${s.mode})`);
  ok(st.renders > 0 && st.bodyHidden === 0, `master: the inset should render with her body visible (renders ${st.renders}, hidden ${st.bodyHidden})`);
  ok(await ev(p, () => window.__sado.now().masterView), 'master: still in Master\'s view');
  await ev(p, () => window.__sado.closeup.setTier('still'));
  await setting(p, '#camGuest');
}

// ---- accessibility ----
async function a11y(p) {
  await ev(p, () => {
    window.__sado.hold(2, 26.0);
    const live = document.getElementById('closeupLive');
    window.__liveN = [];
    new MutationObserver(() => window.__liveN.push(live.textContent)).observe(live, { childList: true, characterData: true, subtree: true });
  });
  await until(p, () => window.__sado.closeup.state().shown === 'G2h');
  await ev(p, () => window.__sado.hold(2, 23.0));
  await until(p, () => window.__sado.closeup.state().shown === 'G2f');
  // open and close the settings: the inset hides and comes back with the same gesture; it is not announced again
  await p.click('#settingsToggle');
  await frames(p, 2);
  await p.click('#settingsClose');
  await until(p, () => window.__sado.closeup.state().shown === 'G2f');
  await frames(p, 2);
  const said = await ev(p, () => window.__liveN.filter((x) => x));
  ok(said.length >= 1 && said.filter((x) => x === 'Close-up: Fold in half').length <= 1, `a11y: "Close-up: Fold in half" announced more than once (${JSON.stringify(said)})`);
  const name = await p.getAttribute('#closeupPic', 'aria-label');
  ok(name === 'Close-up: Fold in half. Bring the far corner down onto the near corner, over the thumb. Replay slowly.', `a11y: inset name "${name}"`);
  ok(await ev(p, () => [...document.querySelectorAll('#closeup canvas, .gcard canvas')].every((c) => c.getAttribute('aria-hidden') === 'true')), 'a11y: canvases should be aria-hidden');
  await p.keyboard.press('g');
  const n = await ev(p, () => window.__sado.closeup.gestures(2).length);
  const cards = p.getByRole('button', { name: /Replay slowly$/ });
  ok((await cards.count()) >= n, `a11y: ${await cards.count()} named cards, expected ${n}`);
  ok((await p.getByRole('button', { name: /Fold in half 半分に畳む hanbun ni tatamu Bring the far corner/ }).count()) === 1, 'a11y: a card should be named by its number, title, term, how-to and "Replay slowly"');
  ok((await p.getAttribute('#gesturesToggle', 'aria-label')) === `Gestures ${n}`, 'a11y: the Gestures button should carry the count');
  ok((await p.locator('#gesturesList [lang="ja"]').count()) >= n, 'a11y: the terms should be marked lang="ja"');
  await p.keyboard.press('Escape');
}

// ---- the guest part ----
async function guestRun(b, html, teacher, on) {
  const { p, errs, close } = await openRoom(b, html, { teacher, viewport: { width: 1024, height: 768 }, hash: on ? '' : 'closeups=off' });
  const tick = (s) => ev(p, (s) => window.__sado.tick(s), s);
  const seen = [];
  const look = async (label) => {
    await p.waitForTimeout(500);
    await frames(p, 2);
    const s = await state(p);
    seen.push({ label, g: s.guest, mode: s.mode, hiddenBy: s.hiddenBy });
  };
  // through steps 7 and 8 first, so that their flipbooks are made in the background as they play; the rest just before step 9
  await ev(p, () => window.__sado.go(8));
  await look('Greet with the fan');
  await p.click('#drink');
  await tick(3);
  await p.waitForTimeout(1200);
  for (let k = 0; k < 120 && (await ev(p, () => window.__sado.dbg().phase)) < 1; k++) {
    await tick(0.2);
    await p.waitForTimeout(120);
  }
  await look('Take the sweet');
  await p.click('#drink');
  await tick(14);
  await look('whisk');
  for (let k = 0; k < 200; k++) {
    await p.keyboard.press(k % 2 ? 'ArrowLeft' : 'ArrowRight');
    if (k % 5 === 4) await tick(0.3);
    if (await p.$('#drink')) break;
  }
  await p.click('#drink');
  await tick(1.2);
  let viewOff = false;
  for (let i = 0; i < 14; i++) {
    const d = await p.$('#drink');
    if (!d) break;
    const label = (await d.textContent()).trim();
    if (label === 'Turn it' && !viewOff) {
      // the bowl view gives way to the flipbook; without it the live view shows
      await look('Turn it (bowl view)');
      await setting(p, '#camBowl');
      viewOff = true;
    }
    await look(label);
    await d.click();
    await tick(1.2);
  }
  await look('end');
  const fin = await ev(p, () => {
    const O = window.__sado.O,
      r = (v) => v.toArray().map((x) => +x.toFixed(5));
    return { bowl: r(O.bowl.position), rot: [O.bowl.rotation.x, O.bowl.rotation.y, O.bowl.rotation.z].map((x) => +x.toFixed(5)), tea: O.tea.visible, fill: O.tea.userData.fill, froth: O.froth.visible, chasen: r(O.chasen.position), chasenRot: [O.chasen.rotation.x, O.chasen.rotation.z].map((x) => +x.toFixed(5)), end: !document.getElementById('endCard').hidden, evalInGuest: window.__sado.closeup.stats().evalInGuest };
  });
  await close();
  return { seen, fin, errs };
}
async function guest(b, html, teacher) {
  const on = await guestRun(b, html, teacher, true),
    off = await guestRun(b, html, teacher, false);
  const L = `${teacher} guest`;
  ok(on.fin.evalInGuest === 0, `${L}: the scene was laid out at other moments ${on.fin.evalInGuest} times during the guest part`);
  ok(on.fin.end, `${L}: the end card should show`);
  const { evalInGuest: a, ...fa } = on.fin,
    { evalInGuest: b2, ...fb } = off.fin;
  ok(JSON.stringify(fa) === JSON.stringify(fb), `${L}: close-ups changed the guest's bowl, tea or whisk: ${JSON.stringify(fa)} vs ${JSON.stringify(fb)}`);
  const want = {
    'Greet with the fan': { view: 'flip', book: 'G0b-alt' },
    'Take the sweet': null,
    whisk: { view: 'flip', book: 'G6b' },
    Bow: { view: 'flip', book: 'G7d-alt' },
    'Lift the bowl': { view: 'flip', book: 'G7a' },
    'Turn it (bowl view)': { view: 'flip', book: 'G7b' },
    'Turn it': { view: 'live', book: 'G7b', mini: true, arrow: true, front: true },
    'Sip 1 of 3': null,
    'Wipe the rim': { view: 'svg', diagram: true },
    'Turn it back': { view: 'flip', book: 'G7b' },
    'Place and admire': { view: 'live', front: true },
    'Thank the host': { view: 'flip', book: 'G7b' },
    end: null,
  };
  for (const x of on.seen) {
    if (!(x.label in want)) continue;
    const w = want[x.label],
      g = x.g || {};
    if (!w) {
      ok(x.mode === 'hidden', `${L} "${x.label}": no close-up expected (mode ${x.mode})`);
      continue;
    }
    ok(x.mode === 'inset', `${L} "${x.label}": expected the card (mode ${x.mode}, hidden by ${x.hiddenBy})`);
    for (const k of Object.keys(w)) ok(g[k] === w[k], `${L} "${x.label}": ${k} ${JSON.stringify(g[k])}, expected ${JSON.stringify(w[k])}`);
    if (w.book) ok(/^As (Shizue-sensei|Urone If) did it/.test(g.caption), `${L} "${x.label}": the flipbook caption "${g.caption}"`);
  }
  for (const x of off.seen) ok(x.mode === 'hidden', `${L} (off) "${x.label}": a close-up showed with close-ups off`);
  log(`  ${L}: ${on.seen.map((x) => x.label + '=' + (x.mode === 'hidden' ? '-' : (x.g && x.g.view) + (x.g && x.g.book ? ':' + x.g.book : ''))).join(', ')}`);
  ok(!on.errs.length && !off.errs.length, `${L}: page errors ${JSON.stringify([...on.errs, ...off.errs])}`);
}

// ---- reduced motion ----
async function reduced(b, html) {
  const { p, errs, close } = await openRoom(b, html, { viewport: { width: 1024, height: 768 }, reducedMotion: 'reduce' });
  await ev(p, () => window.__sado.hold(2, 15.0));
  await until(p, () => window.__sado.closeup.state().shown === 'G2c');
  const tr = await ev(p, () => [getComputedStyle(document.getElementById('closeup')).transitionDuration, getComputedStyle(document.getElementById('closeupChip')).transitionDuration]);
  ok(tr.every((x) => x.split(',').every((d) => parseFloat(d) === 0)), `reduced: transitions ${JSON.stringify(tr)}`);
  await p.locator('body').press('c');
  await frames(p, 1);
  const c = await ev(p, () => ({ goal: window.__sado.cam.goal, fov: window.__sado.cam.fov, replay: window.__sado.closeup.state().replay }));
  ok(c.replay && c.goal === null && c.fov === 30, `reduced: the replay camera should cut (goal ${JSON.stringify(c.goal)}, fov ${c.fov})`);
  await p.keyboard.press('Escape');
  const back = await ev(p, () => window.__sado.cam.goal);
  ok(back === null, 'reduced: the way back should cut too');
  // the guest part: the flipbook shows its key frame and waits for a press
  await ev(p, () => window.__sado.go(8));
  await until(p, () => (window.__sado.closeup.state().guest || {}).view === 'flip');
  const f0 = (await state(p)).guest;
  await p.waitForTimeout(1200);
  const f1 = (await state(p)).guest;
  ok(f0 && !f0.playing && f0.frame === f1.frame, `reduced: the flipbook should not play by itself (${JSON.stringify([f0 && f0.frame, f1 && f1.frame])})`);
  await p.click('#closeupPic');
  await p.waitForTimeout(1200);
  const f2 = (await state(p)).guest;
  ok(f2.playing && f2.frame !== f1.frame, 'reduced: pressing the picture should play the flipbook');
  ok(!errs.length, `reduced: page errors ${JSON.stringify(errs)}`);
  await close();
}

module.exports = async function browserChecks(argv) {
  const html = argv.find((a) => a.endsWith('.html')) || 'dist/sado-tea-room.html';
  const opt = (n) => {
    const i = argv.indexOf('--' + n);
    return i < 0 ? null : argv[i + 1];
  };
  const teachers = (opt('teacher') || 'shizue,ifu').split(','),
    only = opt('only') ? new Set(opt('only').split(',')) : null,
    want = (x) => !only || only.has(x);
  const b = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
  const t0 = Date.now();
  try {
    for (const teacher of teachers) {
      log(`=== ${teacher}`);
      const { p, errs, close } = await openRoom(b, html, { teacher, viewport: { width: 640, height: 480 } });
      if (want('framing')) await framing(p, teacher);
      await p.setViewportSize({ width: 1024, height: 768 });
      if (want('show')) await showHide(p, teacher);
      if (want('layout') && teacher === 'shizue') await layout(p);
      if (want('replay')) await replay(p, teacher);
      if (want('master') && teacher === 'shizue') await master(p);
      if (want('a11y') && teacher === 'shizue') await a11y(p);
      ok(!errs.length, `${teacher}: page errors ${JSON.stringify(errs)}`);
      await close();
      if (want('guest')) await guest(b, html, teacher);
    }
    if (want('reduced')) await reduced(b, html);
  } finally {
    await b.close();
  }
  if (fails.length) {
    for (const f of fails) log('FAIL ' + f);
    process.exit(1);
  }
  log(`closeup-test --browser: all checks passed (${teachers.join(', ')}; ${((Date.now() - t0) / 1000).toFixed(0)} s)`);
};
