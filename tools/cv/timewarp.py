#!/usr/bin/env python3
"""Make a deliberately time-warped copy of a video, for testing that compare.py detects timing differences.

  python tools/cv/timewarp.py VIDEO --out WARPED.mp4 --speeds "0-4:1,4-8:0.6,8-12:1.5,12-:1" [--truth truth.json]

--speeds: pieces of the SOURCE timeline (seconds from the video's start) and the speed each is played at (0.6 = slower,
the piece lasts 1/0.6 as long). Frames are resampled to the source frame rate (nearest frame). Writes WARPED.mp4, a
WARPED.warp.json with the time map (output time -> source time) and, with --truth (a render_ours.js truth.json), a
WARPED.truth.json whose frames carry the hand points of the source frame each output frame shows.
"""
import argparse
import json
import os
import sys

import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cvcommon as C  # noqa: E402


def parse_speeds(spec, duration):
    pieces = []
    for part in spec.split(','):
        rng, sp = part.split(':')
        a, b = rng.split('-')
        pieces.append((float(a), float(b) if b else duration, float(sp)))
    pieces.sort()
    return pieces


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('video')
    ap.add_argument('--out', required=True)
    ap.add_argument('--speeds', required=True)
    ap.add_argument('--truth', default=None)
    a = ap.parse_args()
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    info = C.probe(a.video)
    fps = info['fps']
    frames = [f for _, _, f in C.VideoReader(a.video)]
    n = len(frames)
    dur = (n - 1) / fps
    pieces = parse_speeds(a.speeds, dur)
    # source time s -> output time: integral of 1/speed
    s_grid = np.linspace(0, dur, 4001)
    speed = np.ones_like(s_grid)
    for s0, s1, sp in pieces:
        speed[(s_grid >= s0) & (s_grid < s1 + 1e-9)] = sp
    out_t = np.concatenate([[0], np.cumsum(np.diff(s_grid) / speed[:-1])])
    total = out_t[-1]
    m = int(np.floor(total * fps + 1e-6)) + 1
    tau = np.arange(m) / fps
    src_t = np.interp(tau, out_t, s_grid)
    src_i = np.clip(np.round(src_t * fps).astype(int), 0, n - 1)
    w = C.VideoWriter(a.out, fps, (frames[0].shape[1], frames[0].shape[0]), crf=16)
    for i in src_i:
        w.write(frames[i])
    w.close()
    base = os.path.splitext(a.out)[0]
    with open(base + '.warp.json', 'w') as f:
        json.dump(dict(source=os.path.abspath(a.video), fps=fps, speeds=[list(p) for p in pieces],
                       map=[[round(float(x), 4), round(float(y), 4)] for x, y in zip(tau, src_t)]), f)
    if a.truth:
        T = C.load_desc(a.truth)
        frs = T['frames']
        T['frames'] = [dict(frs[int(i)], i=k, t=round(T['start'] + k / fps, 6), src_i=int(i)) for k, i in enumerate(src_i)]
        T['warp'] = dict(speeds=[list(p) for p in pieces])
        with open(base + '.truth.json', 'w') as f:
            json.dump(T, f)
    print(f'{n} frames ({dur:.2f} s) -> {m} frames ({total:.2f} s): {a.out}')


if __name__ == '__main__':
    main()
