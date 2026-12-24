// Objective facts about the recorded narration a page played: loudness (LUFS, measured by ffmpeg's EBU R 128 meter),
// bitrate, and the silence before the first sound. Clips are the bytes the page handed to the browser (an MP3 in a
// data: address or given to decodeAudioData); "as played" is the signal that reached the page's audio output (Web Audio).
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const REFERENCE_LUFS = -16; // a common loudness target for speech on the web and in podcasts (mono speech is often set near −19)
const round = (x, n = 1) => (x == null || isNaN(x) ? null : Math.round(x * 10 ** n) / 10 ** n);
const have = (bin) => spawnSync(bin, ['-version'], { stdio: 'ignore' }).status === 0;

function wavHeader(bytes, rate) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + bytes, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(bytes, 40);
  return h;
}
function writeWav(file, pcm, rate) {
  fs.writeFileSync(file, Buffer.concat([wavHeader(pcm.length, rate), pcm]));
}
function probe(file) {
  try {
    const j = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file], { encoding: 'utf8' }));
    const s = (j.streams || []).find((x) => x.codec_type === 'audio') || {};
    return { codec: s.codec_name || null, sampleRate: Number(s.sample_rate) || null, channels: s.channels || null, bitrate: Number(s.bit_rate || (j.format && j.format.bit_rate)) || null, seconds: round(Number((j.format && j.format.duration) || s.duration), 2) };
  } catch (e) {
    return { error: String(e.message || e).split('\n')[0] };
  }
}
// integrated loudness, true peak, and the silence at the start (quieter than −50 dBFS)
function measure(file) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', 'ebur128=peak=true,silencedetect=noise=-50dB:d=0.03', '-f', 'null', '-'], { encoding: 'utf8' });
  const err = r.stderr || '';
  const summary = err.slice(err.lastIndexOf('Summary:'));
  const num = (re, text = summary) => {
    const m = re.exec(text);
    return m ? Number(m[1]) : null;
  };
  let lufs = num(/I:\s+(-?[\d.]+|-inf)\s+LUFS/);
  if (/I:\s+-inf/.test(summary)) lufs = -Infinity;
  const peak = num(/Peak:\s+(-?[\d.]+|-inf)\s+dBFS/);
  // leading silence: a silence that starts at 0
  let lead = 0;
  const m = /silence_start:\s*(-?[\d.]+)[\s\S]*?silence_end:\s*([\d.]+)/.exec(err);
  if (m && Number(m[1]) <= 0.02) lead = Number(m[2]);
  const allSilent = /silence_start:\s*-?0(\.0+)?\b/.test(err) && !/silence_end/.test(err);
  return { lufs: lufs == null ? null : lufs === -Infinity ? null : round(lufs, 1), silent: lufs === -Infinity || (lufs != null && lufs < -60) || allSilent, peakDb: peak == null || isNaN(peak) ? null : round(peak, 1), leadSilence: round(lead, 3) };
}
const median = (a) => {
  const s = a.filter((x) => x != null && isFinite(x)).sort((x, y) => x - y);
  return s.length ? s[s.length >> 1] : null;
};
function plainLevel(lufs) {
  if (lufs == null) return 'no measurable sound';
  const d = round(lufs - REFERENCE_LUFS, 0);
  if (Math.abs(d) <= 2) return `about the usual level for speech (${lufs} LUFS; the reference is ${REFERENCE_LUFS} LUFS)`;
  return `about ${Math.abs(d)} dB ${d < 0 ? 'quieter' : 'louder'} than the usual level for speech (${lufs} LUFS against a reference of ${REFERENCE_LUFS} LUFS)`;
}

// clips: [{ id, file }]; captures: [{ line, file }]; lines: the narration log. Returns the facts and annotates the lines.
function analyse({ clips, captures, lines }) {
  const out = { available: have('ffmpeg') && have('ffprobe'), reference: { lufs: REFERENCE_LUFS, why: 'a common loudness target for speech on the web and in podcasts' }, clips: {}, summary: {} };
  if (!out.available) {
    out.note = 'ffmpeg was not found, so loudness and bitrate were not measured';
    return out;
  }
  for (const c of clips) out.clips[c.id] = Object.assign(probe(c.file), measure(c.file));
  const played = new Map();
  for (const c of captures) played.set(c.line, measure(c.file));
  const recorded = lines.filter((l) => l.api !== 'speech-synthesis');
  for (const l of recorded) {
    const clip = l.clip && out.clips[l.clip];
    if (clip) {
      l.clipLufs = clip.lufs;
      l.clipBitrate = clip.bitrate;
      l.clipLeadSilence = clip.leadSilence;
      l.clipSilent = clip.silent;
    }
    const p = played.get(l.id);
    if (p) {
      l.playedLufs = p.lufs;
      l.playedPeakDb = p.peakDb;
      if (p.silent) l.outputSilent = true;
    } else if (l.api === 'media-element' && clip && clip.lufs != null) {
      // an <audio> element plays the file as it is, times its volume setting
      l.playedLufs = round(clip.lufs + (l.volume > 0 ? 20 * Math.log10(l.volume) : -60), 1);
    }
    if (l.start != null && l.captionAt != null) {
      l.captionToStart = round(l.start - l.captionAt, 2);
      const sound = l.firstSound != null ? l.firstSound : clip && clip.leadSilence != null ? l.start + clip.leadSilence : null;
      l.captionToSound = sound == null ? null : round(sound - l.captionAt, 2);
    }
  }
  const started = recorded.filter((l) => l.start != null);
  const lufs = started.map((l) => l.playedLufs).filter((x) => x != null),
    clipLufs = Object.values(out.clips).map((c) => c.lufs).filter((x) => x != null),
    rates = Object.values(out.clips).map((c) => c.bitrate).filter(Boolean),
    sr = Object.values(out.clips).map((c) => c.sampleRate).filter(Boolean);
  out.summary = {
    recordedLines: started.length,
    distinctClips: clips.length,
    route: started.length ? (started.every((l) => l.api === 'web-audio') ? 'one shared audio output (Web Audio)' : started.every((l) => l.api === 'media-element') ? 'a new audio player for every line (HTMLAudio)' : 'mixed') : 'no recorded clips were played',
    playedLufsMedian: round(median(lufs), 1),
    playedLufsRange: lufs.length ? [round(Math.min(...lufs), 1), round(Math.max(...lufs), 1)] : null,
    clipLufsMedian: round(median(clipLufs), 1),
    clipLufsRange: clipLufs.length ? [round(Math.min(...clipLufs), 1), round(Math.max(...clipLufs), 1)] : null,
    bitrateKbps: rates.length ? round(median(rates) / 1000, 0) : null,
    sampleRate: sr.length ? median(sr) : null,
    channels: (Object.values(out.clips)[0] || {}).channels || null,
    codec: (Object.values(out.clips)[0] || {}).codec || null,
    leadSilenceMedian: round(median(Object.values(out.clips).map((c) => c.leadSilence)), 2),
    captionToSoundMedian: round(median(started.map((l) => l.captionToSound)), 2),
    captionToSoundMax: started.length ? round(Math.max(...started.map((l) => l.captionToSound).filter((x) => x != null), 0), 2) : null,
    silentLines: started.filter((l) => l.clipSilent || (l.outputSilent && l.end != null && l.end - l.start >= 1)).length,
  };
  const s = out.summary;
  out.plain = [];
  if (!started.length) out.plain.push('No recorded voice clips were played in this visit.');
  else {
    out.plain.push(`The recorded voice was played ${plainLevel(s.playedLufsMedian)}${s.playedLufsRange && s.playedLufsRange[1] - s.playedLufsRange[0] > 3 ? `; the lines varied from ${s.playedLufsRange[0]} to ${s.playedLufsRange[1]} LUFS` : '; the lines were even in level'}.`);
    if (s.clipLufsMedian != null && s.playedLufsMedian != null && Math.abs(s.clipLufsMedian - s.playedLufsMedian) > 1.5) out.plain.push(`The clip files themselves are at ${s.clipLufsMedian} LUFS; the page ${s.playedLufsMedian > s.clipLufsMedian ? 'raises' : 'lowers'} them by about ${Math.abs(round(s.playedLufsMedian - s.clipLufsMedian, 0))} dB when it plays them.`);
    if (s.bitrateKbps) out.plain.push(`The clips are ${s.codec || 'audio'} files at about ${s.bitrateKbps} kbit/s, ${s.sampleRate ? s.sampleRate / 1000 + ' kHz' : ''}${s.channels === 1 ? ' mono' : s.channels === 2 ? ' stereo' : ''} (for comparison: speech is usually published at 64 kbit/s mono or more; below about 48 kbit/s an MP3 voice sounds rough).`);
    if (s.captionToSoundMedian != null) out.plain.push(`Sound began about ${s.captionToSoundMedian} s after the caption appeared (typical line; the longest wait was ${s.captionToSoundMax} s). Each clip itself starts with about ${s.leadSilenceMedian} s of silence.`);
    out.plain.push(`Speech reached the listener through ${s.route}.`);
    if (s.silentLines) out.plain.push(`${s.silentLines} line(s) were started but carried no audible signal.`);
  }
  return out;
}

module.exports = { analyse, writeWav, REFERENCE_LUFS, plainLevel };
