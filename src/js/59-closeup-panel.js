// ---------- the Key gestures panel ----------
// The header's Gestures button (key G) lists the step's gestures as cards: a still of the gesture's key moment, its number,
// title, Japanese term, rōmaji and how-to. A card replays its gesture slowly (57-closeup-replay). The stills are made with
// the inset's still function (56-closeups), one per frame, only once the panel has been opened in a step, and kept per
// teacher. In the guest part the cards are the guest stages (58-closeup-guest); they have no replay.
// The panel shares the top left corner with the guest guide, so only one of the two is open at a time.
const GP = {
  el: document.getElementById('gesturesPanel'),
  list: document.getElementById('gesturesList'),
  head: document.getElementById('gesturesH'),
  toggle: document.getElementById('gesturesToggle'),
  count: document.getElementById('gesturesCount'),
  close: document.getElementById('gesturesClose'),
  step: -1, // the step and teacher the cards were made for
  teacher: null,
  cards: [],
  queue: [], // cards whose still is still to be made, core gestures first
};
// the cards of a step: its gestures; in the guest part the guest stages that have something to show
function gpItems(i, pictures) {
  const s = STEPS[i];
  if (s.interactive) return closeupGuest ? closeupGuest.cards(pictures) : [];
  return (s.gestures || []).map((g) => ({ g, picture: null }));
}
function gpCount() {
  const n = gpItems(step, false).length;
  GP.count.textContent = String(n);
  GP.toggle.setAttribute('aria-label', `Gestures: ${n} in this step`);
}
function gpEl(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function gpBuild() {
  const guest = !!STEPS[step].interactive;
  GP.step = step;
  GP.teacher = TEACHER.id;
  GP.cards = [];
  GP.queue.length = 0;
  GP.head.textContent = `Key gestures · Step ${step + 1}`;
  GP.list.textContent = '';
  gpItems(step, true).forEach(({ g, picture }, n) => {
    const item = gpEl('div', 'gp-item'),
      b = gpEl(guest ? 'div' : 'button', 'gcard' + (g.core === false ? ' extra' : '') + (guest ? ' guest' : '')),
      pic = gpEl('span', 'gc-pic'),
      c = document.createElement('canvas'),
      tt = gpEl('span', 'gc-t'),
      jp = gpEl('span', null, g.jp);
    item.setAttribute('role', 'listitem');
    c.width = 240;
    c.height = 180;
    c.setAttribute('aria-hidden', 'true');
    const ph = gpEl('span', 'gc-ph', g.title);
    ph.setAttribute('aria-hidden', 'true');
    pic.append(c, ph);
    jp.lang = 'ja';
    tt.append(gpEl('i', null, String(n + 1)), gpEl('b', null, g.title), jp);
    b.append(pic, tt, gpEl('span', 'gc-ro', g.ro), gpEl('span', 'gc-how', g.how));
    if (!guest) {
      b.type = 'button';
      const go = gpEl('span', 'gc-go');
      go.innerHTML = '<span class="cu-tri" aria-hidden="true"></span>Replay slowly';
      b.append(go);
      b.addEventListener('click', () => closeupReplay && closeupReplay.play(g, b));
    }
    item.append(b);
    GP.list.append(item);
    const card = { g, el: b, pic, canvas: c };
    GP.cards.push(card);
    if (!gpDraw(card, guest ? picture : CU.stills.get(TEACHER.id + '|' + step + '|' + g.id)) && !guest) GP.queue.push(card);
  });
  GP.queue.sort((a, b) => (b.g.core ? 1 : 0) - (a.g.core ? 1 : 0)); // core first (a stable sort keeps the time order)
}
// put a card's picture in: a canvas (a still, a flipbook's key frame) or a drawing {svg}; nothing yet -> false
function gpDraw(card, picture) {
  if (!picture) return false;
  if (picture.svg) {
    card.canvas.remove();
    card.pic.insertAdjacentHTML('afterbegin', picture.svg);
  } else card.canvas.getContext('2d').drawImage(picture, 0, 0, card.canvas.width, card.canvas.height);
  card.pic.classList.add('ready');
  return true;
}
// the panel ends above the caption and the buttons (their height changes with the text); on a low screen there is no room
// for that, and it lies over them instead (the style sheet)
function gpFit() {
  const b = document.getElementById('bottom').getBoundingClientRect(),
    top = GP.el.getBoundingClientRect().top;
  GP.el.style.maxHeight = innerHeight > 480 ? Math.max(160, Math.round(b.top - top - 8)) + 'px' : '';
}
function gpOpen(on, moveFocus = true) {
  if (on) {
    if (!guestPanel.hidden) guestPanel.hidden = true; // the two panels share the top left corner
    if (GP.step !== step || GP.teacher !== TEACHER.id) gpBuild();
    GP.el.hidden = false;
    gpFit();
    GP.toggle.setAttribute('aria-expanded', 'true');
    if (moveFocus) (GP.cards.length && GP.cards[0].el.tagName === 'BUTTON' ? GP.cards[0].el : GP.head).focus({ preventScroll: true });
  } else {
    const inside = GP.el.contains(document.activeElement);
    GP.el.hidden = true;
    GP.toggle.setAttribute('aria-expanded', 'false');
    if (moveFocus || inside) GP.toggle.focus({ preventScroll: true });
  }
  CU.needPlace = true; // the inset may use the top left corner only while no panel is there
}
GP.toggle.addEventListener('click', () => gpOpen(GP.el.hidden));
GP.close.addEventListener('click', () => gpOpen(false));
document.getElementById('guestToggle').addEventListener('click', () => {
  if (!guestPanel.hidden && !GP.el.hidden) gpOpen(false, false); // 50-player has just opened the guest guide
});
addEventListener('resize', () => {
  if (!GP.el.hidden) gpFit();
});
gpCount();
// G opens and closes the panel; Escape closes it and gives focus back to its button
addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || !intro.el.hidden || fukusaReference.open || e.repeat) return; // not behind the fukusa video
  if (e.target.closest && e.target.closest('input,select,textarea')) return;
  const k = e.key.toLowerCase();
  if (k === 'g') {
    e.preventDefault();
    gpOpen(GP.el.hidden);
  } else if (k === 'escape' && !GP.el.hidden && settingsPanel.hidden && !closeupReplayActive()) {
    e.preventDefault();
    gpOpen(false, true);
  }
});
closeupPanel = {
  open: gpOpen,
  isOpen: () => !GP.el.hidden,
  // a new step: the count on the button, and new cards if the panel is open
  stepChanged() {
    gpCount();
    if (!GP.el.hidden) {
      gpBuild();
      gpFit();
    }
  },
  // a new teacher: the stills show the old one
  invalidate() {
    GP.teacher = null;
    if (!GP.el.hidden) gpBuild();
  },
  // one card's still per frame while the panel is open (56-closeups runs it after the frame's pictures); not in the guest
  // part, during a replay or in the bowl view
  nextJob() {
    if (GP.el.hidden || !GP.queue.length || STEPS[step].interactive || closeupReplayActive() || drinkView || GP.step !== step) return null;
    const card = GP.queue.shift();
    return () => gpDraw(card, closeupStill(step, card.g));
  },
  state: () => ({ open: !GP.el.hidden, step: GP.step, cards: GP.cards.map((c) => ({ id: c.g.id, ready: c.pic.classList.contains('ready'), name: c.el.tagName === 'BUTTON' ? c.el.textContent.replace(/\s+/g, ' ').trim() : null })), queued: GP.queue.length, count: GP.count.textContent }),
};
