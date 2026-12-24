#!/usr/bin/env python3
"""Make a render look like a filmed, compressed clip, to test the key on something harder than a clean render.

  python tools/cv/degrade.py VIDEO --out FILMED.mp4 [--width 854] [--blur 1.0] [--noise 5] [--gamma 0.9] [--sat 0.85]
         [--cast 6,0,-8] [--shake 2.5] [--crf 30] [--seed 1] [--truth truth.json] [--mask mask.mp4]

Each frame is scaled to --width, given a colour cast (--cast: added to B,G,R), a gamma and a saturation change, a slight
blur, sensor noise, and a slow hand-held drift (--shake: pixels; a little rotation with it), then compressed hard
(--crf). With --truth (a render_ours.js truth.json) FILMED.truth.json carries the hand points moved the same way, so
fukusa_key.py --hands-json still lines up; with --mask (the render's ground-truth mask.mp4) FILMED.mask.mp4 is the ground
truth moved the same way (not blurred or compressed). FILMED.degrade.json records what was done.
"""
import argparse
import json
import math
import os
import sys

import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cvcommon as C  # noqa: E402


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('video')
    ap.add_argument('--out', required=True)
    ap.add_argument('--width', type=int, default=854)
    ap.add_argument('--blur', type=float, default=1.0, help='Gaussian sigma, pixels of the output')
    ap.add_argument('--noise', type=float, default=5.0, help='standard deviation of the added noise (0-255)')
    ap.add_argument('--gamma', type=float, default=0.9)
    ap.add_argument('--sat', type=float, default=0.85, help='saturation factor')
    ap.add_argument('--cast', default='6,0,-8', help='added to B,G,R')
    ap.add_argument('--shake', type=float, default=2.5, help='hand-held drift, pixels (standard deviation)')
    ap.add_argument('--crf', type=int, default=30)
    ap.add_argument('--seed', type=int, default=1)
    ap.add_argument('--truth', default=None)
    ap.add_argument('--mask', default=None)
    a = ap.parse_args()
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    rd = C.VideoReader(a.video)
    k = a.width / rd.width
    W, H = int(round(rd.width * k / 2) * 2), int(round(rd.height * k / 2) * 2)
    rng = np.random.default_rng(a.seed)
    n = max(1, rd.total)
    # a slow drift: band-limited noise (a sum of a few low-frequency sines with random phases)
    tt = np.arange(n + 8) / rd.fps

    def drift(scale):
        f = rng.uniform(0.15, 0.9, 4)
        ph = rng.uniform(0, 2 * math.pi, 4)
        amp = rng.uniform(0.5, 1.0, 4)
        x = sum(am * np.sin(2 * math.pi * fr * tt + p) for am, fr, p in zip(amp, f, ph))
        return x / max(1e-9, x.std()) * scale

    dx, dy, rot = drift(a.shake), drift(a.shake), drift(a.shake * 0.08)  # rotation in degrees
    cast = np.array([float(v) for v in a.cast.split(',')], np.float32)
    lut = (np.clip((np.arange(256) / 255.0) ** a.gamma, 0, 1) * 255).astype(np.uint8)
    w = C.VideoWriter(a.out, rd.fps, (W, H), crf=a.crf)
    mats = []
    for i, (idx, t, f) in enumerate(rd):
        f = cv2.resize(f, (W, H), interpolation=cv2.INTER_AREA)
        M = cv2.getRotationMatrix2D((W / 2, H / 2), float(rot[i]), 1.0)
        M[:, 2] += (dx[i], dy[i])
        mats.append(M)
        f = cv2.warpAffine(f, M, (W, H), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        f = cv2.LUT(f, lut)
        hsv = cv2.cvtColor(f, cv2.COLOR_BGR2HSV).astype(np.float32)
        hsv[..., 1] = np.clip(hsv[..., 1] * a.sat, 0, 255)
        f = cv2.cvtColor(hsv.astype(np.uint8), cv2.COLOR_HSV2BGR).astype(np.float32) + cast
        if a.blur > 0:
            f = cv2.GaussianBlur(f, (0, 0), a.blur)
        if a.noise > 0:
            f += rng.normal(0, a.noise, f.shape).astype(np.float32)
        w.write(np.clip(f, 0, 255).astype(np.uint8))
    w.close()
    base = os.path.splitext(a.out)[0]
    with open(base + '.degrade.json', 'w') as fh:
        json.dump(dict(source=os.path.abspath(a.video), size=[W, H], scale=k, blur=a.blur, noise=a.noise, gamma=a.gamma,
                       sat=a.sat, cast=cast.tolist(), shake=a.shake, crf=a.crf, seed=a.seed), fh)
    if a.mask:
        wm = C.VideoWriter(base + '.mask.mp4', rd.fps, (W, H), gray=True, crf=8)
        for M, g in zip(mats, C.read_masks(a.mask)):
            g = cv2.resize(g, (W, H), interpolation=cv2.INTER_NEAREST)
            wm.write(cv2.warpAffine(g, M, (W, H), flags=cv2.INTER_NEAREST))
        wm.close()
    if a.truth:
        T = C.load_desc(a.truth)
        for fr in T['frames']:
            M = mats[min(int(fr['i']), len(mats) - 1)]
            for hd in fr.get('hands', []):
                hd['landmarks'] = [[round(float(M[0, 0] * p[0] * k + M[0, 1] * p[1] * k + M[0, 2]), 2),
                                    round(float(M[1, 0] * p[0] * k + M[1, 1] * p[1] * k + M[1, 2]), 2), *p[2:]]
                                   for p in hd['landmarks']]
        T['size'] = [W, H]
        T['degraded'] = True
        with open(base + '.truth.json', 'w') as fh:
            json.dump(T, fh)
    print(f'{len(mats)} frames, {rd.width}x{rd.height} -> {W}x{H}, crf {a.crf}: {a.out}')


if __name__ == '__main__':
    main()
