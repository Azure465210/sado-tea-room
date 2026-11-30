import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';

// Start the local VOICEVOX engine before running this with Node.js.
// Distribution credit: VOICEVOX:冥鳴ひまり (normal voice, style 14).
const engine = 'http://127.0.0.1:50021';
const style = '14';
const script = JSON.parse(await readFile(new URL('../src/data/shizue-script.json', import.meta.url), 'utf8'));
const destination = new URL('../src/data/shizue-ja-audio.json', import.meta.url);
const phrases = [...new Set([
  script.greeting,
  ...script.steps.flatMap((step) => [...step.lines.map(([, line]) => line), ...step.qs.flat()]),
  ...script.guestIntro,
  ...script.guestDrink,
  script.whiskDone,
].map((unit) => {
  const text = unit?.yomi || unit?.ja;
  if (!text) throw new Error(`Missing Japanese narration for ${unit?.en || 'an unnamed phrase'}`);
  return text;
}))];

async function post(path, params, options = {}) {
  const response = await fetch(`${engine}${path}?${new URLSearchParams({ speaker: style, ...params })}`, {
    method: 'POST', signal: AbortSignal.timeout(60_000), ...options,
  });
  if (!response.ok) throw new Error(`VOICEVOX ${path} returned HTTP ${response.status}`);
  return response;
}

async function render(text) {
  const query = await (await post('/audio_query', { text })).json();
  Object.assign(query, {
    speedScale: 1.06,
    prePhonemeLength: 0.08,
    postPhonemeLength: 0.10,
    outputStereo: false,
    outputSamplingRate: 24000,
  });
  const wave = await post('/synthesis', {}, {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(query),
  });
  return execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-i', 'pipe:0',
    '-ac', '1', '-ar', '24000', '-af', 'volume=-2dB', '-map_metadata', '-1',
    '-codec:a', 'libmp3lame', '-b:a', '32k', '-f', 'mp3', 'pipe:1',
  ], { input: Buffer.from(await wave.arrayBuffer()), windowsHide: true }).toString('base64');
}

const audio = new Array(phrases.length);
let next = 0;
let completed = 0;
async function renderQueue() {
  while (next < phrases.length) {
    const index = next++;
    audio[index] = await render(phrases[index]);
    if (++completed % 10 === 0) console.log(`Rendered ${completed}/${phrases.length}`);
  }
}
await Promise.all([renderQueue(), renderQueue(), renderQueue()]);
const clips = Object.fromEntries(phrases.map((text, index) => [text, audio[index]]));
await writeFile(destination, `${JSON.stringify(clips, null, 2)}\n`);
console.log(`Wrote ${phrases.length} Japanese clips to ${destination.pathname}`);
