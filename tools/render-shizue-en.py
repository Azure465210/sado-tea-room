"""Build the offline clips for Shizue with the Kokoro British English Emma voice.

Run this with kokoro-onnx 0.6.1 installed and FFmpeg on PATH:
  python tools/render-shizue-en.py <kokoro-v1.0.int8.onnx> <voices-v1.0.bin>
Kokoro model and voices: https://huggingface.co/hexgrad/Kokoro-82M
ONNX release: https://github.com/thewh1teagle/kokoro-onnx/releases/tag/model-files-v1.1
"""

import argparse
import base64
import json
from pathlib import Path
import subprocess

import numpy as np
import onnxruntime
from kokoro_onnx import Kokoro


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


def encode_mp3(samples, rate):
    return subprocess.run(
        [
            "ffmpeg", "-v", "error", "-threads", "1",
            "-f", "f32le", "-ar", str(rate), "-ac", "1", "-i", "pipe:0",
            "-codec:a", "libmp3lame", "-b:a", "32k",
            "-write_xing", "0", "-id3v2_version", "0", "-f", "mp3", "pipe:1",
        ],
        input=samples.astype("<f4").tobytes(),
        stdout=subprocess.PIPE,
        check=True,
    ).stdout


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model", type=Path)
    parser.add_argument("voices", type=Path)
    args = parser.parse_args()
    data_dir = Path(__file__).resolve().parents[1] / "src" / "data"
    script = json.loads((data_dir / "shizue-script.json").read_text(encoding="utf-8"))
    texts = list(dict.fromkeys(english_texts(script)))

    options = onnxruntime.SessionOptions()
    options.intra_op_num_threads = 3
    options.inter_op_num_threads = 1
    session = onnxruntime.InferenceSession(
        str(args.model), sess_options=options, providers=["CPUExecutionProvider"]
    )
    kokoro = Kokoro.from_session(session, str(args.voices))
    clips = {}
    for index, text in enumerate(texts, start=1):
        samples, rate = kokoro.create(text, voice="bf_emma", speed=0.96, lang="en-gb")
        if not np.isfinite(samples).all() or not samples.size or np.abs(samples).max() < 0.001:
            raise ValueError(f"Empty or invalid audio in clip {index}: {text}")
        mp3 = encode_mp3(samples, rate)
        clips[text] = base64.b64encode(mp3).decode("ascii")
        print(f"{index}/{len(texts)}: {len(samples) / rate:.2f}s, {len(mp3)} bytes", flush=True)

    output = data_dir / "shizue-en-audio.json"
    output.write_text(json.dumps(clips, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {len(clips)} clips to {output} ({output.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
