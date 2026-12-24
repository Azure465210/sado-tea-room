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
//              again once; focus goes back to the card or picture that started it; the replay returns by itself at its end,
//              or loops; Again, the second view, play(id) / stop(); Next, the pills and the pose pictures end it.
//   master   – Master's view starts with the chip; the expanded inset renders with her body visible; a replay returns to it.
//   a11y     – names of the inset, the chip and the cards; the live region announces a gesture once.
//   panel    – the Key gestures panel: key G, one still per card, the honest line, the guest guide closes it, a new teacher
//              gets new stills, and on a phone it leaves no room for the inset.
//   guest    – the guest part, with close-ups on and off: no scene evaluation at other moments, the same bowl, tea and whisk
//              at the end, and each stage shows its flipbook, drawing or live view.
//   reduced  – prefers-reduced-motion: no transitions, the replay camera cuts, trails are drawn complete, the flipbooks wait
//              for a press.
//   fukusa   – the two buttons of step 3 (51-fukusa-reference.js), both teachers: shown in step 3 only; "Watch avatar" starts
//              the fold again at fukusaStart with the folding camera, the right first line (said once), from a slow replay,
//              from Master's view, with the inset, the chip and the list following; "Watch video" opens the dialog, pauses,
//              cancels the line, takes no lesson or close-up keys, ends a replay first, and closing restores the lesson and
//              says a cut line once; at 1280×800, 390×844, 844×390 and 360×640 the buttons, the caption, the inset or chip,
//              the list and the step controls do not cover each other and the tap area is 44 px high; no two controls
//              share a name.
// Exit code 1 when a check fails.
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

const LAUNCH_ARGS = ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'];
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
    log(`  ${L}: ${res.mode} ${Math.round(r.w)}×${Math.round(r.h)} at ${Math.round(r.x)},${Math.round(r.y)}` + (res.focus ? `, hands from y ${Math.round(res.focus.y)}` : ''));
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
  await ev(p, () => window.__sado.hold(2, 2.0));
  await frames(p, 2);
  // the window of G2a opens at 9.5 (shown from 9.25): appear 0.2 s after the seek (a jump: the wait starts at the new place)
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
  ok(appear >= 199 && appear < 6000, `${teacher}: the inset should appear 0.2 s after the window opens (took ${appear.toFixed(0)} ms)`);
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
  ok(gone >= 499 && gone < 6000, `${teacher}: the inset should go 0.5 s after the window closes (took ${gone.toFixed(0)} ms)`);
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
const camState = (p) =>
  ev(p, () => {
    const c = window.__sado.cam;
    return { target: c.target.toArray(), theta: c.theta, phi: c.phi, r: c.r, fov: c.fov, goal: c.goal && { target: c.goal.target.toArray(), theta: c.goal.theta, phi: c.goal.phi, r: c.goal.r }, pressed: ['camGuest', 'camClose', 'camTop', 'camMaster'].map((id) => document.getElementById(id).getAttribute('aria-pressed')) };
  });
const replayState = async (p) => (await state(p)).replay;
async function replay(p, teacher) {
  const L = `${teacher} replay`;
  if (teacher === 'shizue') await setting(p, '#voice'); // the voice on, so "nothing is said" means something
  await ev(p, () => {
    window.__sado.go(2, 15.0);
    window.__sado.hold(2, 15.0); // keeps the line and caption of go(), stops the clock: the way back can be compared exactly
  });
  await until(p, () => window.__sado.closeup.state().shown === 'G2c');
  await ev(p, () => {
    const spy = (window.__spy = { say: [], cancel: 0 }),
      tts = window.__sado.tts,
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
  });
  const before = { now: await ev(p, () => window.__sado.now()), cam: await camState(p) };
  await p.locator('body').press('c');
  await frames(p, 1);
  let s = await state(p);
  ok(s.replay && s.replay.rate === 0.5 && s.replay.id === 'G2c', `${L}: key C should replay G2c at ×0.5 (${JSON.stringify(s.replay)})`);
  ok(s.hiddenBy === 'replay' && s.mode === 'hidden', `${L}: the inset should give way to the replay`);
  ok(!(await p.locator('#replayBar').isHidden()), `${L}: the replay bar should show`);
  ok(await ev(p, () => document.activeElement.id === 'rpPlay'), `${L}: focus should go to the replay's pause button`);
  ok((await p.textContent('#line')).startsWith('Slow replay ×0.5 · Diagonal upright · '), `${L}: the caption should say "Slow replay ×0.5 · Diagonal upright · …"`);
  ok(/^Slow replay of Diagonal upright, about \d+ seconds\. Press Escape to return\.$/.test(await p.textContent('#closeupLive')), `${L}: the replay should be announced ("${await p.textContent('#closeupLive')}")`);
  ok((await ev(p, () => window.__sado.now())).motion === 'smooth', `${L}: a replay always plays smoothly`);
  ok(await p.locator('#ask').isHidden(), `${L}: the questions should step aside during a replay`);
  const moved = await ev(p, () => {
    const C = window.__sado.closeup,
      a = C.state().replay.t;
    window.__sado.tick(2);
    return C.state().replay.t - a;
  });
  ok(Math.abs(moved - 1) < 0.06, `${L}: tick(2) should move the replay by about 1 s (moved ${moved.toFixed(3)})`);
  // Space pauses (focus on the pause button: its own click), and again with the focus on the page: Next is not pressed
  await p.focus('#rpPlay');
  await p.keyboard.press(' ');
  ok((await replayState(p)).paused, `${L}: Space should pause`);
  ok((await p.textContent('#rpPlayText')) === 'Play', `${L}: the pause button should read "Play" while paused`);
  await ev(p, () => document.activeElement && document.activeElement.blur());
  await p.keyboard.press(' ');
  ok((await replayState(p)).paused === false, `${L}: Space (focus on the page) should play again`);
  await p.keyboard.press('k');
  const tp = (await replayState(p)).t;
  await ev(p, () => window.__sado.tick(1));
  ok((await replayState(p)).t === tp, `${L}: paused replay moved`);
  await p.keyboard.press('ArrowRight');
  ok(Math.abs((await replayState(p)).t - tp - 0.25) < 1e-6, `${L}: → should step 0.25 s while paused`);
  await p.keyboard.press('ArrowLeft');
  ok(Math.abs((await replayState(p)).t - tp) < 1e-6, `${L}: ← should step back 0.25 s`);
  await p.keyboard.press('1');
  ok((await replayState(p)).rate === 0.25, `${L}: key 1 should set ×0.25`);
  ok((await p.textContent('#line')).startsWith('Slow replay ×0.25 · '), `${L}: the caption should show the new speed`);
  await p.keyboard.press('2');
  ok((await replayState(p)).rate === 0.5, `${L}: key 2 should set ×0.5`);
  ok((await ev(p, () => window.__sado.now().step)) === 2, `${L}: the keys must not press Next`);
  // a camera button only moves the replay camera; the lesson's own view comes back with the lesson
  await setting(p, '#camTop');
  ok((await replayState(p)) && (await replayState(p)).follow === false, `${L}: a camera button should only move the replay camera`);
  const spy1 = await ev(p, () => window.__spy);
  ok(spy1.cancel >= 1, `${L}: TTS.cancel should be called`);
  ok(spy1.say.length === 0, `${L}: nothing may be said during a replay (${spy1.say.join(' | ')})`);
  await p.keyboard.press('Escape');
  await frames(p, 1);
  const after = { now: await ev(p, () => window.__sado.now()), cam: await camState(p), replay: await replayState(p) };
  ok(!after.replay, `${L}: Escape should end the replay`);
  for (const k of ['step', 't', 'lineIdx', 'caption', 'motion', 'masterView', 'paused', 'playing', 'finished'])
    ok(JSON.stringify(after.now[k]) === JSON.stringify(before.now[k]), `${L}: ${k} not restored (${JSON.stringify(before.now[k])} -> ${JSON.stringify(after.now[k])})`);
  const want = before.cam.goal || before.cam,
    got = after.cam.goal || after.cam;
  ok(after.cam.fov === before.cam.fov, `${L}: camera lens not restored`);
  ok(['theta', 'phi', 'r'].every((k) => Math.abs(got[k] - want[k]) < 1e-9) && got.target.every((v, k) => Math.abs(v - want.target[k]) < 1e-9), `${L}: camera goal not restored exactly (${JSON.stringify(want)} -> ${JSON.stringify(got)})`);
  ok(JSON.stringify(after.cam.pressed) === JSON.stringify(before.cam.pressed), `${L}: the camera buttons should show the lesson's view again (${after.cam.pressed})`);
  ok((await p.textContent('#closeupLive')) === 'Back to the lesson.', `${L}: the way back should be announced`);
  ok(!(await p.locator('#ask').isHidden()), `${L}: the questions should come back`);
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
  ok((await replayState(p)) && (await replayState(p)).saved.busy, `${L}: the replay should note the line in progress`);
  await p.keyboard.press('Escape');
  await ev(p, () => window.__sado.tick(0.5));
  const said = await ev(p, () => ({ say: window.__spy.say, line: window.__sado.now().line }));
  if (teacher === 'shizue') ok(said.say.length === 1 && said.say[0] === (said.line.en || said.line), `${L}: the cut-off line should be said again once (${JSON.stringify(said.say)})`);
  // the end of a replay: it rests on the key moment, then goes back by itself; with Loop it starts again.
  // (The replay also runs on in real time between two calls, so each step and its reading are made in one call.)
  const rp = (f, a) => ev(p, f, a);
  s = await rp(() => ({ ok: window.__sado.closeup.play('G2b'), ...window.__sado.closeup.state().replay }));
  ok(s.ok === true && s.id === 'G2b' && Math.abs(s.t - s.from) < 1e-6, `${L}: __sado.closeup.play('G2b') should start that replay at its beginning (${JSON.stringify(s)})`);
  await p.click('#rpLoop');
  const keyB = await ev(p, () => window.__sado.closeup.gestures(2).find((g) => g.id === 'G2b').key);
  s = await rp(() => {
    const r = window.__sado.closeup.state().replay;
    window.__sado.tick((r.to - r.t) / r.rate + 0.2);
    return window.__sado.closeup.state().replay;
  });
  ok(s && s.loop && s.hold > 0 && Math.abs(s.t - keyB) < 1e-6, `${L}: at its end a replay should rest on the key moment (${JSON.stringify(s)})`);
  s = await rp(() => {
    window.__sado.tick(1);
    return window.__sado.closeup.state().replay;
  });
  ok(s && s.hold === 0 && s.t - s.from < 0.4, `${L}: with Loop the replay should start again (${JSON.stringify(s)})`);
  await ev(p, () => window.__sado.tick(1));
  await p.click('#rpAgain');
  s = await replayState(p);
  ok(s && s.t - s.from < 0.3 && !s.paused, `${L}: Again should start from the beginning (${JSON.stringify(s)})`);
  await p.click('#rpLoop');
  const back = await rp(() => {
    const r = window.__sado.closeup.state().replay;
    window.__sado.tick((r.to - r.t) / r.rate + 1.2);
    return { replay: window.__sado.closeup.state().replay, t: window.__sado.now().t, bar: document.getElementById('replayBar').hidden };
  });
  ok(!back.replay && back.bar && back.t === before.now.t, `${L}: the replay should go back by itself at its end (${JSON.stringify(back)})`);
  ok((await ev(p, () => window.__sado.closeup.stop())) === false, `${L}: stop() with no replay should answer false`);
  // focus goes back to what started the replay: a card of the panel, the inset's picture
  await p.keyboard.press('g');
  await until(p, () => !document.getElementById('gesturesPanel').hidden);
  const card = p.locator('#gesturesList .gcard').nth(4);
  await card.click();
  ok((await replayState(p)) && (await replayState(p)).id === 'G2e', `${L}: a card should replay its own gesture`);
  ok(await p.locator('#gesturesPanel').isHidden(), `${L}: the panel steps aside during the replay`);
  await p.keyboard.press('Escape');
  ok(!(await p.locator('#gesturesPanel').isHidden()), `${L}: the panel should come back after the replay`);
  ok(await ev(p, () => document.activeElement === document.querySelectorAll('#gesturesList .gcard')[4]), `${L}: focus should go back to the card`);
  await p.keyboard.press('Escape');
  ok(await p.locator('#gesturesPanel').isHidden(), `${L}: Escape should close the panel`);
  ok(await ev(p, () => document.activeElement.id === 'gesturesToggle'), `${L}: focus should go back to the Gestures button`);
  if (ok(await until(p, () => window.__sado.closeup.state().mode === 'inset'), `${L}: the inset should come back after the panel closes`)) {
    await p.click('#closeupPic');
    ok(await replayState(p), `${L}: the inset's picture should start a replay`);
    await p.keyboard.press('Escape');
    ok(await ev(p, () => document.activeElement.id === 'closeupPic'), `${L}: focus should go back to the inset's picture (${await ev(p, () => document.activeElement.id)})`);
    ok((await ev(p, () => window.__sado.closeup.stop())) === false && (await ev(p, () => window.__sado.closeup.play())) === true, `${L}: play() with no id should replay the close-up on show`);
    ok((await ev(p, () => window.__sado.closeup.stop())) === true && !(await replayState(p)), `${L}: stop() should end the replay`);
  }
  // the second view (the bows): a wider lens from the side, and the lesson's lens again afterwards
  await ev(p, () => window.__sado.hold(0, 8.0));
  await frames(p, 2);
  const lens0 = (await camState(p)).fov;
  await p.locator('body').press('c');
  s = await replayState(p);
  if (ok(s && s.id === 'G0b', `${L}: key C at step 1, t 8 should replay the bow (${JSON.stringify(s)})`)) {
    ok((await p.textContent('#rpAlt')) === 'Posture' && !(await p.locator('#rpAlt').isHidden()), `${L}: the bow should offer its Posture view`);
    ok((await camState(p)).fov === 30, `${L}: the replay uses the close-up lens (30°)`);
    await p.click('#rpAlt');
    ok((await replayState(p)).alt && (await camState(p)).fov === 50, `${L}: the Posture view should use its own lens (${(await camState(p)).fov})`);
    await p.click('#rpAlt');
    ok(!(await replayState(p)).alt && (await camState(p)).fov === 30, `${L}: and back to the close-up`);
    // a drag on the canvas only turns the replay camera: the replay goes on, and the camera stops following the hands
    const th0 = (await camState(p)).theta;
    await p.mouse.move(200, 300);
    await p.mouse.down();
    await p.mouse.move(260, 300, { steps: 4 });
    await p.mouse.up();
    s = await replayState(p);
    ok(s && s.follow === false && Math.abs((await camState(p)).theta - th0) > 0.05, `${L}: a drag should turn the replay camera and leave the replay running (${JSON.stringify(s)})`);
    await p.keyboard.press('Escape');
    ok((await camState(p)).fov === lens0, `${L}: the lesson's lens should come back (${lens0} -> ${(await camState(p)).fov})`);
  }
  ok(await p.locator('#rpAlt').isHidden(), `${L}: the replay bar should be gone`);
  // Next, a step pill and a pose picture end a replay without going back, then do their own work
  await ev(p, () => window.__sado.hold(2, 15.0));
  await p.locator('body').press('c');
  await p.click('#next');
  let n = await ev(p, () => ({ step: window.__sado.now().step, replay: window.__sado.closeup.state().replay, bar: document.getElementById('replayBar').hidden, cls: document.documentElement.classList.contains('cu-replay') }));
  ok(n.step === 3 && !n.replay && n.bar && !n.cls, `${L}: Next should end the replay and go to step 4 (${JSON.stringify(n)})`);
  await ev(p, () => window.__sado.hold(3, 6.0));
  await p.locator('body').press('c');
  ok(await replayState(p), `${L}: key C at step 4`);
  await p.click('#settingsToggle'); // the step pills are in the settings
  await p.locator('#pills .pill').nth(2).click();
  if (await p.locator('#settingsPanel').isVisible()) await p.click('#settingsClose');
  n = await ev(p, () => ({ step: window.__sado.now().step, t: window.__sado.now().t, replay: window.__sado.closeup.state().replay }));
  ok(n.step === 2 && !n.replay && n.t < 1, `${L}: a step pill should end the replay and open its step (${JSON.stringify(n)})`);
  await ev(p, () => window.__sado.hold(2, 15.0));
  await p.locator('body').press('c');
  await p.click('#settingsToggle');
  ok(await replayState(p), `${L}: opening the settings should not end the replay`);
  const pose = p.locator('#poses .pose').first();
  if (ok(await pose.isVisible(), `${L}: no pose picture to press`)) {
    await pose.click();
    n = await ev(p, () => ({ t: window.__sado.now().t, replay: window.__sado.closeup.state().replay, caption: window.__sado.now().caption }));
    ok(!n.replay && n.t < 12 && !/^Slow replay/.test(n.caption), `${L}: a pose picture should end the replay and jump to its moment (${JSON.stringify(n)})`);
  }
  if (await p.locator('#settingsPanel').isVisible()) await p.click('#settingsClose');
  // not offered in the guest part
  await ev(p, () => window.__sado.go(8));
  ok((await ev(p, () => window.__sado.closeup.play('G2c'))) === false, `${L}: no replay in the guest part`);
  await p.locator('body').press('c');
  ok(!(await replayState(p)), `${L}: key C does nothing in the guest part`);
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
  ok(await ev(p, () => window.__sado.now().masterView), "master: still in Master's view");
  // a replay leaves Master's view and returns to it
  await ev(p, () => window.__sado.hold(2, 15.0));
  await ev(p, () => window.__sado.closeup.play('G2c'));
  ok(!(await ev(p, () => window.__sado.now().masterView)), "master: a replay is not seen through the host's eyes");
  await ev(p, () => window.__sado.closeup.stop());
  const m = await ev(p, () => ({ master: window.__sado.now().masterView, fov: window.__sado.cam.fov, pressed: document.getElementById('camMaster').getAttribute('aria-pressed') }));
  ok(m.master && m.fov === 60 && m.pressed === 'true', `master: a replay should return to Master's view (${JSON.stringify(m)})`);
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
  // the inset goes while it has the focus: the focus moves to the Gestures button, not to <body>
  await p.focus('#closeupPic');
  await ev(p, () => window.__sado.hold(2, 2.0));
  await until(p, () => !window.__sado.closeup.state().shown);
  ok(await ev(p, () => document.activeElement.id === 'gesturesToggle'), `a11y: when the inset goes, its focus should move to the Gestures button (${await ev(p, () => document.activeElement.id || document.activeElement.tagName)})`);
  await ev(p, () => window.__sado.hold(2, 23.0));
  await p.keyboard.press('g');
  const n = await ev(p, () => window.__sado.closeup.gestures(2).length);
  const cards = p.getByRole('button', { name: /Replay slowly$/ });
  ok((await cards.count()) >= n, `a11y: ${await cards.count()} named cards, expected ${n}`);
  ok((await p.getByRole('button', { name: /Fold in half 半分に畳む hanbun ni tatamu Bring the far corner/ }).count()) === 1, 'a11y: a card should be named by its number, title, term, how-to and "Replay slowly"');
  ok((await p.getAttribute('#gesturesToggle', 'aria-label')) === `Gestures: ${n} in this step`, `a11y: the Gestures button should carry the count ("${await p.getAttribute('#gesturesToggle', 'aria-label')}")`);
  ok((await p.getAttribute('#gesturesToggle', 'aria-expanded')) === 'true', 'a11y: the Gestures button should say the panel is open');
  ok((await p.locator('#gesturesList [lang="ja"]').count()) >= n, 'a11y: the terms should be marked lang="ja"');
  ok((await p.locator('#gesturesList[role="list"] [role="listitem"]').count()) === n, 'a11y: the cards should be a list');
  await p.keyboard.press('Escape');
  ok((await p.getAttribute('#gesturesToggle', 'aria-expanded')) === 'false' && (await ev(p, () => document.activeElement.id === 'gesturesToggle')), 'a11y: Escape should close the panel and give the focus back to its button');
}

// ---- the Key gestures panel ----
async function panel(p, teacher) {
  const L = `${teacher} panel`;
  const ps = async () => (await state(p)).panel;
  await ev(p, () => window.__sado.hold(2, 2.0));
  await frames(p, 2);
  const stills0 = (await ev(p, () => window.__sado.closeup.stats())).stills;
  ok(await p.locator('#gesturesPanel').isHidden(), `${L}: closed at first`);
  ok((await p.textContent('#gesturesCount')) === '12', `${L}: the button should count step 3's 12 gestures (${await p.textContent('#gesturesCount')})`);
  await p.keyboard.press('g');
  ok(!(await p.locator('#gesturesPanel').isHidden()), `${L}: key G should open the panel`);
  ok((await p.textContent('#gesturesH')) === 'Key gestures · Step 3', `${L}: heading "${await p.textContent('#gesturesH')}"`);
  ok((await p.textContent('#gesturesPanel .gp-honest')) === 'Animated illustration – ask your teacher to check your own hands.', `${L}: the honest line`);
  const first = await ps();
  ok(first.cards.length === 12 && first.cards.map((c) => c.id).join() === 'G2a,G2b,G2c,G2d,G2e,G2f,G2g,G2h,G2i,G2j,G2k,G2l', `${L}: the cards should be the step's gestures in order`);
  // the stills are made one per frame, and only now
  ok(await until(p, () => window.__sado.closeup.state().panel.cards.every((c) => c.ready), null, 60000), `${L}: every card should get its still (${(await ps()).cards.filter((c) => !c.ready).length} missing)`);
  const made = (await ev(p, () => window.__sado.closeup.stats())).stills - stills0;
  ok(made <= 12, `${L}: at most one still per card (${made} made)`);
  const blank = await ev(p, () =>
    [...document.querySelectorAll('#gesturesList .gcard canvas')].filter((c) => {
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let lo = 255,
        hi = 0;
      for (let k = 0; k < d.length; k += 4 * 97) {
        lo = Math.min(lo, d[k]);
        hi = Math.max(hi, d[k]);
      }
      return hi - lo < 30; // a picture has light and dark in it
    }).length,
  );
  ok(blank === 0, `${L}: ${blank} card pictures are blank`);
  // an extra gesture has a card too, with a lighter border (step 4: wiping the bowl)
  await ev(p, () => window.__sado.hold(3, 2.0));
  await until(p, () => window.__sado.closeup.state().panel.step === 3);
  const s4 = await ev(p, () => ({ head: document.getElementById('gesturesH').textContent, extra: [...document.querySelectorAll('#gesturesList .gcard.extra')].map((e) => e.querySelector('.gc-t b').textContent), count: document.getElementById('gesturesCount').textContent }));
  ok(s4.head === 'Key gestures · Step 4' && s4.count === '7' && s4.extra.join() === 'Wiping the bowl', `${L}: step 4's cards (${JSON.stringify(s4)})`);
  // the guest guide takes the same corner: one of the two at a time
  await setting(p, '#guestToggle');
  ok(!(await p.locator('#guest').isHidden()) && (await p.locator('#gesturesPanel').isHidden()), `${L}: opening the guest guide should close the panel`);
  await p.keyboard.press('g');
  ok((await p.locator('#guest').isHidden()) && !(await p.locator('#gesturesPanel').isHidden()), `${L}: opening the panel should close the guest guide`);
  await p.click('#gesturesClose');
  ok((await p.locator('#gesturesPanel').isHidden()) && (await ev(p, () => document.activeElement.id === 'gesturesToggle')), `${L}: Close should give the focus back to the Gestures button`);
  // a new teacher: new stills (the picture of the same gesture differs)
  if (teacher !== 'shizue') return;
  await ev(p, () => window.__sado.hold(0, 8.0));
  await p.keyboard.press('g');
  await until(p, () => window.__sado.closeup.state().panel.cards.every((c) => c.ready), null, 30000);
  const picOf = () => ev(p, () => document.querySelector('#gesturesList .gcard canvas').toDataURL().length + ':' + document.querySelector('#gesturesList .gcard canvas').toDataURL().slice(-64));
  const a = await picOf();
  await ev(p, () => {
    window.__sado.setTeacher('ifu');
    window.__sado.hold(0, 8.0);
  });
  ok(await until(p, () => window.__sado.closeup.state().panel.cards.length === 2 && window.__sado.closeup.state().panel.cards.every((c) => c.ready), null, 30000), `${L}: the cards should be made again for the new teacher`);
  const b = await picOf();
  ok(a !== b, `${L}: the new teacher's cards should show the new teacher`);
  await ev(p, () => {
    window.__sado.setTeacher('shizue');
    window.__sado.hold(0, 8.0);
  });
  await until(p, () => window.__sado.closeup.state().panel.cards.every((c) => c.ready), null, 30000);
  await p.keyboard.press('g');
  // on a phone the open panel fills the width: the inset and its chip stay away, and the panel ends above the caption
  await p.setViewportSize({ width: 390, height: 844 });
  await ev(p, () => window.__sado.hold(2, 15.0));
  await until(p, () => window.__sado.closeup.state().shown === 'G2c');
  await p.click('#gesturesToggle');
  await frames(p, 3);
  const ph = await ev(p, () => {
    const r = (id) => document.querySelector(id).getBoundingClientRect(),
      s = window.__sado.closeup.state();
    return { mode: s.mode, hiddenBy: s.hiddenBy, panelBottom: r('#gesturesPanel').bottom, subTop: r('.sub').top, cols: getComputedStyle(document.getElementById('gesturesList')).gridTemplateColumns.split(' ').length };
  });
  ok(ph.mode === 'hidden' && ph.hiddenBy === 'panel', `${L} (phone): the inset should give way to the open panel (${ph.mode}, ${ph.hiddenBy})`);
  ok(ph.panelBottom <= ph.subTop, `${L} (phone): the panel should end above the caption (${ph.panelBottom.toFixed(0)} > ${ph.subTop.toFixed(0)})`);
  ok(ph.cols === 1, `${L} (phone): one column of cards (${ph.cols})`);
  await p.keyboard.press('Escape');
  ok(await until(p, () => window.__sado.closeup.state().mode !== 'hidden'), `${L} (phone): the inset should come back when the panel closes`);
  await p.setViewportSize({ width: 1024, height: 768 });
  await frames(p, 2);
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
  ok(await p.locator('#fukusaChoices').isHidden(), `${teacher} guest: the fukusa buttons belong to step 3 only`);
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
let guestOff = null; // the guest part with close-ups off, run once: the bowl, tea and whisk do not depend on the teacher
async function guest(b, html, teacher) {
  const on = await guestRun(b, html, teacher, true),
    off = guestOff || (guestOff = await guestRun(b, html, teacher, false));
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
    'Wipe the rim': { view: 'diagram', diagram: true },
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
  // a motion trail is drawn complete from the start of its stroke (live tier; the こ wipe runs from 30.2 to 32.45)
  await ev(p, () => {
    window.__sado.closeup.setTier('live');
    window.__sado.hold(2, 30.3);
  });
  await until(p, () => (window.__sado.closeup.state().trail || {}).visible);
  const tr0 = (await state(p)).trail;
  await ev(p, () => window.__sado.hold(2, 32.6));
  await p.waitForTimeout(600);
  const tr1 = (await state(p)).trail;
  ok(tr0 && tr1 && tr0.drawn > 0 && tr0.drawn === tr1.drawn, `reduced: the trail should be drawn complete at once (${tr0 && tr0.drawn} then ${tr1 && tr1.drawn})`);
  await ev(p, () => window.__sado.closeup.setTier('still'));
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

// ---- the fukusa buttons of step 3: Watch avatar, Watch video ----
async function fukusaButtons(b, html, teacher) {
  const L = `${teacher} fukusa`;
  const script = JSON.parse(fs.readFileSync(path.join(__dirname, `../src/data/${teacher}-script.json`), 'utf8')).steps[2].lines;
  const { p, errs, close } = await openRoom(b, html, { teacher, viewport: { width: 1024, height: 768 }, voice: true });
  const now = () => ev(p, () => window.__sado.now());
  const tick = (sec) => ev(p, (sec) => window.__sado.tick(sec), sec);
  const voice = (await p.getAttribute('#voice', 'aria-pressed')) === 'true';
  // what would be said, without the audio: say() only notes the line, so no real speech holds the lesson's clock
  await ev(p, () => {
    const spy = (window.__spy = { say: [], cancel: 0 }),
      tts = window.__sado.tts,
      cancel = tts.cancel;
    tts.say = (u) => void spy.say.push(typeof u === 'string' ? u : u && u.en);
    tts.cancel = function () {
      spy.cancel++;
      return cancel.call(this);
    };
    window.__busy = (on) => {
      if (!window.__busyDesc) window.__busyDesc = Object.getOwnPropertyDescriptor(tts, 'busy');
      Object.defineProperty(tts, 'busy', on ? { get: () => true, configurable: true } : window.__busyDesc);
    };
    window.__said = () => spy.say.splice(0);
  });
  const said = () => ev(p, () => window.__said());

  // shown in step 3 only (the guest part is checked in the guest section)
  const shown = await ev(p, () => {
    const out = [];
    for (let i = 0; i < 8; i++) {
      window.__sado.go(i);
      out.push(!document.getElementById('fukusaChoices').hidden && document.getElementById('watchFukusaAvatar').getClientRects().length > 0 && document.getElementById('watchFukusaVideo').getClientRects().length > 0);
    }
    return out;
  });
  ok(shown.every((v, i) => v === (i === 2)), `${L}: the two buttons should show in step 3 only (${shown})`);
  ok(script[1][0] === 8.5 && /fukusa/.test(script[1][1].en) && /obi/.test(script[1][1].en), `${L}: the script's second line of step 3 should be the one about drawing the fukusa from the obi`);

  // ---- Watch avatar ----
  const start = await ev(p, () => window.__sado.STEPS[2].fukusaStart);
  ok(start === 8, `${L}: fukusaStart should be 8 on the rebuilt step (it is ${start})`);
  await ev(p, () => window.__sado.go(2, 30));
  await frames(p, 2);
  await said();
  let r = await ev(p, () => {
    const c0 = window.__spy.cancel;
    document.getElementById('watchFukusaAvatar').click();
    const c = window.__sado.cam;
    return { now: window.__sado.now(), cancelled: window.__spy.cancel - c0, goal: c.goal && { target: c.goal.target.toArray(), theta: c.goal.theta, phi: c.goal.phi, r: c.goal.r }, pressed: ['camGuest', 'camClose', 'camTop', 'camMaster'].map((id) => document.getElementById(id).getAttribute('aria-pressed')).join() };
  });
  ok(r.now.step === 2 && r.now.t === 8 && r.now.lineIdx === 1, `${L}: Watch avatar should jump to 8 s with the fukusa line next (${JSON.stringify([r.now.step, r.now.t, r.now.lineIdx])})`);
  ok(r.now.playing && !r.now.paused && !r.now.finished && !r.now.masterView, `${L}: Watch avatar should play, not paused and not in Master's view`);
  ok(r.now.caption === '', `${L}: the caption should be empty until the fukusa line (it reads "${r.now.caption}")`);
  ok(r.cancelled >= 1, `${L}: Watch avatar should cancel the line in progress through the engine (its fade)`);
  ok(r.pressed === 'false,true,false,false', `${L}: Watch avatar should switch to the Close-up camera (${r.pressed})`);
  // the measured face-on folding camera (PRESETS.folding; the stage is mirrored, so θ is −0.85), moved down its own
  // screen-up into the free band above the caption box, and no nearer than its 0.98 m
  const fold = (g) => {
    if (!g || Math.abs(g.theta + 0.85) > 1e-9 || Math.abs(g.phi - 1.2) > 1e-9 || g.r < 0.98 - 1e-9) return false;
    const v = g.target.map((x, k) => x - [-0.02, 0.47, 0.17][k]),
      d = -v[1] / Math.sin(1.2),
      c = Math.cos(1.2);
    return d >= -1e-9 && Math.abs(v[0] - d * c * Math.sin(-0.85)) < 1e-9 && Math.abs(v[2] - d * c * Math.cos(-0.85)) < 1e-9;
  };
  ok(fold(r.goal), `${L}: Watch avatar should open the folding camera (${JSON.stringify(r.goal)})`);
  await tick(0.7);
  let n = await now(),
    sy = await said();
  ok(n.lineIdx === 2 && n.line && n.line.en === script[1][1].en, `${L}: the first line after Watch avatar should be the fukusa line (caption "${n.caption}")`);
  if (voice) ok(sy.length === 1 && sy[0] === script[1][1].en, `${L}: the fukusa line should be said first, once (${JSON.stringify(sy)})`);
  await tick(8.5);
  n = await now();
  sy = await said();
  ok(n.lineIdx === 3 && n.line.en === script[2][1].en, `${L}: the lesson should go on to the next line (lineIdx ${n.lineIdx})`);
  if (voice) ok(sy.length === 1 && sy[0] === script[2][1].en, `${L}: only the next line should be said after it (${JSON.stringify(sy)})`);
  // a line it interrupts is said again, once, when the replay of the step reaches it
  if (voice) {
    await ev(p, () => {
      window.__sado.go(2, 12);
      window.__busy(true);
      document.getElementById('watchFukusaAvatar').click();
      window.__busy(false);
      window.__sado.tick(0.7);
    });
    sy = await said();
    ok(sy.length === 1 && sy[0] === script[1][1].en, `${L}: an interrupted fukusa line should be said again once (${JSON.stringify(sy)})`);
    await tick(1.5);
    ok((await said()).length === 0, `${L}: the fukusa line was said twice`);
  }
  // the inset follows the jump; so does the chip
  await ev(p, () => {
    window.__sado.go(2, 30.5);
    window.__sado.closeup.setOn(true);
  });
  await until(p, () => window.__sado.closeup.state().shown === 'G2j');
  await ev(p, () => {
    document.getElementById('watchFukusaAvatar').click();
    window.__sado.tick(2.2);
  });
  ok(await until(p, () => window.__sado.closeup.state().shown === 'G2a' && window.__sado.closeup.state().mode === 'inset'), `${L}: the inset should follow Watch avatar to the first gesture (${JSON.stringify(await ev(p, () => [window.__sado.closeup.state().shown, window.__sado.closeup.state().mode, window.__sado.now().t]))})`);
  await ev(p, () => {
    document.getElementById('closeupMin').click();
    window.__sado.go(2, 30.5);
  });
  await until(p, () => window.__sado.closeup.state().shown === 'G2j');
  await ev(p, () => {
    document.getElementById('watchFukusaAvatar').click();
    window.__sado.tick(2.2);
  });
  ok(await until(p, () => window.__sado.closeup.state().shown === 'G2a' && window.__sado.closeup.state().mode === 'chip'), `${L}: the chip should follow Watch avatar and stay a chip`);
  await ev(p, () => document.getElementById('closeupChipExpand').click());
  // the Key gestures list stays open with the step's cards
  await p.locator('body').press('g');
  await ev(p, () => document.getElementById('watchFukusaAvatar').click());
  let st = await state(p);
  ok(st.panel.open && st.panel.step === 2 && st.panel.cards.length === 12, `${L}: the Key gestures list should stay open on step 3 after Watch avatar (${JSON.stringify([st.panel.open, st.panel.step, st.panel.cards.length])})`);
  await p.locator('body').press('g');
  // from Master's view and from a slow replay: the replay ends cleanly, the lesson's settings come back
  await setting(p, '#camMaster');
  await ev(p, () => window.__sado.go(2, 15));
  ok((await now()).masterView, `${L}: Master's view should be on for this check`);
  await p.locator('body').press('c');
  await frames(p, 1);
  ok(!!(await state(p)).replay, `${L}: key C should start a replay for this check`);
  r = await ev(p, () => {
    document.getElementById('watchFukusaAvatar').click();
    return { now: window.__sado.now(), replay: window.__sado.closeup.state().replay, bar: document.getElementById('replayBar').hidden, cls: document.documentElement.classList.contains('cu-replay'), pressed: ['camGuest', 'camClose', 'camTop', 'camMaster'].map((id) => document.getElementById(id).getAttribute('aria-pressed')).join(), fov: window.__sado.cam.fov };
  });
  ok(!r.replay && r.bar && !r.cls, `${L}: Watch avatar should end a running slow replay`);
  ok(r.now.t === 8 && r.now.lineIdx === 1 && r.now.playing && !r.now.paused, `${L}: Watch avatar from a replay should start the fold (${JSON.stringify([r.now.t, r.now.lineIdx, r.now.playing, r.now.paused])})`);
  ok(r.now.motion === 'pictures', `${L}: the Motion setting should be the lesson's again after the replay (${r.now.motion})`);
  ok(!r.now.masterView && r.pressed === 'false,true,false,false' && r.fov == null, `${L}: Watch avatar should leave Master's view for the Close-up camera (${r.pressed}, lens ${r.fov})`);
  ok((await p.textContent('#line')) === '', `${L}: the replay's caption should be gone after Watch avatar`);

  // ---- Watch video ----
  const clip = fs.existsSync(path.join(path.dirname(path.resolve(html)), 'fukusa', 'video-3.mp4'));
  await ev(p, () => {
    window.__sado.go(2, 8);
    window.__sado.tick(0.7); // the fukusa line is shown and said
    window.__busy(true); // and is still being said
  });
  await said();
  const before = await now(),
    c0 = await ev(p, () => window.__spy.cancel);
  await p.click('#watchFukusaVideo'); // a real click: the button is in reach at this size
  await ev(p, () => window.__busy(false));
  r = await ev(p, () => ({ open: document.getElementById('fukusaReference').open, now: window.__sado.now(), cancel: window.__spy.cancel, focus: document.activeElement && document.activeElement.id, clips: !document.getElementById('fukusaLocalClips').hidden, link: !!document.querySelector('#fukusaReference a[href*="youtube.com/watch"]') && document.querySelector('#fukusaReference a[href*="youtube.com/watch"]').getClientRects().length > 0, busy: window.__sado.tts.busy }));
  ok(r.open, `${L}: Watch video should open the dialog`);
  ok(r.now.paused && r.now.playing === before.playing, `${L}: the lesson should wait while the video dialog is open`);
  ok(r.cancel > c0 && !r.busy, `${L}: Watch video should stop the narration through the engine (its fade)`);
  ok(r.focus === 'returnToAvatar', `${L}: focus should go to "Back to avatar" (${r.focus})`);
  ok(r.link, `${L}: the dialog should offer the YouTube link`);
  ok(r.clips, `${L}: opened from a file, the dialog should offer the local clips`);
  if (!clip) ok(await until(p, () => !document.getElementById('fukusaVideoError').hidden, null, 6000), `${L}: a missing clip should show "This clip is unavailable"`);
  const t0 = r.now.t;
  await tick(1);
  // neither the lesson's keys nor the close-ups' keys act behind the dialog
  await ev(p, () => document.activeElement && document.activeElement.blur());
  for (const k of ['ArrowRight', ' ', 'r', 'ArrowLeft', 'c', 'g', 'k', '1', '2']) await p.keyboard.press(k);
  await frames(p, 1);
  r = await ev(p, () => ({ open: document.getElementById('fukusaReference').open, now: window.__sado.now(), replay: window.__sado.closeup.state().replay, panel: window.__sado.closeup.state().panel.open }));
  ok(r.open && r.now.step === 2 && r.now.t === t0 && r.now.lineIdx === before.lineIdx && r.now.paused, `${L}: keys behind the video dialog moved the lesson (${JSON.stringify([r.open, r.now.step, r.now.t, r.now.lineIdx, r.now.paused])})`);
  ok(!r.replay && !r.panel, `${L}: close-up keys acted behind the video dialog (replay ${!!r.replay}, list ${r.panel})`);
  ok((await said()).length === 0, `${L}: something was said while the video dialog was open`);
  await p.keyboard.press('Escape');
  await frames(p, 1);
  r = await ev(p, () => ({ open: document.getElementById('fukusaReference').open, now: window.__sado.now(), focus: document.activeElement && document.activeElement.id }));
  ok(!r.open, `${L}: Escape should close the video dialog`);
  ok(r.now.paused === before.paused && r.now.playing === before.playing && r.now.step === 2 && r.now.lineIdx === before.lineIdx, `${L}: closing the dialog should restore the lesson (${JSON.stringify([r.now.paused, r.now.playing, r.now.lineIdx])})`);
  ok(r.focus === 'watchFukusaVideo', `${L}: focus should return to Watch video (${r.focus})`);
  await tick(0.5);
  sy = await said();
  if (voice) ok(sy.length === 1 && sy[0] === script[1][1].en, `${L}: the line the video cut off should be said again once (${JSON.stringify(sy)})`);
  // a lesson that was paused stays paused, and says nothing
  await ev(p, () => {
    window.__sado.hold(2, 12);
    document.getElementById('watchFukusaVideo').click();
  });
  ok(await ev(p, () => document.getElementById('fukusaReference').open && window.__sado.now().paused), `${L}: the dialog should open over a paused lesson`);
  await ev(p, () => document.getElementById('returnToAvatar').click());
  await frames(p, 1);
  r = await ev(p, () => ({ open: document.getElementById('fukusaReference').open, now: window.__sado.now() }));
  ok(!r.open && r.now.paused && r.now.t === 12, `${L}: "Back to avatar" should close the dialog and leave a paused lesson paused (${JSON.stringify([r.open, r.now.paused, r.now.t])})`);
  ok((await said()).length === 0, `${L}: a paused lesson said something when the dialog closed`);
  // from a slow replay: the replay ends first and its cut-off line waits for the dialog to close
  await ev(p, () => {
    window.__sado.go(2, 15);
    window.__busy(true);
  });
  await p.locator('body').press('c');
  await frames(p, 1);
  await ev(p, () => window.__busy(false));
  const saved = (await state(p)).replay;
  ok(saved && saved.saved.busy, `${L}: the replay should note the line in progress for this check`);
  await said();
  r = await ev(p, () => {
    document.getElementById('watchFukusaVideo').click();
    return { open: document.getElementById('fukusaReference').open, now: window.__sado.now(), replay: window.__sado.closeup.state().replay, bar: document.getElementById('replayBar').hidden, cls: document.documentElement.classList.contains('cu-replay') };
  });
  ok(r.open && !r.replay && r.bar && !r.cls, `${L}: Watch video should end a slow replay before it opens`);
  ok(r.now.paused && saved && Math.abs(r.now.t - saved.saved.t) < 1e-9 && r.now.lineIdx === saved.saved.lineIdx, `${L}: the lesson should wait where it was before the replay (${JSON.stringify([r.now.paused, r.now.t, r.now.lineIdx])})`);
  ok((await said()).length === 0, `${L}: the replay's cut-off line was said under the video dialog`);
  await p.keyboard.press('Escape');
  await frames(p, 1);
  await tick(0.3);
  r = await ev(p, () => ({ open: document.getElementById('fukusaReference').open, now: window.__sado.now() }));
  sy = await said();
  ok(!r.open && !r.now.paused && r.now.playing, `${L}: after the dialog the lesson should play on`);
  if (voice) ok(sy.length === 1 && sy[0] === script[1][1].en, `${L}: the line the replay cut off should be said once when the dialog closes (${JSON.stringify(sy)})`);

  // ---- layout: the buttons, the caption, the inset or chip, the list and the step controls ----
  const settle = async () => {
    let prev = '';
    for (let k = 0; k < 12; k++) {
      await p.waitForTimeout(350);
      const x = JSON.stringify((await state(p)).rect);
      if (x === prev) break;
      prev = x;
    }
  };
  const measure = () =>
    ev(p, () => {
      const st = window.__sado.closeup.state(),
        rect = (sel) => {
          const el = document.querySelector(sel);
          if (!el || el.closest('[hidden]')) return null;
          const q = el.getBoundingClientRect();
          return q.width > 0 && q.height > 0 ? { sel, x: q.left, y: q.top, w: q.width, h: q.height } : null;
        },
        // the caption's words, not the whole row they stand in
        text = (sel) => {
          const el = document.querySelector(sel);
          if (!el || el.closest('[hidden]') || !el.textContent) return null;
          const g = document.createRange();
          g.selectNodeContents(el);
          const q = g.getBoundingClientRect();
          return q.width > 0 ? { sel, x: q.left, y: q.top, w: q.width, h: q.height } : null;
        },
        // how high the area is that a tap on the button's middle column reaches
        tap = (sel) => {
          const el = document.querySelector(sel),
            q = el.getBoundingClientRect(),
            cx = q.left + q.width / 2,
            cy = q.top + q.height / 2,
            on = (y) => el.contains(document.elementFromPoint(cx, y));
          if (!on(cy)) return 0;
          let a = cy,
            z = cy;
          while (a > 0 && on(a - 1)) a--;
          while (z < innerHeight && on(z + 1)) z++;
          return z - a + 1;
        };
      return {
        mode: st.mode,
        inset: st.rect && { sel: 'the ' + st.mode, ...st.rect },
        sub: rect('.sub'),
        parts: ['#watchFukusaAvatar', '#watchFukusaVideo', '#back', '#repeat', '#next', '#gesturesPanel'].map(rect).filter(Boolean).concat(['#line', '#lineEn', '#stepTitle'].map(text).filter(Boolean)),
        taps: [tap('#watchFukusaAvatar'), tap('#watchFukusaVideo')],
      };
    });
  for (const [w, h] of [[1280, 800], [390, 844], [844, 390], [360, 640]]) {
    const S = `${L} ${w}×${h}`;
    await p.setViewportSize({ width: w, height: h });
    await frames(p, 2);
    await ev(p, () => {
      document.getElementById('watchFukusaAvatar').click();
      window.__sado.tick(7);
      window.__sado.hold(2, 15.0);
    });
    await until(p, () => window.__sado.closeup.state().shown === 'G2c' && window.__sado.closeup.state().rect, null, 10000);
    await settle();
    await p.waitForTimeout(900); // the folding camera has reached its place above the caption box
    // the fold is seen in the main view: the two hands stand between the header and the caption box (on a low screen the
    // band is too low for both, so there only their middle)
    const hands = await ev(p, () => {
      const f = window.__sado.closeup.focusBox('G2c'),
        q = (sel) => document.querySelector(sel).getBoundingClientRect();
      return { y0: f.y + 28, y1: f.y + f.h - 28, top: Math.max(q('.brand').bottom, q('#settingsToggle').bottom), sub: q('.sub').top, fold: window.__sado.closeup.state().mainFold };
    });
    if (h > 480) ok(hands.y0 >= hands.top && hands.y1 <= hands.sub, `${S}: after Watch avatar the hands should stand above the caption box (hands y ${Math.round(hands.y0)}–${Math.round(hands.y1)}, free ${Math.round(hands.top)}–${Math.round(hands.sub)})`);
    else ok((hands.y0 + hands.y1) / 2 >= hands.top && (hands.y0 + hands.y1) / 2 <= hands.sub, `${S}: after Watch avatar the hands' middle should stand above the caption box (hands y ${Math.round(hands.y0)}–${Math.round(hands.y1)}, free ${Math.round(hands.top)}–${Math.round(hands.sub)})`);
    const check = (m, what) => {
      const all = m.inset ? [...m.parts, m.inset] : m.parts;
      for (const a of m.parts.filter((x) => x.sel.startsWith('#watchFukusa')))
        ok(a.x >= 0 && a.y >= 0 && a.x + a.w <= w + 0.5 && a.y + a.h <= h + 0.5 && m.sub && a.x >= m.sub.x && a.x + a.w <= m.sub.x + m.sub.w + 0.5, `${S}${what}: ${a.sel} is off screen or outside the caption box ${JSON.stringify(a)}`);
      for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) ok(!hit(all[i], all[j]), `${S}${what}: ${all[i].sel} and ${all[j].sel} cover each other`);
      if (m.inset && m.sub) ok(!hit(m.inset, m.sub), `${S}${what}: ${m.inset.sel} covers the caption box`);
      ok(m.parts.filter((x) => x.sel.startsWith('#watchFukusa')).length === 2, `${S}${what}: both fukusa buttons should show`);
    };
    let m = await measure();
    check(m, '');
    ok(m.taps.every((x) => x >= (w < 900 || h < 620 ? 44 : 24)), `${S}: the fukusa buttons' tap areas are ${m.taps.join(' and ')} px high`);
    log(`  ${S}: ${m.mode}${m.inset ? ` ${Math.round(m.inset.w)}×${Math.round(m.inset.h)} at ${Math.round(m.inset.x)},${Math.round(m.inset.y)}` : ''}; hands y ${Math.round(hands.y0)}–${Math.round(hands.y1)}, caption box from y ${m.sub && Math.round(m.sub.y)}; tap ${m.taps.join('/')} px`);
    // the caption box without the buttons (another step) and with them again: the inset is placed anew each time
    await ev(p, () => (document.getElementById('fukusaChoices').hidden = true));
    await p.waitForTimeout(450);
    await settle();
    const m0 = await measure();
    if (m0.inset && m0.sub) ok(!hit(m0.inset, m0.sub), `${S}: without the buttons ${m0.inset.sel} covers the caption box`);
    await ev(p, () => (document.getElementById('fukusaChoices').hidden = false));
    await p.waitForTimeout(450);
    await settle();
    check(await measure(), ' (buttons back)');
    // with the Key gestures list open. On a low screen the list lies over the caption box by design.
    await p.locator('body').press('g');
    await p.waitForTimeout(450);
    await settle();
    m = await measure();
    ok(m.parts.some((x) => x.sel === '#gesturesPanel'), `${S}: key G should open the list`);
    if (h > 480) check(m, ' (list open)');
    await p.locator('body').press('g');
    // every control in reach has its own name (the list open, then the settings open)
    if (w === 1280) {
      const names = async () =>
        ev(p, () =>
          [...document.querySelectorAll('button, a[href], select, input')]
            .filter((el) => el.getClientRects().length && !el.closest('[hidden]') && !el.closest('[inert]') && !el.closest('dialog:not([open])'))
            .map((el) => (el.getAttribute('aria-label') || (el.labels && el.labels[0] && el.labels[0].textContent) || el.textContent || '').replace(/\s+/g, ' ').trim()),
        );
      await p.locator('body').press('g');
      await p.waitForTimeout(300);
      let nm = await names();
      await p.locator('body').press('g');
      await p.click('#settingsToggle');
      nm = nm.concat((await names()).filter((x) => !nm.includes(x)));
      await p.click('#settingsClose');
      const dup = nm.filter((x, i) => nm.indexOf(x) !== i);
      ok(!dup.length, `${L}: two controls share a name: ${JSON.stringify(dup)}`);
      for (const want of ['Watch avatar', 'Watch video', 'Close-up', 'Repeat', 'Back', 'Next']) ok(nm.includes(want), `${L}: the control "${want}" should be there`);
    }
  }
  ok(!errs.length, `${L}: page errors ${JSON.stringify(errs)}`);
  await close();
}

module.exports = browserChecks;
module.exports.openRoom = openRoom; // tools/closeup-sheet.js opens the page the same way
module.exports.launchArgs = LAUNCH_ARGS;
async function browserChecks(argv) {
  const html = argv.find((a) => a.endsWith('.html')) || 'dist/sado-tea-room.html';
  const opt = (n) => {
    const i = argv.indexOf('--' + n);
    return i < 0 ? null : argv[i + 1];
  };
  const teachers = (opt('teacher') || 'shizue,ifu').split(','),
    only = opt('only') ? new Set(opt('only').split(',')) : null,
    want = (x) => !only || only.has(x);
  const b = await chromium.launch({ args: LAUNCH_ARGS });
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
      if (want('panel')) await panel(p, teacher);
      ok(!errs.length, `${teacher}: page errors ${JSON.stringify(errs)}`);
      await close();
      if (want('guest')) await guest(b, html, teacher);
      if (want('fukusa')) await fukusaButtons(b, html, teacher);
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
}
