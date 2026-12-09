"""Build Shizue's English narration clips with the Kokoro British English Emma voice.

Needs kokoro-onnx 0.6.1 (pip install kokoro-onnx) and FFmpeg with libmp3lame on PATH.
Use the full-precision model files kokoro-v1.0.onnx and voices-v1.0.bin from
https://github.com/thewh1teagle/kokoro-onnx/releases/tag/model-files-v1.0
(Kokoro model card: https://huggingface.co/hexgrad/Kokoro-82M).

Render every clip again into src/data/shizue-en-audio.json:
  python tools/render-shizue-en.py kokoro-v1.0.onnx voices-v1.0.bin
Render only the lines that have no clip yet, keeping the existing clips:
  python tools/render-shizue-en.py kokoro-v1.0.onnx voices-v1.0.bin --only-missing
Also voice the lines of another copy of the script (repeatable), into another file:
  python tools/render-shizue-en.py kokoro-v1.0.onnx voices-v1.0.bin \\
      --script other/shizue-script.json --output /tmp/shizue-en-audio.json

The texts are every "en" string of src/data/shizue-script.json plus those of each
--script file. The output holds exactly these texts (clips of lines no script uses
any more are dropped), keyed by the exact English text. Each clip is trimmed to
60 ms of silence at each end, set to -16 LUFS with one gain for the whole clip
(a smooth look-ahead limiter only touches the short peaks above -1.5 dBTP; the
decoded MP3 is checked), and encoded as MP3, mono, 24 kHz, 48 kbps CBR.
The output is saved after every clip, so an interrupted run can be resumed
with --only-missing.
"""

import argparse
import base64
import json
import os
from pathlib import Path
import re
import subprocess

import numpy as np
import onnxruntime
from kokoro_onnx import Kokoro

VOICE = "bf_emma"
SPEED = 0.96
LANG = "en-gb"
RATE = 24000
BITRATE = "48k"


def english_texts(value):
    if isinstance(value, list):
        for item in value:
            yield from english_texts(item)
    if isinstance(value, dict):
        english = value.get("en")
        if isinstance(english, str):
            yield english
        else:
            for item in value.values():
                yield from english_texts(item)


def ffmpeg(args, data):
    return subprocess.run(
        ["ffmpeg", "-hide_banner", "-nostats", "-v", "info", "-threads", "1", *args],
        input=data,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=True,
    )


def raw_input_args(rate):
    return ["-f", "f32le", "-ar", str(rate), "-ac", "1", "-i", "pipe:0"]


def measure(samples, rate):
    """Integrated loudness (LUFS) and true peak (dBTP) as measured by FFmpeg."""
    result = ffmpeg(
        [*raw_input_args(rate), "-af", "loudnorm=print_format=json", "-f", "null", "-"],
        samples.astype("<f4").tobytes(),
    )
    report = json.loads(re.findall(r"\{[^{}]*\}", result.stderr.decode("utf-8", "replace"))[-1])
    return float(report["input_i"]), float(report["input_tp"])


def trim_silence(samples, rate, pad_ms, floor_db=-50.0):
    """Keep pad_ms of (faded) silence before the first and after the last sound."""
    level = np.abs(samples)
    loud = np.flatnonzero(level > level.max() * 10 ** (floor_db / 20))
    pad = int(round(rate * pad_ms / 1000))
    head = samples[max(loud[0] - pad, 0):loud[0]]
    tail = samples[loud[-1] + 1:loud[-1] + 1 + pad]
    head = np.concatenate([np.zeros(pad - head.size, samples.dtype), head])
    tail = np.concatenate([tail, np.zeros(pad - tail.size, samples.dtype)])
    ramp = np.sin(np.linspace(0, np.pi / 2, pad)) ** 2
    return np.concatenate([head * ramp, samples[loud[0]:loud[-1] + 1], tail * ramp[::-1]])


def oversampled_peaks(samples, factor=8):
    """Per-sample peak of the band-limited waveform, including inter-sample peaks."""
    spectrum = np.fft.rfft(samples)
    size = samples.size * factor
    padded = np.zeros(size // 2 + 1, dtype=spectrum.dtype)
    padded[:spectrum.size] = spectrum
    wave = np.fft.irfft(padded, size) * factor
    return np.abs(wave).reshape(-1, factor).max(axis=1)


def running_min(values, half_width):
    """Minimum over [i - half_width, i + half_width] (van Herk / Gil-Werman)."""
    width = 2 * half_width + 1
    padded = np.concatenate([np.ones(half_width), values, np.ones(half_width + width)])
    blocks = padded[:padded.size // width * width].reshape(-1, width)
    prefix = np.minimum.accumulate(blocks, axis=1).ravel()
    suffix = np.minimum.accumulate(blocks[:, ::-1], axis=1)[:, ::-1].ravel()
    index = np.arange(values.size)
    return np.minimum(suffix[index], prefix[index + width - 1])


def limit_peaks(samples, rate, ceiling_db, window_ms=20.0):
    """Smoothly lower only the stretches whose true peak exceeds the ceiling.

    The gain is the running minimum of the gain each sample needs, smoothed by a Hann
    window no wider than that minimum, so it never lets a peak through and changes
    over tens of milliseconds (no clicks, no pumping). Returns (samples, deepest cut in dB).
    """
    ceiling = 10 ** (ceiling_db / 20)
    peaks = oversampled_peaks(samples)
    if peaks.max() <= ceiling:
        return samples, 0.0
    half_width = max(1, int(rate * window_ms / 1000))
    needed = np.minimum(1.0, ceiling / np.maximum(peaks, 1e-9))
    kernel = np.hanning(2 * half_width + 3)[1:-1]
    floor = np.pad(running_min(needed, half_width), half_width, mode="edge")
    gain = np.convolve(floor, kernel / kernel.sum(), mode="valid")
    return samples * gain, float(-20 * np.log10(gain.min()))


def encode_mp3(samples, rate):
    return ffmpeg(
        [
            *raw_input_args(rate), "-ar", str(RATE), "-ac", "1",
            "-codec:a", "libmp3lame", "-b:a", BITRATE, "-compression_level", "0",
            "-write_xing", "0", "-id3v2_version", "0", "-f", "mp3", "pipe:1",
        ],
        samples.astype("<f4").tobytes(),
    ).stdout


def decode_mp3(mp3):
    result = ffmpeg(["-f", "mp3", "-i", "pipe:0", "-f", "f32le", "-ac", "1", "-ar", str(RATE), "pipe:1"], mp3)
    return np.frombuffer(result.stdout, dtype="<f4")


def master(samples, rate, args):
    """Trim, normalise and encode one clip.

    Returns (mp3, loudness and true peak of the decoded MP3, deepest limiter cut in dB).
    """
    samples = trim_silence(samples.astype(np.float64), rate, args.pad_ms)
    loudness, _ = measure(samples, rate)
    gain_db = args.lufs - loudness
    ceiling = args.true_peak - 0.5
    for _ in range(8):
        limited, cut = limit_peaks(samples * 10 ** (gain_db / 20), rate, ceiling)
        mp3 = encode_mp3(limited, rate)
        loudness, peak = measure(decode_mp3(mp3).astype(np.float64), RATE)
        if peak > args.true_peak:
            ceiling -= peak - args.true_peak + 0.1
        elif abs(loudness - args.lufs) > 0.2:
            gain_db += args.lufs - loudness
        else:
            return mp3, loudness, peak, cut
    raise ValueError(f"Could not reach {args.lufs} LUFS under {args.true_peak} dBTP: {loudness:.2f} LUFS, {peak:.2f} dBTP")


def save(path, clips):
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(json.dumps(clips, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(temporary, path)


def main():
    root = Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("model", type=Path, help="kokoro-v1.0.onnx")
    parser.add_argument("voices", type=Path, help="voices-v1.0.bin")
    parser.add_argument("--script", type=Path, action="append", default=[],
                        help="extra script JSON whose \"en\" texts are also voiced (repeatable)")
    parser.add_argument("--output", type=Path, default=root / "src" / "data" / "shizue-en-audio.json")
    parser.add_argument("--only-missing", action="store_true",
                        help="keep the clips already in --output and render only the texts without one")
    parser.add_argument("--lufs", type=float, default=-16.0, help="integrated loudness target")
    parser.add_argument("--true-peak", type=float, default=-1.5, help="true-peak ceiling of the decoded MP3 (dBTP)")
    parser.add_argument("--pad-ms", type=float, default=60.0, help="silence kept at each end")
    parser.add_argument("--threads", type=int, default=2, help="ONNX Runtime threads")
    args = parser.parse_args()

    texts = []
    for path in [root / "src" / "data" / "shizue-script.json", *args.script]:
        texts.extend(english_texts(json.loads(path.read_text(encoding="utf-8"))))
    texts = list(dict.fromkeys(texts))

    existing = {}
    if args.only_missing and args.output.exists():
        existing = json.loads(args.output.read_text(encoding="utf-8"))
    clips = {text: existing[text] for text in texts if text in existing}
    missing = [text for text in texts if text not in clips]
    dropped = [text for text in existing if text not in clips]
    print(f"{len(texts)} texts: {len(clips)} kept, {len(missing)} to render, {len(dropped)} unused clips dropped")

    options = onnxruntime.SessionOptions()
    options.intra_op_num_threads = args.threads
    options.inter_op_num_threads = 1
    session = onnxruntime.InferenceSession(
        str(args.model), sess_options=options, providers=["CPUExecutionProvider"]
    )
    kokoro = Kokoro.from_session(session, str(args.voices))
    for index, text in enumerate(missing, start=1):
        samples, rate = kokoro.create(text, voice=VOICE, speed=SPEED, lang=LANG)
        if not np.isfinite(samples).all() or not samples.size or np.abs(samples).max() < 0.001:
            raise ValueError(f"Empty or invalid audio in clip {index}: {text}")
        mp3, loudness, peak, cut = master(samples, rate, args)
        clips[text] = base64.b64encode(mp3).decode("ascii")
        clips = {key: clips[key] for key in texts if key in clips}
        save(args.output, clips)
        print(
            f"{index}/{len(missing)}: {len(samples) / rate:.2f}s, {len(mp3)} bytes, "
            f"{loudness:.1f} LUFS, {peak:.1f} dBTP, peaks cut by up to {cut:.1f} dB",
            flush=True,
        )

    save(args.output, clips)
    print(f"Wrote {len(clips)} clips to {args.output} ({args.output.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
