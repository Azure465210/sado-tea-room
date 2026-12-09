// Build Shizue's Japanese narration clips with the local VOICEVOX engine.
// Distribution credit: VOICEVOX:冥鳴ひまり (normal voice, style 14).
//
// Needs Node.js 20+, FFmpeg with libmp3lame and libsoxr on PATH, and a running VOICEVOX
// engine (http://127.0.0.1:50021 unless --engine says otherwise).
//
// Render every clip again into src/data/shizue-ja-audio.json:
//   node tools/render-shizue-ja.mjs
// Render only the lines that have no clip yet, keeping the existing clips:
//   node tools/render-shizue-ja.mjs --only-missing
// Also voice the lines of another copy of the script (repeatable), into another file:
//   node tools/render-shizue-ja.mjs --script other/shizue-script.json --output /tmp/shizue-ja-audio.json
//
// The texts are the Japanese of every narration unit ({en, ja, yomi}: its yomi, else its ja)
// of src/data/shizue-script.json plus those of each --script file; a unit without Japanese is
// an error. The output holds exactly these texts (clips of lines no script uses any more are
// dropped), keyed by the exact text, as the page looks clips up by `unit.yomi || unit.ja`.
// Each clip is trimmed to 60 ms of silence at each end, set to -16 LUFS with one gain for the
// whole clip (a smooth look-ahead limiter only touches the short peaks above -1.5 dBTP; the
// decoded MP3 is checked), and encoded as MP3, mono, 24 kHz, 48 kbps CBR: the same mastering
// as tools/render-shizue-en.py. The output is saved after every clip, so an interrupted run
// can be resumed with --only-missing.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const STYLE = 14; // 冥鳴ひまり, ノーマル
const RATE = 24000;
const BITRATE = '48k';
const OVERSAMPLE = 8;
const QUERY_SETTINGS = {
  speedScale: 1.06,
  prePhonemeLength: 0.08,
  postPhonemeLength: 0.10,
  outputStereo: false,
  outputSamplingRate: RATE,
};

const root = fileURLToPath(new URL('..', import.meta.url));
const { values: args } = parseArgs({
  options: {
    script: { type: 'string', multiple: true, default: [] },
    output: { type: 'string', default: resolve(root, 'src/data/shizue-ja-audio.json') },
    'only-missing': { type: 'boolean', default: false },
    engine: { type: 'string', default: 'http://127.0.0.1:50021' },
    lufs: { type: 'string', default: '-16' },
    'true-peak': { type: 'string', default: '-1.5' },
    'pad-ms': { type: 'string', default: '60' },
    jobs: { type: 'string', default: '1' },
    help: { type: 'boolean', short: 'h', default: false },
  },
});
if (args.help) {
  console.log(`Usage: node tools/render-shizue-ja.mjs [--only-missing] [--script <script.json>]... [--output <clips.json>]
  [--engine <url>] [--lufs -16] [--true-peak -1.5] [--pad-ms 60] [--jobs 1]
See the comment at the top of this file.`);
  process.exit(0);
}
const output = resolve(args.output);
const lufs = Number(args.lufs);
const truePeak = Number(args['true-peak']);
const padMs = Number(args['pad-ms']);
const jobs = Math.max(1, Number.parseInt(args.jobs, 10) || 1);
const engine = args.engine.replace(/\/+$/, '');

// ---- the texts: the Japanese of every narration unit, in script order
function* units(value) {
  if (Array.isArray(value)) {
    for (const item of value) yield* units(item);
  } else if (value && typeof value === 'object') {
    if (['en', 'ja', 'yomi'].some((key) => typeof value[key] === 'string')) yield value;
    else for (const item of Object.values(value)) yield* units(item);
  }
}
const texts = [];
const unvoiced = [];
for (const path of [resolve(root, 'src/data/shizue-script.json'), ...args.script.map((p) => resolve(p))]) {
  for (const unit of units(JSON.parse(await readFile(path, 'utf8')))) {
    const text = unit.yomi || unit.ja;
    if (text) texts.push(text);
    else unvoiced.push(`${path}: ${unit.en || JSON.stringify(unit)}`);
  }
}
if (unvoiced.length) {
  throw new Error(`${unvoiced.length} narration units have no Japanese (ja or yomi), e.g.\n  ${unvoiced.slice(0, 5).join('\n  ')}`);
}
const phrases = [...new Set(texts)];

// ---- FFmpeg: mono float32 PCM in and out
function ffmpeg(ffArgs, input) {
  const result = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-v', 'info', '-threads', '1', ...ffArgs], {
    input, maxBuffer: 1 << 30, windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`ffmpeg ${ffArgs.join(' ')} failed:\n${result.stderr.toString('utf8').slice(-1500)}`);
  }
  return result;
}
const rawInput = ['-f', 'f32le', '-ar', String(RATE), '-ac', '1', '-i', 'pipe:0'];
const pcmOutput = ['-f', 'f32le', '-ac', '1', '-ar', String(RATE), 'pipe:1'];
const toBytes = (samples) => Buffer.from(Float32Array.from(samples).buffer);
const toSamples = (bytes) => Float64Array.from(new Float32Array(Uint8Array.from(bytes.subarray(0, bytes.length & ~3)).buffer));

const decode = (data, format) => toSamples(ffmpeg(['-f', format, '-i', 'pipe:0', ...pcmOutput], data).stdout);

// integrated loudness (LUFS) and true peak (dBTP) as measured by FFmpeg
function measure(samples) {
  const { stderr } = ffmpeg([...rawInput, '-af', 'loudnorm=print_format=json', '-f', 'null', '-'], toBytes(samples));
  const report = JSON.parse(stderr.toString('utf8').match(/\{[^{}]*\}/g).at(-1));
  return [Number(report.input_i), Number(report.input_tp)];
}

// keep padMs of (faded) silence before the first and after the last sound
function trimSilence(samples, floorDb = -50) {
  let max = 0;
  for (const s of samples) max = Math.max(max, Math.abs(s));
  const floor = max * 10 ** (floorDb / 20);
  let first = 0;
  while (Math.abs(samples[first]) <= floor) first++;
  let last = samples.length - 1;
  while (Math.abs(samples[last]) <= floor) last--;
  const pad = Math.round((RATE * padMs) / 1000);
  const out = new Float64Array(pad + (last - first + 1) + pad);
  for (let k = 0; k < pad; k++) {
    const ramp = Math.sin(pad > 1 ? ((k / (pad - 1)) * Math.PI) / 2 : 0) ** 2;
    const before = first - pad + k;
    const after = last + pad - k;
    out[k] = before >= 0 ? samples[before] * ramp : 0;
    out[out.length - 1 - k] = after < samples.length ? samples[after] * ramp : 0;
  }
  out.set(samples.subarray(first, last + 1), pad);
  return out;
}

// per-sample peak of the band-limited waveform, including inter-sample peaks
function oversampledPeaks(samples) {
  const filter = `aresample=${RATE * OVERSAMPLE}:resampler=soxr:precision=28`;
  const wave = toSamples(ffmpeg([...rawInput, '-af', filter, '-f', 'f32le', 'pipe:1'], toBytes(samples)).stdout);
  const peaks = new Float64Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    let peak = Math.abs(samples[i]);
    for (let j = i * OVERSAMPLE; j < Math.min(wave.length, (i + 1) * OVERSAMPLE); j++) peak = Math.max(peak, Math.abs(wave[j]));
    peaks[i] = peak;
  }
  return peaks;
}

// minimum over [i - halfWidth, i + halfWidth] (positions outside the clip count as 1)
function runningMin(values, halfWidth) {
  const out = new Float64Array(values.length);
  const queue = new Int32Array(values.length);
  let head = 0;
  let tail = 0;
  let next = 0;
  for (let i = 0; i < values.length; i++) {
    for (const end = Math.min(values.length - 1, i + halfWidth); next <= end; next++) {
      while (tail > head && values[queue[tail - 1]] >= values[next]) tail--;
      queue[tail++] = next;
    }
    while (queue[head] < i - halfWidth) head++;
    out[i] = Math.min(1, values[queue[head]]);
  }
  return out;
}

// Smoothly lower only the stretches whose true peak exceeds the ceiling. The gain is the running
// minimum of the gain each sample needs, smoothed by a Hann window no wider than that minimum, so it
// never lets a peak through and changes over tens of milliseconds (no clicks, no pumping).
// Returns [samples, deepest cut in dB].
function limitPeaks(samples, ceilingDb, windowMs = 20) {
  const ceiling = 10 ** (ceilingDb / 20);
  const peaks = oversampledPeaks(samples);
  if (peaks.every((peak) => peak <= ceiling)) return [samples, 0];
  const halfWidth = Math.max(1, Math.trunc((RATE * windowMs) / 1000));
  const floor = runningMin(peaks.map((peak) => Math.min(1, ceiling / Math.max(peak, 1e-9))), halfWidth);
  const width = 2 * halfWidth + 1;
  const kernel = Float64Array.from({ length: width }, (_, k) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (k + 1)) / (width + 1)));
  const total = kernel.reduce((sum, w) => sum + w, 0);
  const padded = (j) => floor[Math.min(floor.length - 1, Math.max(0, j))];
  const lowered = new Int32Array(samples.length + 2 * halfWidth + 1); // running count of floor < 1
  for (let j = 0; j < samples.length + 2 * halfWidth; j++) lowered[j + 1] = lowered[j] + (padded(j - halfWidth) < 1 ? 1 : 0);
  const out = new Float64Array(samples.length);
  let deepest = 1;
  for (let i = 0; i < samples.length; i++) {
    let gain = 1;
    if (lowered[i + width] - lowered[i] > 0) {
      gain = 0;
      for (let k = 0; k < width; k++) gain += kernel[k] * padded(i - halfWidth + k);
      gain /= total;
    }
    deepest = Math.min(deepest, gain);
    out[i] = samples[i] * gain;
  }
  return [out, -20 * Math.log10(deepest)];
}

const encodeMp3 = (samples) => ffmpeg([
  ...rawInput, '-ar', String(RATE), '-ac', '1', '-map_metadata', '-1',
  '-codec:a', 'libmp3lame', '-b:a', BITRATE, '-compression_level', '0',
  '-write_xing', '0', '-id3v2_version', '0', '-f', 'mp3', 'pipe:1',
], toBytes(samples)).stdout;

// trim, normalise and encode one clip: [mp3, loudness and true peak of the decoded MP3, deepest limiter cut]
function master(raw) {
  const samples = trimSilence(raw);
  let [loudness] = measure(samples);
  if (!Number.isFinite(loudness) || loudness < -70) throw new Error(`Clip too quiet to measure (${loudness} LUFS)`);
  let gainDb = lufs - loudness;
  let ceiling = truePeak - 0.5;
  let peak;
  for (let attempt = 0; attempt < 8; attempt++) {
    const scale = 10 ** (gainDb / 20);
    const [limited, cut] = limitPeaks(samples.map((s) => s * scale), ceiling);
    const mp3 = encodeMp3(limited);
    [loudness, peak] = measure(decode(mp3, 'mp3'));
    if (peak > truePeak) ceiling -= peak - truePeak + 0.1;
    else if (Math.abs(loudness - lufs) > 0.2) gainDb += lufs - loudness;
    else return [mp3, loudness, peak, cut];
  }
  throw new Error(`Could not reach ${lufs} LUFS under ${truePeak} dBTP: ${loudness.toFixed(2)} LUFS, ${peak.toFixed(2)} dBTP`);
}

// ---- VOICEVOX
async function call(method, path, params = {}, body) {
  const response = await fetch(`${engine}${path}?${new URLSearchParams(params)}`, {
    method,
    signal: AbortSignal.timeout(300_000),
    ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(`VOICEVOX ${path} returned HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
  return response;
}

async function synthesise(text) {
  const query = await (await call('POST', '/audio_query', { speaker: STYLE, text })).json();
  Object.assign(query, QUERY_SETTINGS);
  const wave = Buffer.from(await (await call('POST', '/synthesis', { speaker: STYLE }, query)).arrayBuffer());
  const samples = decode(wave, 'wav');
  let max = 0;
  for (const s of samples) max = Number.isFinite(s) ? Math.max(max, Math.abs(s)) : Infinity;
  if (!samples.length || !Number.isFinite(max) || max < 0.001) throw new Error(`Empty or invalid audio for: ${text}`);
  return samples;
}

async function checkEngine() {
  const version = await (await call('GET', '/version')).json();
  const speakers = await (await call('GET', '/speakers')).json();
  const speaker = speakers.find((s) => s.styles.some((style) => style.id === STYLE));
  const style = speaker?.styles.find((s) => s.id === STYLE);
  if (!speaker?.name.includes('冥鳴ひまり')) throw new Error(`Style ${STYLE} is ${speaker?.name ?? 'missing'}, not 冥鳴ひまり`);
  console.log(`VOICEVOX engine ${version}: style ${STYLE} is ${speaker.name} (${style.name})`);
  await call('POST', '/initialize_speaker', { speaker: STYLE, skip_reinit: true });
}

// ---- render what is missing, saving after every clip
const existing = args['only-missing'] && existsSync(output) ? JSON.parse(await readFile(output, 'utf8')) : {};
const clips = new Map(phrases.filter((text) => Object.hasOwn(existing, text)).map((text) => [text, existing[text]]));
const missing = phrases.filter((text) => !clips.has(text));
const dropped = Object.keys(existing).filter((text) => !clips.has(text));
console.log(`${phrases.length} texts: ${clips.size} kept, ${missing.length} to render, ${dropped.length} unused clips dropped`);

let saving = Promise.resolve();
function save() {
  const ordered = Object.fromEntries(phrases.filter((text) => clips.has(text)).map((text) => [text, clips.get(text)]));
  const json = `${JSON.stringify(ordered, null, 2)}\n`;
  saving = saving.then(async () => {
    await writeFile(`${output}.tmp`, json);
    await rename(`${output}.tmp`, output);
  });
  return saving;
}

if (missing.length) await checkEngine();
let next = 0;
let done = 0;
async function worker() {
  while (next < missing.length) {
    const text = missing[next++];
    const samples = await synthesise(text);
    const [mp3, loudness, peak, cut] = master(samples);
    clips.set(text, mp3.toString('base64'));
    await save();
    console.log(`${++done}/${missing.length}: ${(samples.length / RATE).toFixed(2)}s, ${mp3.length} bytes, `
      + `${loudness.toFixed(1)} LUFS, ${peak.toFixed(1)} dBTP, peaks cut by up to ${cut.toFixed(1)} dB`);
  }
}
await Promise.all(Array.from({ length: Math.min(jobs, missing.length) }, worker));
await save();
console.log(`Wrote ${clips.size} Japanese clips to ${output}`);
