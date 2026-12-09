// ---------- voice: text to speech for the teachers and navigators ----------
// Shizue's scripted dialogue has English and Japanese recordings. If no recording or explicit browser
// override applies, use the character's local engine when enabled, then the browser's Web Speech voices.
// Long text is split into sentences and queued: a short pause between sentences sounds more natural, Chrome cuts off a
// single utterance longer than about 15 seconds, and an engine starts playing the first sentence sooner. A new line
// cancels the old one (browser voice and audio alike). While a sentence is really being heard, the host's mouth keeps
// moving (hostState.talkUntil, 21-host) – unless the speaker is a navigator (the host is silent then); listeners added
// with TTS.onTalk(fn(on, id)) hear about every start and end (the navigator window's mouth).
// Recordings and engine audio play through one Web Audio graph for the whole visit (see "narration output" below), so the
// speakers stay awake between lines and every clip starts clean, at the same loudness.
const TTS = (function () {
  const webOk = 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
  const LANGUAGE_KEY = 'sado.narrationLanguage';
  let language = 'original';
  try {
    const saved = localStorage.getItem(LANGUAGE_KEY);
    if (saved === 'en' || saved === 'ja') language = saved;
  } catch (e) {}
  let voices = [];
  const listeners = [],
    talkListeners = [],
    statusListeners = [];
  function load() {
    try {
      voices = speechSynthesis.getVoices() || [];
    } catch (e) {
      voices = [];
    }
  }
  if (webOk) {
    load();
    try {
      speechSynthesis.addEventListener('voiceschanged', () => {
        load();
        listeners.forEach((f) => f());
        renderPanel();
      });
    } catch (e) {}
  }

  // ---- per-character voice profiles ----
  // engine: 'voicevox' | 'coeiroink' | 'browser'; engineSpeakerName/styleName: matched against the engine's speaker list;
  // web*: the browser voice (language, pitch 0..2, rate, name hints ranked first); gender: 'female' | 'male' | 'unknown'.
  // webPitch is meant for a voice that fits the character; see pitchFor() for the adjustment when it does not.
  // (the standalone selector demo keeps a copy of webRate / webPitch in selector/src/data/characters.ts: change both together)
  const PROFILES = {
    shizue: {
      engine: 'browser', webLang: 'en', webTag: 'en-GB', webPitch: 0.96, webRate: 0.9, gender: 'female',
      naturalPreferences: ['Sonia', 'Libby', 'Emma', 'Aria', 'Jenny'],
      webVoiceHints: ['Sonia', 'Libby', 'Hazel', 'Serena', 'Kate', 'Moira', 'Tessa', 'Karen', 'Samantha', 'Martha', 'Fiona', 'Susan', 'Zira', 'Aria', 'Jenny', 'female'],
    },
    ifu: { engine: 'coeiroink', engineSpeakerName: '虚音イフ', engineMatch: 'イフ', styleName: null, webLang: 'ja', webTag: 'ja-JP', webPitch: 0.85, webPitchMatched: 1, webRate: 0.95, webVoiceHints: ['Keita', 'Ichiro', 'Daichi', 'Naoki', 'Otoya', 'Hattori', '男性', 'male'], gender: 'male' },

  };
  const SHIZUE_JA = {
    engine: 'voicevox', engineSpeakerName: '冥鳴ひまり', styleName: 'ノーマル',
    webLang: 'ja', webTag: 'ja-JP', webPitch: 0.96, webRate: 0.92, gender: 'female',
    naturalPreferences: ['Nanami', 'Aoi'],
    webVoiceHints: ['Nanami', 'Aoi', 'Kyoko', 'Haruka', 'Sayaka', 'Ayumi', 'Mizuki', '女性'],
  };
  const shizueAudio = {
    en: {
      label: 'Kokoro',
      speaker: { name: 'Emma', style: 'English' },
      clips: JSON.parse(/*@TEXT:src/data/shizue-en-audio.json@*/ || '{}'),
    },
    ja: {
      label: 'VOICEVOX',
      speaker: { name: '冥鳴ひまり', style: 'ノーマル' },
      clips: JSON.parse(/*@TEXT:src/data/shizue-ja-audio.json@*/ || '{}'),
    },
  };
  const canPlayAudio = typeof Audio === 'function';
  const AC = (typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext)) || null;
  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const hintRe = (list) => (list && list.length ? new RegExp(list.map(escRe).join('|'), 'i') : null);
  // a teacher object (05-teachers) or an id → its profile; an unknown id gets one built from teacher.voice
  function profileOf(t) {
    const id = typeof t === 'string' ? t : t && t.id;
    if (PROFILES[id]) return PROFILES[id];
    const T = typeof t === 'object' && t ? t : (typeof TEACHERS !== 'undefined' && TEACHERS[id]) || {},
      V = T.voice || {};
    return { engine: 'browser', webLang: V.lang || 'en', webTag: V.tag || 'en-GB', webPitch: V.pitch || 1, webRate: V.rate || 1, webHintRe: V.hint || null, webVoiceHints: [], gender: T.gender || (T.pronoun === 'she' ? 'female' : T.pronoun === 'he' ? 'male' : 'unknown') };
  }
  function languageFor(teacher) {
    return language === 'original' ? profileOf(teacher).webLang : language;
  }
  function narrationProfile(teacher) {
    const id = typeof teacher === 'string' ? teacher : teacher?.id;
    return id === 'shizue' && languageFor(teacher) === 'ja' ? SHIZUE_JA : profileOf(teacher);
  }
  // the old-style voice object {lang, tag, rate, pitch, hint} (50-player's Voice selector reads teacher.voice)
  function voiceOf(t) {
    const P = profileOf(t);
    return { lang: P.webLang, tag: P.webTag, rate: P.webRate, pitch: P.webPitch, hint: P.webHintRe || hintRe(P.webVoiceHints) || genderRe(P.gender) || /natural/i };
  }
  // a navigator speaks while the performer (the host) stays silent: then the host's mouth must not move
  const isNavigator = (T) => !!T && (T.teaRole === 'navigator' || T.role === 'navigator' || (T.performer && T.performer !== T.id));
  // who speaks for a teacher object: the narrator if it names one, else the teacher itself
  function speakerOf(T) {
    if (T && T.narrator && T.narrator !== T.id && typeof TEACHERS !== 'undefined' && TEACHERS[T.narrator]) return TEACHERS[T.narrator];
    return T;
  }

  // ---- browser voices: ranking ----
  const NICE = /natural|neural|online|premium|enhanced|google/i,
    EN_MALE = /ryan|guy|daniel|george|thomas|oliver|arthur|(^|[^e])male/i,
    MALE = /(^|[^e])male|男性|keita|ichiro|daichi|naoki|otoya|hattori|ryan|guy|daniel|george|thomas|oliver|arthur|david|mark|james|fred|alex\b/i,
    FEMALE = /female|女性|kyoko|nanami|haruka|ayumi|mizuki|sayaka|o-ren|shiori|mayu|nanako|google 日本語|aria|jenny|sonia|libby|zira|samantha|karen|moira|tessa|serena|kate|susan|hazel|martha|fiona/i;
  const genderRe = (g) => (g === 'female' ? FEMALE : g === 'male' ? MALE : null);
  const ofLang = (lang) => voices.filter((v) => (lang === 'ja' ? /^ja/i.test(v.lang) : /^en/i.test(v.lang)));
  function ranked(lang, hint, tag, gender, naturalPreferences = []) {
    // natural-sounding first (4), the name hint (2), the character's gender (1; unknown: any voice not known as a man's),
    // the exact regional tag (1); a voice of the other gender loses 1. Stable otherwise.
    const score = (v) => {
      const natural = NICE.test(v.name);
      let s = (natural ? 4 : 0) + (hint && hint.test(v.name) ? 2 : 0) + (tag && v.lang.replace('_', '-').toLowerCase() === tag.toLowerCase() ? 1 : 0);
      if (natural) {
        const preferred = naturalPreferences.findIndex((name) => new RegExp('\\b' + escRe(name) + '\\b', 'i').test(v.name));
        if (preferred >= 0) s += naturalPreferences.length - preferred;
      }
      if (gender === 'female') s += FEMALE.test(v.name) ? 1 : MALE.test(v.name) ? -1 : 0;
      else if (gender === 'male') s += MALE.test(v.name) && !FEMALE.test(v.name) ? 1 : FEMALE.test(v.name) ? -1 : 0;
      else if (gender === 'unknown') s += MALE.test(v.name) && !FEMALE.test(v.name) ? -1 : 0;
      return s;
    };
    return ofLang(lang)
      .map((v, i) => [v, score(v), i])
      .sort((a, b) => b[1] - a[1] || a[2] - b[2])
      .map((x) => x[0]);
  }
  // the user's own pick, per teacher (the Voice selector on the intro page)
  const key = (id, lang = languageFor(id)) => 'sado.voice.' + id + (lang !== profileOf(id).webLang ? '.' + lang : '');
  function chosenName(id, lang) {
    try {
      return localStorage.getItem(key(id, lang)) || '';
    } catch (e) {
      return '';
    }
  }
  function setChosen(id, name) {
    try {
      if (name) localStorage.setItem(key(id), name);
      else localStorage.removeItem(key(id));
    } catch (e) {}
    emit();
  }
  // the pitch for a chosen browser voice: the profile's own, raised for a man's voice speaking a woman's or an unknown
  // character's part, and natural (webPitchMatched) for a man's voice speaking a man's part
  function pitchFor(P, v) {
    const male = v && MALE.test(v.name) && !FEMALE.test(v.name);
    if (P.gender === 'male') return male && P.webPitchMatched ? P.webPitchMatched : P.webPitch;
    return male ? Math.min(2, P.webPitch + 0.25) : P.webPitch;
  }
  function profileVoices(P, lang) {
    const original = lang === P.webLang;
    const hint = original ? P.webHintRe || hintRe(P.webVoiceHints) : P.gender === 'male' ? EN_MALE : genderRe(P.gender);
    return ranked(lang, hint, original ? P.webTag : 'en-GB', P.gender, original ? P.naturalPreferences : undefined);
  }
  function preferredVoice(list, id, lang) {
    const own = id && chosenName(id, lang);
    return list.find((v) => own && v.name === own) || list[0] || null;
  }
  function englishFor(P, choiceLanguage = 'en') {
    const voice = preferredVoice(profileVoices(P, 'en'), P.id, choiceLanguage);
    return { voice, tag: voice?.lang || 'en-GB', rate: P.webRate, pitch: pitchFor(P, voice), lang: 'en' };
  }
  function voicesFor(teacher) {
    const T = speakerOf(teacher) || teacher;
    const requested = languageFor(T);
    const list = profileVoices(narrationProfile(T), requested);
    return requested === 'ja' && !list.length ? profileVoices(profileOf(T), 'en') : list;
  }
  // how a teacher speaks with the browser right now: voice, language tag, rate and pitch; and whether the English
  // translation is used instead
  function plan(teacher) {
    const T = speakerOf(teacher) || teacher,
      id = typeof T === 'string' ? T : T.id;
    const original = { id, ...profileOf(T) };
    if (languageFor(T) === 'en') return englishFor(original);
    const P = narrationProfile(T);
    const list = profileVoices(P, 'ja');
    if (list.length) {
      const voice = preferredVoice(list, id, 'ja');
      return { voice, tag: voice.lang, rate: P.webRate, pitch: pitchFor(P, voice), lang: 'ja' };
    }
    // no Japanese voice in this browser: the English translation, with an English voice that suits the character
    return { ...englishFor(original, 'ja'), fallback: true };
  }
  function sentences(text) {
    // split after 。！？!? (and . followed by a space), keep the punctuation, glue short pieces to the next one.
    // (no lookbehind in the regex: older Safari cannot parse it, and one parse error would stop the whole page)
    const parts = String(text)
      .replace(/\s+/g, ' ')
      .replace(/([。！？!?])/g, '$1\u0000')
      .replace(/\.\s+(?=[A-Z“"‘'(])/g, '.\u0000')
      .split('\u0000')
      .map((s) => s.trim())
      .filter(Boolean);
    const out = [];
    for (const p of parts) {
      const last = out[out.length - 1];
      // Japanese: keep sentences together up to ~40 characters, so the gap between queued utterances does not push a
      // timed line past the next one (the engine still pauses at 。 inside one utterance); English: only tiny pieces
      const glue = last && (/[。！？]$/.test(last) ? last.length + p.length <= 40 : last.length < 8);
      if (glue) out[out.length - 1] += (/[。！？、]$/.test(last) ? '' : ' ') + p; // no space inside Japanese
      else out.push(p);
    }
    return out;
  }

  // ---- local engines: settings, probing, speaker lookup ----
  const ENGINES = {
    voicevox: { label: 'VOICEVOX', base: 'http://127.0.0.1:50021', list: '/speakers' },
    coeiroink: { label: 'COEIROINK', base: 'http://127.0.0.1:50032', list: '/v1/speakers' },
  };
  const ENGINE_KEY = 'sado.engines';
  // The static upload never probes a visitor's PC.
  const publicBuild = document.documentElement?.dataset?.publicBuild === 'true';
  function storedEnabled() {
    if (publicBuild) return false;
    try {
      return localStorage.getItem(ENGINE_KEY) === '1';
    } catch (e) {
      return false;
    }
  }
  const status = {
    enabled: storedEnabled(),
    voicevox: { state: 'off', detail: '', version: '', speakers: [] },
    coeiroink: { state: 'off', detail: '', version: '', speakers: [] },
    current: null, // the character the panel describes
    last: null, // the last line: { id, engine, speaker, ok, error }
    talking: false,
    talkingId: null,
    hostMouth: false, // true while the voice moves the host's mouth (hostState.talkUntil)
    credit: '',
  };
  const raw = { voicevox: null, coeiroink: null }; // the engines' speaker lists
  function fetchT(url, init, ms) {
    // fetch with a timeout (AbortController); rejects on timeout like on a network error
    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ac ? setTimeout(() => ac.abort(), ms) : 0;
    return fetch(url, Object.assign({}, init || {}, ac ? { signal: ac.signal } : {})).finally(() => clearTimeout(timer));
  }
  const sandboxed = () => /^https:$/.test(location.protocol) && !/^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  let probing = null;
  function probe(name) {
    const E = ENGINES[name],
      S = status[name];
    S.state = 'checking';
    S.detail = '';
    emit();
    return fetchT(E.base + E.list, { cache: 'no-store' }, 800)
      .then((r) => {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then((list) => {
        raw[name] = Array.isArray(list) ? list : [];
        S.speakers = raw[name].map((s) => s.name || s.speakerName).filter(Boolean);
        S.version = (raw[name][0] && raw[name][0].version) || '';
        S.state = 'connected';
        S.detail = '';
      })
      .catch((e) => {
        raw[name] = null;
        S.speakers = [];
        if (sandboxed()) {
          S.state = 'blocked';
          S.detail = 'sandbox';
          return;
        }
        // a cross-origin fetch fails the same way for "nothing listening" and "no CORS permission"; an opaque
        // (no-cors) request tells them apart: it succeeds when something answers on that port
        return fetchT(E.base + E.list, { mode: 'no-cors', cache: 'no-store' }, 800).then(
          () => {
            S.state = 'blocked';
            S.detail = 'cors';
          },
          () => {
            S.state = 'not-found';
            S.detail = e && e.name === 'AbortError' ? 'timeout' : '';
          }
        );
      })
      .then(emit);
  }
  function probeAll() {
    if (!status.enabled) return Promise.resolve(status);
    if (!probing) probing = Promise.all([probe('voicevox'), probe('coeiroink')]).then(() => ((probing = null), status));
    return probing;
  }
  function setEnabled(on) {
    if (publicBuild) return;
    status.enabled = !!on;
    try {
      localStorage.setItem(ENGINE_KEY, on ? '1' : '0');
    } catch (e) {}
    if (on) probeAll();
    else {
      status.voicevox.state = status.coeiroink.state = 'off';
      emit();
    }
  }
  // the engine speaker (and style) for a profile, or null
  function engineSpeaker(P) {
    const list = raw[P.engine];
    if (!list || !P.engineSpeakerName) return null;
    const nm = (s) => s.name || s.speakerName || '';
    const sp = list.find((s) => nm(s) === P.engineSpeakerName) || list.find((s) => nm(s).indexOf(P.engineMatch || P.engineSpeakerName) >= 0);
    if (!sp || !sp.styles || !sp.styles.length) return null;
    const sn = (st) => st.name || st.styleName || '';
    const st = (P.styleName && sp.styles.find((x) => sn(x) === P.styleName)) || sp.styles[0];
    return { name: nm(sp), uuid: sp.speaker_uuid || sp.speakerUuid, style: sn(st), id: st.id != null ? st.id : st.styleId };
  }
  function liveRoute(T) {
    if (languageFor(T) === 'en') return { engine: 'browser', label: 'English browser voice', reason: '' };
    const P = narrationProfile(T);
    if (P.engine === 'voicevox' || P.engine === 'coeiroink') {
      const S = status[P.engine],
        label = ENGINES[P.engine].label;
      if (!status.enabled) return { engine: 'browser', label: 'browser voice', reason: label + ' is not switched on' };
      if (S.state !== 'connected') return { engine: 'browser', label: 'browser voice', reason: label + ' ' + stateText(S) };
      const sp = engineSpeaker(P);
      if (!sp) return { engine: 'browser', label: 'browser voice', reason: label + ' has no ' + P.engineSpeakerName + ' voice installed' };
      return { engine: P.engine, label, speaker: sp, reason: '' };
    }
    return { engine: 'browser', label: 'browser voice', reason: P.engineName ? P.engineName + ' cannot be reached from a web page' : '' };
  }
  // A manually selected browser voice takes precedence over Automatic.
  function route(t) {
    const T = speakerOf(typeof t === 'string' ? (typeof TEACHERS !== 'undefined' && TEACHERS[t]) || { id: t } : t) || {};
    const chosen = chosenName(T.id);
    if (chosen && plan(T).voice?.name === chosen) return { engine: 'browser', label: 'browser voice', reason: '' };
    if ((canPlayAudio || AC) && T.id === 'shizue') {
      const { label, speaker, clips } = shizueAudio[languageFor(T)];
      if (Object.keys(clips).length) return { engine: 'recorded', label, speaker, clips };
    }
    return liveRoute(T);
  }
  const creditFor = (t) => {
    const r = route(t);
    return r.speaker ? r.label + ':' + r.speaker.name : '';
  };

  // ---- synthesis (with a small cache: the same line in the same voice is made only once) ----
  const cache = new Map(),
    CACHE_MAX = 80;
  const synthKey = (r, text) => r.engine + '|' + r.speaker.id + '|' + (r.speaker.uuid || '') + '|' + text;
  function synth(r, text) {
    const k = synthKey(r, text);
    if (cache.has(k)) {
      const v = cache.get(k);
      cache.delete(k);
      cache.set(k, v); // most recently used last
      return v;
    }
    const E = ENGINES[r.engine],
      J = { 'Content-Type': 'application/json' };
    const asWav = (res) => {
      if (!res.ok) throw new Error(E.label + ' HTTP ' + res.status);
      return res.blob();
    };
    const json = (res) => {
      if (!res.ok) throw new Error(E.label + ' HTTP ' + res.status);
      return res.json();
    };
    let p;
    if (r.engine === 'voicevox') {
      const sp = encodeURIComponent(r.speaker.id);
      p = fetchT(E.base + '/audio_query?text=' + encodeURIComponent(text) + '&speaker=' + sp, { method: 'POST' }, 15000)
        .then(json)
        .then((q) => fetchT(E.base + '/synthesis?speaker=' + sp, { method: 'POST', headers: J, body: JSON.stringify(q) }, 30000))
        .then(asWav);
    } else {
      p = fetchT(E.base + '/v1/estimate_prosody', { method: 'POST', headers: J, body: JSON.stringify({ text }) }, 15000)
        .then(json)
        .then((pr) =>
          fetchT(
            E.base + '/v1/synthesis',
            {
              method: 'POST',
              headers: J,
              body: JSON.stringify({ speakerUuid: r.speaker.uuid, styleId: r.speaker.id, text, prosodyDetail: (pr && pr.detail) || [], speedScale: 1, volumeScale: 1, pitchScale: 0, intonationScale: 1, prePhonemeLength: 0.1, postPhonemeLength: 0.1, outputSamplingRate: 24000 }),
            },
            30000
          )
        )
        .then(asWav);
    }
    p = p.catch((e) => {
      cache.delete(k); // a failure is not remembered
      throw e;
    });
    cache.set(k, p);
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
    return p;
  }

  // ---- narration output: one Web Audio graph for the whole visit ----
  // Each clip used to be a new HTMLAudioElement, so the browser opened its audio output again for every line after
  // seconds of silence. Bluetooth speakers and headsets, HDMI and projector audio take up to a second to wake up, so the
  // start of every line was rough or lost. Now:
  // - one AudioContext is made, and resumed, inside the user's clicks (TTS.wake; any later tap or key press resumes it too);
  // - while the voice is on and the page is visible, a keep-alive signal one 16-bit step above silence (inaudible) keeps
  //   the output open, so neither the browser nor the OS sees silence and puts the device to sleep between lines;
  // - recordings and engine audio are decoded ahead into AudioBuffers (an LRU of DECODED_MAX entries), and each clip is
  //   levelled from its own samples to the same speech loudness (TARGET_DB), with its peak kept below PEAK_MAX:
  //     clip source → clip gain (level, 15 ms fade-in, 30 ms fade-out on cancel) → master gain (Voice volume) → limiter → output
  // Without Web Audio, or when a clip cannot be decoded or the output will not start, the old HTMLAudio path plays it,
  // and the browser voice is the last resort. Once the output has failed to start, later lines go straight to that path
  // (no 1.5 s wait each time) until the output is running again.
  const VOLUME_KEY = 'sado.voiceVolume',
    TARGET_DB = -18, // speech-active RMS of every clip, dBFS
    PEAK_MAX = Math.pow(10, -1 / 20), // −1 dBFS: the highest peak a levelled clip may reach at 100 %
    GAIN_MIN = 0.25, // −12 dB
    GAIN_MAX = 8, // +18 dB
    KEEP_LEVEL = 5e-5, // just above one 16-bit step (1/32768 ≈ 3.05e-5), −86 dBFS: not silence to the OS, far below hearing
    FADE_IN = 0.015,
    FADE_OUT = 0.03,
    START_LEAD = 0.02, // seconds between scheduling a clip and its first sample (room for the fade-in)
    START_WAIT = 1500, // ms to wait for a sleeping output before trying the HTMLAudio path
    DECODED_MAX = 24;
  let volume = 1,
    narrationOn = false;
  try {
    const v = parseFloat(localStorage.getItem(VOLUME_KEY));
    if (v >= 0.5 && v <= 2) volume = v;
  } catch (e) {}
  const out = { ctx: null, master: null, keep: null, contexts: 0, primed: false, broken: false, stalled: false, suspendTimer: 0, decodeFails: 0, lastError: '', t0: 0, cancelAt: null };
  const audioStats = { decoded: 0, prefetched: 0, hits: 0, pending: 0, misses: 0, sources: 0, fallbacks: 0, cancelled: 0 };
  const audioLog = [];
  const clockMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';
  const jobActive = () => !!job && !job.ended;
  const usable = () => !!AC && !out.broken && out.decodeFails < 3;
  function playbackSession() {
    // iOS 16.4 and later: without this the ring/silent switch mutes Web Audio
    try {
      if (typeof navigator !== 'undefined' && navigator.audioSession && navigator.audioSession.type !== 'playback') navigator.audioSession.type = 'playback';
    } catch (e) {}
  }
  // iPhone and iPad before iOS 16.4 have no navigator.audioSession, and there Web Audio obeys the ring/silent switch while
  // a playing media element does not. A looped, silent <audio> started inside the same click as the output puts the page
  // in the playback category, so the narration is heard in silent mode too. It runs and pauses with the keep-alive.
  const needUnmute = (() => {
    try {
      const n = navigator,
        ios = /iP(hone|od|ad)/.test(n.userAgent || '') || (n.platform === 'MacIntel' && n.maxTouchPoints > 1);
      return ios && !n.audioSession && canPlayAudio;
    } catch (e) {
      return false;
    }
  })();
  let unmuteEl = null;
  function silentWav() {
    // 0.5 s of 8 kHz, 8-bit mono silence (the sample value 128)
    const n = 4000,
      b = new Uint8Array(44 + n),
      v = new DataView(b.buffer),
      txt = (o, t) => {
        for (let i = 0; i < t.length; i++) b[o + i] = t.charCodeAt(i);
      };
    txt(0, 'RIFF');
    v.setUint32(4, 36 + n, true);
    txt(8, 'WAVEfmt ');
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, 1, true);
    v.setUint32(24, 8000, true);
    v.setUint32(28, 8000, true);
    v.setUint16(32, 1, true);
    v.setUint16(34, 8, true);
    txt(36, 'data');
    v.setUint32(40, n, true);
    b.fill(128, 44);
    let bin = '';
    for (let i = 0; i < b.length; i++) bin += String.fromCharCode(b[i]);
    return 'data:audio/wav;base64,' + btoa(bin);
  }
  function unmute(on) {
    if (!needUnmute) return;
    try {
      if (on) {
        if (!unmuteEl) {
          unmuteEl = new Audio(silentWav());
          unmuteEl.loop = true;
          unmuteEl.preload = 'auto';
          unmuteEl.disableRemotePlayback = true;
          unmuteEl.setAttribute('x-webkit-airplay', 'deny');
          unmuteEl.setAttribute('playsinline', '');
        }
        if (unmuteEl.paused) {
          const pr = unmuteEl.play();
          if (pr && pr.catch) pr.catch(() => {});
        }
      } else if (unmuteEl && !unmuteEl.paused) unmuteEl.pause();
    } catch (e) {}
  }
  function ensureCtx() {
    if (out.ctx || !usable()) return out.ctx;
    try {
      let c;
      try {
        c = new AC({ latencyHint: 'playback' }); // larger buffers: no dropouts while the software-drawn room keeps the CPU busy
      } catch (e) {
        c = new AC();
      }
      playbackSession();
      const master = c.createGain();
      master.gain.value = volume;
      let tail = master;
      if (c.createDynamicsCompressor) {
        // a limiter for the peaks above −6 dBFS. Rendered offline with every recording, levelled speech comes out at about
        // −15 dBFS RMS (the compressor's own make-up gain) with peaks below −1.5 dBFS, and below −0.5 dBFS at Loudest (gain 2).
        // Lowering the threshold does not make it louder: the make-up gain grows less than the compression (measured)
        const lim = c.createDynamicsCompressor();
        lim.threshold.value = -6;
        lim.knee.value = 3;
        lim.ratio.value = 20;
        lim.attack.value = 0.001;
        lim.release.value = 0.15;
        master.connect(lim);
        tail = lim;
      }
      tail.connect(c.destination);
      out.ctx = c;
      out.master = master;
      out.contexts++;
      out.t0 = clockMs();
      c.onstatechange = () => {
        if (c.state === 'running') out.stalled = false; // the output works again: lines use it again
        syncOutput();
      };
    } catch (e) {
      out.broken = true;
      out.ctx = null;
      out.lastError = String((e && e.message) || e);
    }
    return out.ctx;
  }
  function resumeCtx() {
    const c = out.ctx;
    if (!c) return Promise.reject(new Error('no audio output'));
    if (c.state === 'running') return Promise.resolve(c);
    playbackSession();
    let p = null;
    try {
      p = c.resume();
    } catch (e) {}
    return Promise.resolve(p).then(() => {
      if (c.state !== 'running') throw new Error('audio output is ' + c.state);
      return c;
    });
  }
  // resolves with the running context; rejects when the output has not started within ms (autoplay blocked, no device)
  function waitRunning(ms) {
    const c = ensureCtx();
    if (!c) return Promise.reject(new Error('Web Audio is not available'));
    if (c.state === 'running') return Promise.resolve(c);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('audio output did not start')), ms);
      resumeCtx().then(
        (x) => (clearTimeout(timer), resolve(x)),
        (e) => (clearTimeout(timer), reject(e))
      );
    });
  }
  function startKeep() {
    const c = out.ctx;
    unmute(!!c);
    if (!c || out.keep) return;
    try {
      let src;
      if (c.createConstantSource) {
        src = c.createConstantSource();
        src.offset.value = KEEP_LEVEL;
      } else {
        const b = c.createBuffer(1, 2048, c.sampleRate),
          d = b.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = KEEP_LEVEL;
        src = c.createBufferSource();
        src.buffer = b;
        src.loop = true;
      }
      src.connect(c.destination); // straight to the output: no volume, no limiter
      src.start();
      out.keep = src;
    } catch (e) {}
  }
  function stopKeep() {
    unmute(false);
    const k = out.keep;
    out.keep = null;
    if (!k) return;
    try {
      k.stop();
      k.disconnect();
    } catch (e) {}
  }
  const wantKeep = () => !isHidden() && (narrationOn || out.primed || jobActive());
  // the keep-alive and the context follow the voice setting, the page's visibility and any line being said
  function syncOutput() {
    const c = out.ctx;
    if (!c) return;
    clearTimeout(out.suspendTimer);
    if (wantKeep()) {
      if (c.state !== 'running' && c.state !== 'closed') resumeCtx().catch(() => {});
      startKeep();
    } else {
      stopKeep();
      // a short delay lets a cancelled clip fade out first
      if (!jobActive())
        out.suspendTimer = setTimeout(() => {
          if (out.ctx === c && !wantKeep() && !jobActive() && c.state === 'running')
            try {
              const p = c.suspend();
              if (p && p.catch) p.catch(() => {});
            } catch (e) {}
        }, 400);
    }
  }
  function onVisibility() {
    const c = out.ctx;
    if (!c) return;
    if (isHidden()) {
      // hidden tab: stop the keep-alive and pause the output; a line being heard goes on when the page is back
      clearTimeout(out.suspendTimer);
      stopKeep();
      try {
        const p = c.suspend();
        if (p && p.catch) p.catch(() => {});
      } catch (e) {}
    } else syncOutput();
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') document.addEventListener('visibilitychange', onVisibility);
  if (typeof addEventListener === 'function') {
    addEventListener('pagehide', onVisibility);
    addEventListener('pageshow', onVisibility);
    // any later tap or key press wakes an output the browser put to sleep (iOS interruptions, a tab left in the background)
    const onGesture = () => {
      const c = out.ctx;
      if (c && c.state !== 'running' && wantKeep()) {
        resumeCtx().catch(() => {});
        syncOutput();
      } else if (c && needUnmute && wantKeep()) unmute(true); // iOS may have paused the silent element (another sound, a call)
    };
    for (const ev of ['pointerdown', 'pointerup', 'keydown', 'touchend', 'click']) addEventListener(ev, onGesture, { capture: true, passive: true });
  }
  // call inside a click or key press: makes or wakes the audio output. want (optional) says whether the voice is meant to
  // be on before TTS.on is set (the intro's checkbox): its keep-alive then runs already, so the first line starts clean.
  function wake(want) {
    if (want !== undefined) out.primed = !!want;
    if (!ensureCtx()) return false;
    resumeCtx().catch(() => {});
    syncOutput();
    return true;
  }
  function setOn(v) {
    narrationOn = !!v;
    out.primed = false;
    if (narrationOn) ensureCtx();
    syncOutput();
  }
  function setVolume(v) {
    volume = Math.max(0.5, Math.min(2, Number(v) || 1));
    try {
      localStorage.setItem(VOLUME_KEY, String(volume));
    } catch (e) {}
    if (out.master)
      try {
        out.master.gain.setTargetAtTime(volume, out.ctx.currentTime, 0.02);
      } catch (e) {
        out.master.gain.value = volume;
      }
    if (audio) audio.volume = Math.min(1, volume);
  }

  // ---- decoding ahead, levelling ----
  const decoded = new Map(); // key → Promise<{ buffer, gain, rmsDb, peakDb }> (most recently used last); .ready once decoded
  function b64Bytes(b64) {
    const bin = atob(b64),
      u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u.buffer;
  }
  const blobBytes = (blob) => (blob.arrayBuffer ? blob.arrayBuffer() : new Response(blob).arrayBuffer());
  function decodeBytes(c, bytes) {
    // the promise form where there is one, the callbacks for older Safari
    return new Promise((resolve, reject) => {
      let p;
      try {
        p = c.decodeAudioData(bytes, resolve, reject);
      } catch (e) {
        return reject(e);
      }
      if (p && typeof p.then === 'function') p.then(resolve, reject);
    });
  }
  // the gain that brings a clip's speech to TARGET_DB: RMS over 20 ms frames within 35 dB of its loudest frame (so pauses
  // do not count), never letting its peak pass PEAK_MAX
  function levelOf(buffer) {
    const chs = [];
    for (let c = 0; c < buffer.numberOfChannels; c++) chs.push(buffer.getChannelData(c));
    const n = buffer.length,
      size = Math.max(1, Math.round(buffer.sampleRate * 0.02)),
      frames = [];
    let peak = 0,
      loud = 0;
    for (let i = 0; i < n; i += size) {
      const end = Math.min(n, i + size);
      let s = 0;
      for (const d of chs)
        for (let k = i; k < end; k++) {
          const x = d[k];
          s += x * x;
          if (x > peak) peak = x;
          else if (-x > peak) peak = -x;
        }
      const ms = s / ((end - i) * chs.length);
      frames.push(ms);
      if (ms > loud) loud = ms;
    }
    const floor = Math.max(loud * Math.pow(10, -35 / 10), 1e-6);
    let sum = 0,
      count = 0;
    for (const ms of frames)
      if (ms >= floor) {
        sum += ms;
        count++;
      }
    const rms = count ? Math.sqrt(sum / count) : 0;
    let gain = rms > 1e-3 ? Math.pow(10, TARGET_DB / 20) / rms : 1;
    gain = Math.max(GAIN_MIN, Math.min(GAIN_MAX, gain));
    if (peak > 0) gain = Math.min(gain, PEAK_MAX / peak);
    const dB = (x) => (x > 0 ? Math.round(20 * Math.log10(x) * 10) / 10 : -Infinity);
    return { gain, rmsDb: dB(rms), peakDb: dB(peak) };
  }
  function decodeCached(key, bytes) {
    if (decoded.has(key)) {
      const p = decoded.get(key);
      decoded.delete(key);
      decoded.set(key, p);
      return p;
    }
    const c = ensureCtx();
    if (!c) return Promise.reject(new Error('Web Audio is not available'));
    const p = Promise.resolve()
      .then(bytes)
      .then((b) => decodeBytes(c, b))
      .then((buffer) => {
        audioStats.decoded++;
        p.ready = true;
        return Object.assign({ buffer }, levelOf(buffer));
      });
    p.catch((e) => {
      if (decoded.get(key) === p) decoded.delete(key); // a failure is not remembered
      out.decodeFails++;
      out.lastError = 'decode: ' + String((e && e.message) || e);
    });
    decoded.set(key, p);
    while (decoded.size > DECODED_MAX) decoded.delete(decoded.keys().next().value);
    return p;
  }
  // decode in advance (only once the output exists: a context made outside a click would start asleep)
  function warm(key, bytes) {
    if (!out.ctx || !usable() || decoded.has(key)) return;
    audioStats.prefetched++;
    decodeCached(key, bytes).catch(() => {});
  }
  const recKey = (r, text) => 'rec|' + r.label + '|' + text;
  const engKey = (r, text) => 'eng|' + synthKey(r, text);

  // ---- the speaking job: lip sync and start/end callbacks ----
  let gen = 0,
    job = null,
    lipTimer = null,
    audio = null,
    audioDone = null,
    current = null, // the clip playing through Web Audio: { src, gain, finish }
    fadeUntil = 0; // context time when the last cancelled clip has faded out
  function lipTick() {
    if (!job || !job.inChunk) {
      clearInterval(lipTimer);
      lipTimer = null;
      status.hostMouth = false;
      return;
    }
    status.hostMouth = !!job.hostLip;
    if (job.hostLip && typeof hostState !== 'undefined') hostState.talkUntil = performance.now() / 1000 + 0.3;
  }
  function chunkStart(j) {
    if (j !== job || j.ended) return;
    j.inChunk = true;
    if (!j.started) {
      j.started = true;
      status.talking = true;
      status.talkingId = j.id;
      talkListeners.forEach((f) => {
        try {
          f(true, j.id);
        } catch (e) {}
      });
      if (j.onStart)
        try {
          j.onStart(j.id);
        } catch (e) {}
    }
    lipTick();
    if (!lipTimer) lipTimer = setInterval(lipTick, 120);
  }
  function chunkEnd(j) {
    if (j === job) j.inChunk = false;
  }
  function endJob(j, reason) {
    if (!j || j.ended) return;
    j.ended = true;
    j.inChunk = false;
    if (job === j) job = null;
    if (j.started) {
      status.talking = false;
      status.talkingId = null;
      talkListeners.forEach((f) => {
        try {
          f(false, j.id);
        } catch (e) {}
      });
    }
    if (j.onEnd)
      try {
        j.onEnd(reason || 'done', j.id);
      } catch (e) {}
    syncOutput();
  }
  // the clip gain at context time t, from its own schedule: silent until t0, the 15 ms fade-in, then its level
  const gainAt = (cur, t) => (t <= cur.t0 ? 0 : t >= cur.t0 + FADE_IN ? cur.level : (cur.level * (t - cur.t0)) / FADE_IN);
  // fade the Web Audio clip out (no click) and stop it; its promise resolves 'cancelled' at once.
  // The fade starts from the level the schedule gives at this moment. Neither cancelAndHoldAtTime() nor gain.value is
  // used: once the fade-in has ended, Chrome and Edge hold only about 5 % of the level with cancelAndHoldAtTime(), which
  // cut every interrupted line with a click.
  function stopCurrent() {
    const cur = current;
    if (!cur) return;
    current = null;
    try {
      const t = out.ctx.currentTime,
        p = cur.gain.gain;
      p.cancelScheduledValues(t);
      p.setValueAtTime(gainAt(cur, t), t);
      p.linearRampToValueAtTime(0, t + FADE_OUT);
      cur.src.stop(t + FADE_OUT + 0.005);
      fadeUntil = t + FADE_OUT + 0.005;
      out.cancelAt = t;
    } catch (e) {
      try {
        cur.src.stop();
      } catch (e2) {}
    }
    audioStats.cancelled++;
    cur.finish('cancelled');
  }
  function stopAudio() {
    stopCurrent();
    if (audio) {
      try {
        audio.pause();
      } catch (e) {}
      audio = null;
    }
    if (audioDone) {
      const f = audioDone;
      audioDone = null;
      f('cancelled');
    }
  }
  function cancel() {
    gen++;
    const j = job;
    job = null;
    stopAudio();
    if (webOk)
      try {
        speechSynthesis.cancel();
      } catch (e) {}
    endJob(j, 'cancelled');
  }
  // one decoded clip through the graph; resolves 'done' when it has played, 'cancelled' when a newer line stopped it;
  // rejects when the output does not start
  function playBuffer(entry, j, note) {
    return waitRunning(START_WAIT).then(
      (c) =>
        new Promise((resolve) => {
          if (j !== job || j.ended) return resolve('cancelled');
          stopCurrent();
          const src = c.createBufferSource(),
            g = c.createGain();
          src.buffer = entry.buffer;
          const t0 = Math.max(c.currentTime + START_LEAD, fadeUntil);
          g.gain.value = 0;
          g.gain.setValueAtTime(0, t0);
          g.gain.linearRampToValueAtTime(entry.gain, t0 + FADE_IN);
          src.connect(g);
          g.connect(out.master);
          let settled = false;
          const finish = (how) => {
            if (settled) return;
            settled = true;
            if (current && current.src === src) current = null;
            if (note) note.how = how;
            chunkEnd(j);
            // disconnect after any fade-out has finished
            setTimeout(() => {
              try {
                src.disconnect();
                g.disconnect();
              } catch (e) {}
            }, 200);
            resolve(how);
          };
          src.onended = () => finish('done');
          current = { src, gain: g, finish, t0, level: entry.gain };
          src.start(t0);
          audioStats.sources++;
          if (note) note.start = Math.round(t0 * 1000) / 1000;
          chunkStart(j);
        }),
      (e) => {
        // the output did not start: later lines skip the wait until it runs again (onstatechange clears this)
        if (!out.ctx || out.ctx.state !== 'running') out.stalled = true;
        throw e;
      }
    );
  }
  // a clip by key: decoded (or waiting for its decode), else the HTMLAudio fallback(); the promise rejects only when
  // fallback() cannot play either
  function playClip(key, bytes, fallback, j) {
    if (!usable() || !ensureCtx()) return fallback();
    if (out.stalled && out.ctx.state !== 'running') {
      // the output has already failed to start once: the HTMLAudio path at once; gestures and visibility keep trying to resume
      resumeCtx().catch(() => {});
      audioStats.fallbacks++;
      audioLog.push({ at: Math.round(clockMs() - out.t0), key: key.slice(0, 60), cache: '-', how: 'fallback (output stalled)' });
      if (audioLog.length > 60) audioLog.shift();
      return fallback();
    }
    const p = decoded.get(key),
      state = !p ? 'miss' : p.ready ? 'ready' : 'pending';
    audioStats[state === 'ready' ? 'hits' : state === 'pending' ? 'pending' : 'misses']++;
    const note = { at: Math.round(clockMs() - out.t0), key: key.slice(0, 60), cache: state };
    audioLog.push(note);
    if (audioLog.length > 60) audioLog.shift();
    return decodeCached(key, bytes)
      .then((entry) => {
        note.gainDb = Math.round(20 * Math.log10(entry.gain) * 10) / 10;
        note.rmsDb = entry.rmsDb;
        note.peakDb = entry.peakDb;
        return j !== job || j.ended ? 'cancelled' : playBuffer(entry, j, note);
      })
      .catch((e) => {
        if (j !== job || j.ended) return 'cancelled';
        audioStats.fallbacks++;
        note.how = 'fallback';
        out.lastError = String((e && e.message) || e);
        return fallback();
      });
  }
  function playAudio(src, j, release = () => {}) {
    // the HTMLAudio path: resolves 'done' when the sound has played, 'cancelled' when a newer line stopped it; rejects when
    // it cannot play
    return new Promise((resolve, reject) => {
      const a = new Audio(src);
      let settled = false;
      const fin = (how, err) => {
        if (settled) return;
        settled = true;
        if (audio === a) audio = null;
        if (audioDone === done) audioDone = null;
        chunkEnd(j);
        release();
        if (err) reject(err);
        else resolve(how);
      };
      const done = (how) => fin(how);
      audio = a;
      audioDone = done;
      try {
        a.volume = Math.min(1, volume);
      } catch (e) {}
      a.onplaying = () => chunkStart(j);
      a.onended = () => fin('done');
      a.onerror = () => fin(null, new Error('audio could not play'));
      const pr = a.play();
      if (pr && pr.catch) pr.catch((e) => fin(null, e));
    });
  }
  function playBlob(blob, j) {
    const src = URL.createObjectURL(blob);
    return playAudio(src, j, () => setTimeout(() => URL.revokeObjectURL(src), 1000));
  }
  function webQueue(chunks, o, j) {
    // chunks are spoken one after the other by the browser's own queue; a newer call (gen) silences the older ones
    if (!webOk || !chunks.length) return endJob(j, webOk ? 'done' : 'unavailable');
    const g = gen;
    // some browsers lose the last onend now and then: a generous watchdog ends the line so "talking" never sticks
    const total = chunks.join('').length;
    setTimeout(() => {
      if (g === gen && !j.ended) endJob(j, 'done');
    }, 4000 + total * (o.lang === 'ja' ? 260 : 110) / Math.max(0.5, o.rate || 1));
    chunks.forEach((text, i) => {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = o.tag;
      if (o.voice) u.voice = o.voice;
      u.rate = o.rate;
      u.pitch = o.pitch;
      u.volume = Math.min(1, volume);
      u.onstart = () => {
        if (g === gen) chunkStart(j);
      };
      u.onend = u.onerror = () => {
        chunkEnd(j);
        if (i === chunks.length - 1 && g === gen) endJob(j, 'done');
      };
      speechSynthesis.speak(u);
    });
  }
  function engineQueue(chunks, r, j, fallback) {
    // all chunks are requested at once (the engine works through them in order); each is played when the one before ends.
    // Anything that fails hands the rest of the line to the browser voice.
    const g = gen,
      jobs = chunks.map((c) => synth(r, c));
    jobs.forEach((p) => p.catch(() => {}));
    let i = 0;
    const next = () => {
      if (g !== gen) return;
      if (i >= chunks.length) {
        status.last = { id: j.id, engine: r.engine, speaker: r.speaker.name, ok: true, error: '' };
        emit();
        return endJob(j, 'done');
      }
      const k = i++;
      jobs[k]
        .then((blob) => (g === gen ? playClip(engKey(r, chunks[k]), () => blobBytes(blob), () => playBlob(blob, j), j) : 'cancelled'))
        .then((how) => {
          if (how !== 'cancelled') next();
        })
        .catch((e) => {
          if (g !== gen) return;
          status.last = { id: j.id, engine: r.engine, speaker: r.speaker.name, ok: false, error: String((e && e.message) || e) };
          if (!(e && e.name === 'NotAllowedError')) status[r.engine].state = 'lost'; // probe again before the next try
          emit();
          if (status[r.engine].state === 'lost') setTimeout(() => probe(r.engine), 0);
          fallback(chunks.slice(k));
        });
    };
    next();
  }
  function recordedClip(r, unit, lang) {
    if (r.engine !== 'recorded') return '';
    const text = lang === 'ja' ? unit.yomi || unit.ja : unit.en;
    return Object.hasOwn(r.clips, text) ? r.clips[text] : '';
  }
  // the teacher says a unit (English string, or {ja, en, yomi}); opts.force speaks even when the voice is off (sample
  // button); opts.teacher picks the speaker; opts.mouth === false keeps the host's mouth still; opts.onStart(id) and
  // opts.onEnd(reason, id) report when the line is really heard and when it has finished ('done') or was cut off
  function say(unit, opts) {
    opts = opts || {};
    // callers waiting on onEnd always hear back, also when nothing could be said
    const unavailable = () => {
      if (opts.onEnd)
        try {
          opts.onEnd('unavailable', null);
        } catch (e) {}
    };
    if (!TTS.ok || (!TTS.on && !opts.force)) return unavailable();
    let j = null;
    try {
      cancel();
      const T0 = opts.teacher || (unit && TEACHERS[unit.speaker]) || (typeof TEACHER !== 'undefined' ? TEACHER : null),
        T = speakerOf(T0) || T0 || { id: 'shizue' },
        P = Object.assign({ id: T.id }, profileOf(T));
      j = job = { id: T.id, hostLip: opts.mouth !== false && !isNavigator(T0) && !isNavigator(T), onStart: opts.onStart, onEnd: opts.onEnd, started: false, ended: false, inChunk: false };
      syncOutput();
      showFor(T.id, true);
      let o = plan(T),
        text;
      if (typeof unit === 'string') {
        // English text (a utensil's description) from a Japanese-speaking character: an English voice reads it
        if (o.lang === 'ja') o = englishFor(P);
        status.last = { id: T.id, engine: 'browser', speaker: o.voice ? o.voice.name : '', ok: true, error: '' };
        return webQueue(sentences(unit), o, j);
      }
      let r = route(T);
      const clip = recordedClip(r, unit, languageFor(T));
      if (clip) {
        status.last = { id: T.id, engine: r.engine, speaker: r.speaker.name, ok: true, error: '' };
        const spoken = languageFor(T) === 'ja' ? unit.yomi || unit.ja : unit.en;
        return playClip(recKey(r, spoken), () => b64Bytes(clip), () => playAudio('data:audio/mpeg;base64,' + clip, j), j).then(
          (how) => { if (how === 'done') endJob(j, 'done'); },
          (e) => {
            if (j !== job) return;
            status.last = { id: T.id, engine: r.engine, speaker: r.speaker.name, ok: false, error: String(e) };
            emit();
            webQueue(sentences((o.lang === 'ja' ? unit.yomi || unit.ja : unit.en) || ''), o, j);
          }
        );
      }
      if (r.engine === 'recorded') r = liveRoute(T);
      if (r.engine !== 'browser' && (unit.yomi || unit.ja)) {
        status.credit = creditFor(T);
        // yomi: the Japanese with the kanji an engine might misread already written in kana
        return engineQueue(sentences(unit.yomi || unit.ja), r, j, (rest) => {
          // the engine failed: the browser voice takes over from the sentence that could not be played
          if (j !== job) return;
          o = plan(T);
          webQueue(o.lang === 'ja' ? rest : sentences(unit.en), o, j);
        });
      }
      text = o.lang === 'ja' ? unit.yomi || unit.ja : unit.en;
      status.last = { id: T.id, engine: 'browser', speaker: o.voice ? o.voice.name : '', ok: true, error: '' };
      webQueue(sentences(text || ''), o, j);
    } catch (e) {
      if (j) endJob(j, 'error');
      else unavailable();
    }
  }
  // get a line ready in advance (the next lines, a greeting): a recording is decoded, an engine makes the audio and it is
  // decoded when it arrives; no effect for browser voices
  function prefetch(unit, opts) {
    try {
      const T0 = (opts && opts.teacher) || (unit && TEACHERS[unit.speaker]) || (typeof TEACHER !== 'undefined' ? TEACHER : null),
        T = speakerOf(T0) || T0;
      if (!T || !unit || typeof unit === 'string') return;
      let r = route(T);
      const lang = languageFor(T),
        clip = recordedClip(r, unit, lang);
      if (clip) return warm(recKey(r, lang === 'ja' ? unit.yomi || unit.ja : unit.en), () => b64Bytes(clip));
      if (r.engine === 'recorded') r = liveRoute(T);
      if (r.engine === 'browser') return;
      sentences(unit.yomi || unit.ja).forEach((c) =>
        synth(r, c)
          .then((blob) => warm(engKey(r, c), () => blobBytes(blob)))
          .catch(() => {})
      );
    } catch (e) {}
  }
  // a guest's Japanese phrase (romaji, kana): said by a Japanese browser voice when there is one, exactly as before
  function phrase(text, ja) {
    if (!webOk || !TTS.on) return;
    try {
      cancel();
      const jv = voices.find((v) => /^ja/i.test(v.lang));
      if (jv) {
        const uj = new SpeechSynthesisUtterance(ja);
        uj.lang = 'ja-JP';
        uj.voice = jv;
        uj.rate = 0.9;
        uj.volume = Math.min(1, volume);
        speechSynthesis.speak(uj);
        return;
      }
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'en-GB';
      u.rate = 0.92;
      u.volume = Math.min(1, volume);
      const vs = ofLang('en'),
        h = voiceOf('shizue').hint,
        v = vs.find((v) => h.test(v.name)) || vs.find((v) => /en-GB/i.test(v.lang)) || vs[0];
      if (v) u.voice = v;
      speechSynthesis.speak(u);
    } catch (e) {}
  }

  // ---- the engine panel (#enginePanel in shell.html; moved next to the intro's voice settings, see attachPanel) ----
  const $ = (id) => document.getElementById(id);
  function stateText(S) {
    switch (S.state) {
      case 'connected':
        return 'connected' + (S.version ? ' (version ' + S.version + ')' : '') + ', ' + S.speakers.length + ' voice' + (S.speakers.length === 1 ? '' : 's');
      case 'checking':
        return 'checking…';
      case 'not-found':
        return 'not found' + (S.detail === 'timeout' ? ' (no answer)' : ' (is it running?)');
      case 'blocked':
        return S.detail === 'sandbox' ? 'not reached: this site may block it, or the engine is not running (try the downloaded HTML file)' : 'blocked by the browser (CORS: see the setup hint)';
      case 'lost':
        return 'stopped answering';
      default:
        return 'off';
    }
  }
  const nameOf = (id) => (typeof TEACHERS !== 'undefined' && TEACHERS[id] && TEACHERS[id].name) || id;
  function renderPanel() {
    const box = $('enginePanel');
    if (!box) return;
    const use = $('engineUse'),
      st = $('engineStatus'),
      now = $('engineNow'),
      cr = $('engineCredit');
    if (use) use.checked = status.enabled;
    if (st) {
      st.textContent = status.enabled ? 'VOICEVOX: ' + stateText(status.voicevox) + ' · COEIROINK: ' + stateText(status.coeiroink) : 'Local voice engines are off.';
      st.dataset.state = !status.enabled ? 'off' : status.voicevox.state === 'connected' || status.coeiroink.state === 'connected' ? 'ok' : status.voicevox.state === 'checking' || status.coeiroink.state === 'checking' ? 'busy' : 'bad';
    }
    const id = status.current || (typeof TEACHER !== 'undefined' && TEACHER ? (speakerOf(TEACHER) || TEACHER).id : null);
    if (now && id) {
      const r = route(id),
        v = r.engine === 'browser' ? plan((typeof TEACHERS !== 'undefined' && TEACHERS[id]) || { id }).voice : null;
      now.textContent = nameOf(id) + ': ' + (r.speaker ? r.label + ' ' + r.speaker.name + (r.speaker.style ? ' (' + r.speaker.style + ')' : '') : r.label + (v ? ' ' + v.name : '') + (r.reason ? ' – ' + r.reason : ''));
    }
    const credit = id ? creditFor(id) : '';
    status.credit = credit;
    if (cr) {
      cr.hidden = !credit;
      cr.textContent = credit ? 'Voice: ' + credit : '';
    }
  }
  function emit() {
    renderPanel();
    statusListeners.forEach((f) => {
      try {
        f(status);
      } catch (e) {}
    });
  }
  // the panel describes this character (the selector calls it when a card is chosen; say() calls it too)
  function showFor(id, quiet) {
    if (status.current === id && quiet) return;
    status.current = id;
    renderPanel();
  }
  function setLanguage(value) {
    const next = value === 'en' || value === 'ja' ? value : 'original';
    if (language === next) return;
    cancel();
    language = next;
    try {
      localStorage.setItem(LANGUAGE_KEY, language);
    } catch (e) {}
    emit();
  }
  // put the panel inside a container (default: after the intro's voice settings, else at the end of the intro card)
  function attachPanel(target) {
    if (publicBuild) return false;
    const box = $('enginePanel') || panelEl;
    if (!box) return false;
    panelEl = box;
    let parent = target,
      before = null;
    if (!parent) {
      const vb = document.querySelector('#intro .voicebox');
      if (vb) {
        parent = vb.parentNode;
        before = vb.nextSibling;
      } else {
        const start = $('start');
        if (start && start.closest('#intro')) {
          parent = start.parentNode;
          before = start;
        }
      }
    }
    if (!parent) return false;
    parent.insertBefore(box, before);
    box.hidden = false;
    renderPanel();
    return true;
  }
  let panelEl = null;
  function initPanel() {
    const box = $('enginePanel');
    if (!box) return;
    panelEl = box;
    const use = $('engineUse'),
      again = $('engineRetry');
    if (use)
      use.addEventListener('change', () => {
        setEnabled(use.checked);
      });
    if (again) again.addEventListener('click', () => (status.enabled ? probeAll() : setEnabled(true)));
    attachPanel();
    renderPanel();
  }
  // teachers without a voice object (05-teachers) get one from their profile, for the Voice selector (50-player)
  if (typeof TEACHERS !== 'undefined') for (const id in TEACHERS) if (!TEACHERS[id].voice) TEACHERS[id].voice = voiceOf(id);
  initPanel();
  if (status.enabled) setTimeout(probeAll, 0); // in the background: the page never waits for the engines

  return {
    get ok() {
      return webOk || canPlayAudio || !!AC || (language !== 'en' && status.enabled && (status.voicevox.state === 'connected' || status.coeiroink.state === 'connected'));
    },
    // the Voice setting (50-player sets it inside the click): turning it on wakes the output and its keep-alive
    get on() {
      return narrationOn;
    },
    set on(v) {
      setOn(v);
    },
    wake,
    get volume() {
      return volume;
    },
    setVolume,
    // for tools/audio-probe.js and checks in the console
    audioDebug: () => ({
      webAudio: usable(),
      contexts: out.contexts,
      state: out.ctx ? out.ctx.state : 'none',
      sampleRate: out.ctx ? out.ctx.sampleRate : 0,
      baseLatency: (out.ctx && out.ctx.baseLatency) || 0,
      keepAlive: !!out.keep,
      primed: out.primed,
      playing: !!current,
      stalled: out.stalled,
      cancelAt: out.cancelAt,
      volume,
      cached: decoded.size,
      stats: Object.assign({}, audioStats),
      log: audioLog.map((x) => Object.assign({}, x)),
      lastError: out.lastError,
    }),
    say,
    phrase,
    cancel,
    plan,
    voicesFor,
    get language() { return language; },
    languageFor,
    setLanguage,
    ranked,
    chosenName,
    setChosen,
    onVoices: (f) => listeners.push(f),
    sentences,
    // engines, profiles and status
    profiles: PROFILES,
    profileOf,
    voiceOf,
    route,
    creditFor,
    status,
    probe: probeAll,
    setEngines: setEnabled,
    prefetch,
    onTalk: (f) => talkListeners.push(f),
    onStatus: (f) => statusListeners.push(f),
    showFor,
    attachPanel,
    get talking() {
      return status.talking;
    },
    // Includes synthesis and gaps between sentences, before/after audible speech.
    get busy() {
      return !!job && !job.ended;
    },
  };
})();
