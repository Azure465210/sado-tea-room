// Checks of the gesture close-ups' data, without a browser:   node tools/closeup-test.js
// In the page (framing, layout, replay, guest part …, see tools/closeup-browser.js):
//   node tools/closeup-test.js --browser dist/sado-tea-room.html
// It loads the real choreography (only the renderer and texture painting are stubbed, as in tools/collision-audit.js) and
// checks every host gesture (STEPS[i].gestures, 40-choreography.js) and every guest stage (GUEST_CLOSEUPS) against the
// close-up rules and against the reference list tools/closeup-gestures.json (the design's measured table).
if (process.argv.includes('--browser')) {
  require('./closeup-browser.js')(process.argv.slice(2)).catch((e) => {
    console.error(e);
    process.exit(1);
  });
  return;
}
const assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const REF = JSON.parse(read('tools/closeup-gestures.json'));

// load src/js/00…41 in a fresh context; `patch` may change the concatenated source first (the T-shift check)
function load(patch = (code) => code) {
  const THREE = { ...require('../vendor/three.min.js') };
  THREE.WebGLRenderer = class {
    shadowMap = {};
    setPixelRatio() {}
  };
  const noop = () => {};
  const paint = new Proxy({}, { get: (target, key) => target[key] || noop });
  const ctx = vm.createContext({
    THREE, performance, console, devicePixelRatio: 1, addEventListener: noop, window: {}, location: { hash: '' },
    document: { createElement: () => ({ getContext: () => paint }), getElementById: () => ({ addEventListener: noop }) },
    DOMParser: class { parseFromString() { return { querySelector: () => true }; } },
  });
  const modules = fs.readdirSync(path.join(root, 'src/js')).filter((file) => /^(00|05|10|2[013]|30|4[01])-/.test(file));
  const code = modules.sort().map((file) => read(`src/js/${file}`).replace(/\/\*@TEXT:([^@]+)@\*\//g, (_, name) => JSON.stringify(read(name)))).join('\n');
  vm.runInContext(patch(code) + '\nglobalThis.cu = { STEPS, objs, GUEST_CLOSEUPS, MX };', ctx);
  return ctx.cu;
}

const { STEPS, objs, GUEST_CLOSEUPS, MX } = load();
const fails = [];
const ok = (cond, msg) => {
  if (!cond) fails.push(msg);
};
const near = (a, b, eps = 1e-9) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= eps;
const LOOK = new Set([...Object.keys(objs).filter((k) => k !== 'torso' && k !== 'legs'), 'handL', 'handR']);
const sentences = (s) => (s.match(/[.!?](?=\s|$)/g) || []).length;
// a short list of American spellings that the lesson writes the British way
const AMERICAN = /\b(colors?|colored|center(s|ed)?|centimeters?|millimeters?|favorites?|favor|honor|gray|behaviors?|neighbors?|theaters?|fibers?|realiz\w*|recogniz\w*|organiz\w*|minimiz\w*|emphasiz\w*|practicing|traveled|canceled)\b/i;
const text = (label, g, keys = ['title', 'jp', 'ro', 'how']) => {
  for (const k of keys) ok(typeof g[k] === 'string' && g[k].trim().length > 0, `${label}: ${k} is empty`);
  if (typeof g.how === 'string' && g.how) {
    ok(sentences(g.how) === 1 && /[.!?]$/.test(g.how), `${label}: the how-to should be one sentence: "${g.how}"`);
    for (const k of ['title', 'how']) {
      const m = String(g[k] || '').match(AMERICAN);
      ok(!m, `${label}: American spelling "${m && m[0]}" in ${k}`);
    }
  }
};
const camOk = (label, c, alt) => {
  ok(Array.isArray(c) && c.length === (alt ? 4 : 3) && c.slice(0, 3).every(Number.isFinite), `${label}: camera should be [θ, φ, r${alt ? ', {dy, fov}' : ''}]`);
  if (!Array.isArray(c)) return;
  const [th, ph, r] = c;
  ok(th >= -Math.PI && th <= Math.PI, `${label}: θ ${th} outside [−π, π]`);
  ok(ph >= 0.3 && ph <= (alt ? 1.5 : 1.4), `${label}: φ ${ph} outside [0.3, ${alt ? 1.5 : 1.4}]`);
  ok(r >= 0.3 && r <= (alt ? 1.25 : 1.2), `${label}: r ${r} outside [0.3, ${alt ? 1.25 : 1.2}]`);
  if (alt) {
    const o = c[3] || {};
    ok(o.fov == null || (o.fov >= 20 && o.fov <= 55), `${label}: alt fov ${o.fov} outside 20–55`);
    ok(o.dy == null || Number.isFinite(o.dy), `${label}: alt dy should be a number`);
  }
};

// 1. every host gesture on its own
const byId = new Map();
let total = 0;
STEPS.forEach((s, i) => {
  const d = Object.getOwnPropertyDescriptor(s, 'gestures');
  ok(d && !d.get && Array.isArray(d.value), `step ${i}: gestures should be materialised once (the loop after STEPS)`);
  const gs = s.gestures || [];
  if (s.interactive) ok(gs.length === 0, `step ${i}: the guest part keys its close-ups by stage (GUEST_CLOSEUPS), not by time`);
  let prev = -Infinity;
  for (const g of gs) {
    const L = `${g.id} (step ${i})`;
    total++;
    ok(new RegExp(`^G${i}[a-z]$`).test(g.id), `${L}: the id should be G${i} and a letter`);
    ok(!byId.has(g.id), `${L}: duplicate id`);
    byId.set(g.id, { g, i });
    ok([g.t0, g.key, g.t1].every(Number.isFinite), `${L}: t0, key and t1 should be numbers`);
    ok(g.t0 >= 0 && g.t0 < g.key && g.key < g.t1 && g.t1 <= s.dur, `${L}: needs 0 ≤ t0 < key < t1 ≤ dur (${g.t0}, ${g.key}, ${g.t1}, dur ${s.dur})`);
    ok(g.t0 >= prev, `${L}: gestures should be listed in time order`);
    prev = g.t0;
    ok(typeof g.core === 'boolean', `${L}: core should be true or false`);
    ok(Array.isArray(g.look) && g.look.length > 0, `${L}: look should list at least one point`);
    for (const n of g.look || []) ok(LOOK.has(n), `${L}: look point "${n}" is not handL/handR or a key of objs${n === 'chasenTips' ? ' (chasenTips is for trails only)' : ''}`);
    ok(g.track == null || g.track === 'follow' || g.track === 'fixed', `${L}: track should be follow or fixed`);
    ok(g.rate == null || (g.rate > 0 && g.rate <= 1), `${L}: replay rate should be in (0, 1]`);
    camOk(L, g.cam, false);
    if (g.alt) {
      camOk(L + ' alt', g.alt, true);
      ok(typeof g.altName === 'string' && g.altName.length > 0, `${L}: an alt view needs an altName`);
    }
    if (g.trail) {
      const tr = g.trail;
      ok(LOOK.has(tr.o) || tr.o === 'chasenTips', `${L}: trail of unknown point "${tr.o}"`);
      if (tr.t0 != null) ok(tr.t0 >= g.t0 && tr.t0 < tr.t1 && tr.t1 <= g.t1, `${L}: the trail's t0..t1 should lie inside the window`);
      if (tr.span != null) ok(tr.span > 0 && tr.span <= g.t1 - g.t0, `${L}: trail span should be positive and fit the window`);
    }
    text(L, g);
  }
  // 2. core windows in a step do not overlap (touching is fine), and each step has 2–6 of them (the fukusa step has more)
  const core = gs.filter((g) => g.core).sort((a, b) => a.t0 - b.t0);
  for (let k = 1; k < core.length; k++) ok(core[k].t0 >= core[k - 1].t1 - 1e-9, `step ${i}: core windows ${core[k - 1].id} and ${core[k].id} overlap`);
  if (!s.interactive && i !== 2) ok(core.length >= 2 && core.length <= 6, `step ${i}: ${core.length} core gestures, expected 2–6`);
});
ok(total > 0, 'no gestures found');

// 3. step index 2 (the fukusa): every gesture's key is within 1 s of a pose picture (the cards and the close-ups tell one story)
{
  const s = STEPS[2],
    times = (s.poses || []).map((p) => p[0]);
  for (const g of s.gestures)
    ok(times.some((p) => Math.abs(p - g.key) <= 1 + 1e-9), `${g.id}: key ${g.key} is not within 1 s of a pose picture (${times.join(', ')})`);
}

// 4. the step 4 and step 6 gestures written with T / L move with T
{
  const count = (code, re) => (code.match(re) || []).length;
  const src = read('src/js/40-choreography.js');
  ok(count(src, /const T=13\.5;/g) >= 3, 'step 4 should define const T=13.5 in its tracks, holds and gestures getters');
  ok(count(src, /const T=0\.5;/g) >= 3, 'step 6 should define const T=0.5 in its tracks, holds and gestures getters');
  const shifted = load((code) => code.replace(/const T=13\.5;/g, 'const T=14.5;').replace(/const T=0\.5;/g, 'const T=1.5;')).STEPS;
  const moves = { 3: ['G3c', 'G3d', 'G3e', 'G3f', 'G3g'], 5: ['G5a', 'G5b', 'G5c', 'G5d'] };
  for (const [i, ids] of Object.entries(moves)) {
    for (const g of STEPS[i].gestures) {
      const h = shifted[i].gestures.find((x) => x.id === g.id),
        dt = ids.includes(g.id) ? 1 : 0;
      ok(h && ['t0', 't1', 'key'].every((k) => near(h[k] - g[k], dt, 1e-6)), `${g.id}: should ${dt ? 'move with T' : 'stay put when T moves'} (t0 ${g.t0} → ${h && h.t0})`);
    }
    for (const id of ids) ok(STEPS[i].gestures.some((g) => g.id === id), `${id} is missing from step ${i}`);
  }
}

// 5. the list matches the reference table
const HELD_BACK = { G6b: 'trail' }; // G6b ships without its trail until the whisk path is an ellipse (design: Changes 13)
{
  const want = new Set(REF.host.map((r) => r.id));
  for (const id of byId.keys()) ok(want.has(id), `${id}: not in tools/closeup-gestures.json`);
  for (const r of REF.host) {
    const e = byId.get(r.id);
    if (!e) {
      fails.push(`${r.id}: in the reference but not in STEPS[${r.step}].gestures`);
      continue;
    }
    const { g, i } = e,
      L = r.id;
    ok(i === r.step, `${L}: in step ${i}, the reference says ${r.step}`);
    for (const k of ['t0', 't1', 'key']) ok(near(g[k], r[k], 1e-6), `${L}: ${k} ${g[k]}, the reference says ${r[k]}`);
    // the reference writes world θ; the code writes θ as k * MX with k = −θ
    const cam = (c) => c && [-c[0] * MX, c[1], c[2]];
    ok(g.cam.every((v, k) => near(v, cam(r.cam)[k], 1e-9)), `${L}: cam [${g.cam}], the reference says [${cam(r.cam)}]`);
    if (r.alt || g.alt) {
      const a = r.alt && cam(r.alt);
      ok(a && g.alt && g.alt.slice(0, 3).every((v, k) => near(v, a[k])) && JSON.stringify(g.alt[3] || {}) === JSON.stringify(r.alt[3] || {}), `${L}: alt view differs from the reference`);
      ok(g.altName === r.altName, `${L}: altName "${g.altName}", the reference says "${r.altName}"`);
    }
    ok(JSON.stringify(g.look) === JSON.stringify(r.look), `${L}: look ${JSON.stringify(g.look)}, the reference says ${JSON.stringify(r.look)}`);
    ok(g.core === r.core, `${L}: core ${g.core}, the reference says ${r.core}`);
    ok((g.track || 'follow') === (r.track || 'follow'), `${L}: track ${g.track || 'follow'}, the reference says ${r.track}`);
    ok((g.rate || 0.5) === (r.rate || 0.5), `${L}: rate ${g.rate || 0.5}, the reference says ${r.rate}`);
    ok(g.faceOn === r.faceOn, `${L}: faceOn ${g.faceOn}, the reference says ${r.faceOn}`);
    if (HELD_BACK[L] === 'trail') ok(g.trail == null, `${L}: the trail is held back for now (see HELD_BACK)`);
    else ok(JSON.stringify(g.trail || null) === JSON.stringify(r.trail || null), `${L}: trail ${JSON.stringify(g.trail)}, the reference says ${JSON.stringify(r.trail)}`);
    for (const k of ['title', 'jp', 'ro', 'how']) ok(g[k] === r[k], `${L}: ${k} "${g[k]}", the reference says "${r[k]}"`);
  }
}

// 6. the guest stages: one entry per PHASES / DRINK index of 70-guest.js, labels as there, content that can be shown
{
  const guest = read('src/js/70-guest.js');
  const list = (name) => {
    const a = guest.indexOf(`const ${name} = [`),
      b = guest.indexOf('\n];', a);
    assert.ok(a >= 0 && b > a, `${name} not found in 70-guest.js`);
    const body = guest.slice(a, b);
    // each stage object has a `text:`; its button label, if any, follows before the next stage
    return body.split(/(?=\btext:)/).slice(1).map((part) => (part.match(/\bbtn:\s*'([^']*)'/) || [])[1] || null);
  };
  const PHASES = list('PHASES'),
    DRINK = list('DRINK');
  const seen = { phase: new Set(), drink: new Set() };
  // the kinds of picture a stage may name: the entries of CUG_KINDS in 58-closeup-guest.js, each with its four functions
  const KINDS = (() => {
    const src = read('src/js/58-closeup-guest.js'),
      a = src.indexOf('const CUG_KINDS = {'),
      b = src.indexOf('\n};', a);
    assert.ok(a >= 0 && b > a, 'CUG_KINDS not found in 58-closeup-guest.js');
    const body = src.slice(a, b),
      names = [...body.matchAll(/^  (\w+): \{/gm)].map((m) => m[1]);
    names.forEach((k, n) => {
      const part = body.slice(body.indexOf(`\n  ${k}: {`), n + 1 < names.length ? body.indexOf(`\n  ${names[n + 1]}: {`) : body.length);
      for (const f of ['view', 'open', 'frame', 'picture']) ok(new RegExp(`\\b${f}\\s*[:(]`).test(part), `CUG_KINDS.${k}: no ${f}`);
    });
    return names;
  })();
  ok(GUEST_CLOSEUPS.length === REF.guest.length, `GUEST_CLOSEUPS has ${GUEST_CLOSEUPS.length} stages, the reference ${REF.guest.length}`);
  GUEST_CLOSEUPS.forEach((c, n) => {
    const kind = c.phase != null ? 'phase' : c.drink != null ? 'drink' : null,
      idx = c[kind],
      L = `guest ${kind} ${idx}`;
    ok(kind && Number.isInteger(idx), `guest stage ${n}: needs phase or drink`);
    if (!kind) return;
    ok(!seen[kind].has(idx), `${L}: listed twice`);
    seen[kind].add(idx);
    const labels = kind === 'phase' ? PHASES : DRINK;
    ok(idx < labels.length, `${L}: no such stage in 70-guest.js`);
    const r = REF.guest[n] || {};
    ok(r.stage && r.stage[kind] === idx, `${L}: the reference has ${JSON.stringify(r.stage)} in this place`);
    // phase 2 (the whisk game) and drink 8 (the end card) have no button: the reference names them in brackets
    if (r.label && !/^\(/.test(r.label)) ok(labels[idx] === r.label, `${L}: the button says "${labels[idx]}", the reference "${r.label}"`);
    const { why, ...want } = r.content || {}; // the reference's reasons are comments in the code
    ok(JSON.stringify(c.content) === JSON.stringify(want), `${L}: content ${JSON.stringify(c.content)}, the reference ${JSON.stringify(want)}`);
    ok((c.caption || null) === (r.caption || null), `${L}: caption "${c.caption}", the reference "${r.caption}"`);
    for (const k of ['title', 'jp', 'ro', 'how']) ok((c[k] || '') === (r[k] || ''), `${L}: ${k} "${c[k]}", the reference "${r[k]}"`);
    const ct = c.content || {};
    ok(KINDS.includes(ct.type), `${L}: content type "${ct.type}" is not a kind in CUG_KINDS (${KINDS.join(', ')})`);
    if (ct.type !== 'none' || c.title) text(L, c);
    for (const id of [ct.type === 'flipbook' && ct.of, ct.flipbook].filter(Boolean)) {
      const e = byId.get(id);
      ok(e, `${L}: flipbook of unknown gesture ${id}`);
      if (e && ct.view === 'alt' && ct.of === id) ok(e.g.alt, `${L}: ${id} has no alt view`);
    }
    if (ct.type === 'live') {
      for (const nm of ct.look || []) ok(LOOK.has(nm), `${L}: look point "${nm}" unknown`);
      camOk(L, ct.cam, false);
    }
  });
  for (let k = 0; k < PHASES.length; k++) ok(seen.phase.has(k), `guest phase ${k}: no close-up entry`);
  for (let k = 0; k < DRINK.length; k++) ok(seen.drink.has(k), `guest drink ${k}: no close-up entry`);
}

// 7. the hooks between the close-up modules (56 inset, 57 replay, 58 guest part, 59 panel): whatever another module calls
// on a hook is defined by the module that owns it, so a module can be rewritten behind its hook
for (const [hook, file] of [['closeupReplay', '57-closeup-replay.js'], ['closeupGuest', '58-closeup-guest.js'], ['closeupPanel', '59-closeup-panel.js']]) {
  const src = read('src/js/' + file),
    a = src.indexOf(`\n${hook} = {`),
    b = src.indexOf('\n};', a);
  ok(a >= 0 && b > a, `${file} does not set ${hook}`);
  if (a < 0 || b < a) continue;
  const defined = new Set([...src.slice(a, b).matchAll(/^  (\w+)\s*[:(]/gm)].map((m) => m[1]));
  for (const f of fs.readdirSync(path.join(root, 'src/js'))) {
    if (f === file || !f.endsWith('.js')) continue;
    for (const m of read('src/js/' + f).matchAll(new RegExp(`\\b${hook}\\.(\\w+)`, 'g'))) ok(defined.has(m[1]), `${f} uses ${hook}.${m[1]}, which ${file} does not define`);
  }
}

if (fails.length) {
  for (const f of fails) console.log('FAIL ' + f);
  process.exit(1);
}
const cores = STEPS.reduce((n, s) => n + (s.gestures || []).filter((g) => g.core).length, 0);
console.log(`closeup-test: ${total} gestures (${cores} core) in ${STEPS.filter((s) => (s.gestures || []).length).length} steps, ${GUEST_CLOSEUPS.length} guest stages: all checks passed`);
