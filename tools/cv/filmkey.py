#!/usr/bin/env python3
"""Key a vivid silk cloth out of a filmed clip (made steady by filmclip.py) by its chroma: green-screen video and masks.

  python tools/cv/filmkey.py CLIP --out DIR [--start S --end E] [--hue -6,16] [--strong 104,190] [--deep 5,232,66]
         [--weak 80,203] [--reach 3] [--chroma-shift 1] [--roi X,Y,W,H] [--hands hands.json] [--ignore T0,T1,X,Y,W,H]...
         [--overlay]

fukusa_key.py keys on hue, saturation and value apart. On real film a vermilion or orange cloth shares its hue with skin, a
pale pink kimono and a brown lining, and shaded skin is as saturated as the silk; what sets the silk apart is its CHROMA
(max - min of R, G, B: how much colour, not what share of colour), with the hue only as a fence. The key is a core (vivid
silk, or the deep red shade inside a fold: hue at most 5, nearly full saturation), a rim of a few pixels round it with a
weaker rule, and an edge taken from the chroma ramp itself, so the alpha is soft where the picture is. A warm hand
between two layers (saturation about 190, half the silk's chroma) and a brown lining (saturated, but hue 7-9 and dark) stay
out. Film stores colour at half resolution and re-encoding can push it sideways: --chroma-shift moves it back (measure it
as the shift that lines the colour edges up with the brightness edges).
Writes keyed.mp4 (cloth only), keyed_hands.mp4 (cloth and hands, with --hands), mask.mp4 (255 cloth, 128 hands), mask.npz
(the cloth masks, packed) and key.json (settings and per-frame areas).
"""
import argparse
import json
import os
import sys

import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cvcommon as C  # noqa: E402

GREEN = np.array([0, 255, 0], np.float32)


def chroma_key(frame, a, hand=None):
    """Binary mask and soft alpha of the cloth in one BGR frame; a holds the thresholds (see main). hand: the hands' own
    mask, where only vivid silk counts (the red light off the silk makes a shaded palm look like shaded silk)."""
    f = frame
    if a.chroma_shift:
        y = cv2.cvtColor(f, cv2.COLOR_BGR2YCrCb)
        d = int(a.chroma_shift)
        y[:, :-d or None, 1:] = y[:, d:, 1:].copy()
        f = cv2.cvtColor(y, cv2.COLOR_YCrCb2BGR)
    f = cv2.bilateralFilter(f, 5, 18, 3)
    hsv = cv2.cvtColor(f, cv2.COLOR_BGR2HSV).astype(np.int16)
    ch = f.max(2).astype(np.int16) - f.min(2)
    h, s = (hsv[:, :, 0] + 90) % 180 - 90, hsv[:, :, 1]
    fence = (h >= a.hue[0]) & (h <= a.hue[1])
    vivid = fence & (ch >= a.strong[0]) & (s >= a.strong[1])
    if hand is not None:
        s = np.where((hand > 0) & (ch < a.strong[0] + 6), 0, s)
    deep = (h >= a.hue[0]) & (h <= a.deep[0]) & (s >= a.deep[1]) & (ch >= a.deep[2])
    core = cv2.morphologyEx((vivid | deep).astype(np.uint8), cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    rim = (fence & (ch >= a.weak[0]) & (s >= a.weak[1])).astype(np.uint8)
    r = 2 * a.reach + 1
    cand = (rim & cv2.dilate(core, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (r, r)))) | core
    near, weak = a.near, a.weak
    n, lab, st, _ = cv2.connectedComponentsWithStats(cand, connectivity=8)
    keep = np.zeros_like(cand)
    if n > 1:
        score = np.bincount(lab.ravel(), weights=core.ravel(), minlength=n)
        score[0] = 0
        ok = score >= max(25, 0.03 * score.max())
        ok[0] = False
        if near is not None and ok.any():  # drop far specks (an orange pixel of the kimono pattern)
            d = cv2.distanceTransform((lab != int(np.argmax(score))).astype(np.uint8), cv2.DIST_L2, 3)
            for k in np.where(ok)[0]:
                x, y, w, h = st[k, :4]
                if d[y:y + h, x:x + w][lab[y:y + h, x:x + w] == k].min() > near:
                    ok[k] = False
        keep = ok.astype(np.uint8)[lab]
    # a glint along a fold leaves a slit of no colour one to four pixels wide: close it where the colour is at least warm
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    pad = cv2.copyMakeBorder(keep, 4, 4, 4, 4, cv2.BORDER_CONSTANT, value=0)
    shut = cv2.erode(cv2.dilate(pad, k), k)[4:-4, 4:-4]
    keep |= shut & (fence & (ch >= 0.62 * weak[0])).astype(np.uint8)
    # small holes only; a hand between the layers is a real hole
    n2, lab2, st2, _ = cv2.connectedComponentsWithStats(1 - keep, connectivity=4)
    small = st2[:, 4] < 40
    small[0] = False
    keep |= small.astype(np.uint8)[lab2]
    if not keep.any():
        return keep, keep.astype(np.float32)
    ramp = np.clip((ch - 0.55 * weak[0]) / (1.35 * weak[0] - 0.55 * weak[0]), 0, 1).astype(np.float32)
    edge = cv2.dilate(keep, np.ones((3, 3), np.uint8)).astype(np.float32)
    inner = cv2.erode(keep, np.ones((3, 3), np.uint8)).astype(np.float32)
    alpha = np.maximum(inner, edge * np.where(keep > 0, np.maximum(ramp, 0.75), ramp * 0.8))
    return keep, alpha


def hands_at(doc, times, t):
    """The hands of filmhands.py's hands.json nearest in time: a list of (landmarks or None, palm centre)."""
    i = int(np.argmin(np.abs(times - t)))
    out = []
    for h in doc['frames'][i]['hands'].values():
        if 'L' in h:
            out.append((h['L'], np.mean([h['L'][k][:2] for k in (0, 5, 9, 17)], axis=0)))
        elif 'palm' in h:
            out.append((None, np.array(h['palm'])))
    return out


def skin_mask(frame, hands, cloth, radius=36):
    """The hands' own silhouettes: skin by colour (redder than the kimono, paler than the silk), held to the drawn landmark
    hand where there is one and to a disc round the palm where only the palm is known."""
    b = cv2.bilateralFilter(frame, 7, 22, 4)
    hsv = cv2.cvtColor(b, cv2.COLOR_BGR2HSV).astype(np.int16)
    h, s = (hsv[:, :, 0] + 90) % 180 - 90, hsv[:, :, 1]
    skin = ((h <= 7) & (h >= -8) & (s >= 78) & (s <= 236) & (b.max(2).astype(np.int16) - b.min(2) >= 36)).astype(np.uint8)
    out = np.zeros(frame.shape[:2], np.uint8)
    for L, palm in hands:
        if L is not None:
            wide = cv2.dilate(C.hands_mask(frame.shape, [dict(landmarks=L)], 0.9), np.ones((9, 9), np.uint8)) > 0
            m = (wide & (skin > 0)) | (C.hands_mask(frame.shape, [dict(landmarks=L)], 0.7) > 0)
        else:
            disc = np.zeros(out.shape, np.uint8)
            cv2.circle(disc, (int(palm[0]), int(palm[1])), radius, 1, -1)
            m = (disc > 0) & (skin > 0) & (s >= 140)  # without a drawn hand the sleeve's own pink must be shut out harder
        m = cv2.morphologyEx(m.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
        m = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
        n, lab, st, _ = cv2.connectedComponentsWithStats(m & (1 - cloth), connectivity=8)
        ok = st[:, 4] >= max(50, 0.12 * (st[1:, 4].max() if n > 1 else 0))
        ok[0] = False
        out |= ok.astype(np.uint8)[lab]
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('clip')
    ap.add_argument('--out', required=True)
    ap.add_argument('--start', type=float, default=0.0)
    ap.add_argument('--end', type=float, default=None)
    ap.add_argument('--hue', default='-6,16')
    ap.add_argument('--strong', default='104,190', help='chroma,saturation of the vivid core (0-255)')
    ap.add_argument('--deep', default='5,232,66', help='highest hue, saturation, chroma of the shaded core')
    ap.add_argument('--weak', default='80,203', help='chroma,saturation of the rim that must touch the core')
    ap.add_argument('--reach', type=int, default=3, help='width of the rim (px)')
    ap.add_argument('--chroma-shift', type=int, default=0, help='the colour sits this many px too far right')
    ap.add_argument('--roi', default=None, help='X,Y,W,H: look for the cloth only here')
    ap.add_argument('--near', type=float, default=60, help='drop parts farther than this from the main one (px)')
    ap.add_argument('--hands', default=None, help='hands.json of filmhands.py: also keep the hands (keyed_hands.mp4)')
    ap.add_argument('--ignore', action='append', default=[], help='T0,T1,X,Y,W,H: leave this box out in this time')
    ap.add_argument('--overlay', action='store_true')
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    for k in ('hue', 'strong', 'deep', 'weak'):
        setattr(a, k, [float(v) for v in getattr(a, k).split(',')])
    roi = [int(v) for v in a.roi.split(',')] if a.roi else None
    ign = [[float(v) for v in s.split(',')] for s in a.ignore]
    hm = json.load(open(a.hands)) if a.hands else None
    ht = np.array([f['t'] for f in hm['frames']]) if hm else None
    rd = C.VideoReader(a.clip, a.start, a.end)
    W, H = rd.size
    wk = C.VideoWriter(os.path.join(a.out, 'keyed.mp4'), rd.fps, (W, H), crf=14)
    wm = C.VideoWriter(os.path.join(a.out, 'mask.mp4'), rd.fps, (W, H), gray=True, crf=6)
    wh = C.VideoWriter(os.path.join(a.out, 'keyed_hands.mp4'), rd.fps, (W, H), crf=14) if hm is not None else None
    wo = C.VideoWriter(os.path.join(a.out, 'overlay.mp4'), rd.fps, (W, H), crf=17) if a.overlay else None
    masks, ts = [], []
    for idx, t, f in rd:
        sub, ox, oy = f, 0, 0
        if roi:
            ox, oy = roi[0], roi[1]
            sub = f[oy:oy + roi[3], ox:ox + roi[2]]
        hs = hands_at(hm, ht, t) if hm else []
        solid = [dict(landmarks=L) for L, _ in hs if L is not None]
        hd = C.hands_mask(f.shape, solid, 0.8)[oy:oy + sub.shape[0], ox:ox + sub.shape[1]] if solid else None
        m, al = chroma_key(sub, a, hd)
        M, AL = np.zeros((H, W), np.uint8), np.zeros((H, W), np.float32)
        M[oy:oy + m.shape[0], ox:ox + m.shape[1]] = m
        AL[oy:oy + m.shape[0], ox:ox + m.shape[1]] = al
        whole = M.copy()
        for t0, t1, x, y, w, h in ign:
            if t0 <= t <= t1:
                M[int(y):int(y + h), int(x):int(x + w)] = 0
                AL[int(y):int(y + h), int(x):int(x + w)] = 0
        # spill: the soft edge takes the colour of the cloth just inside, not of the room behind it
        inner = cv2.erode(M, np.ones((3, 3), np.uint8)).astype(np.float32)
        fg = f.astype(np.float32)
        num = cv2.blur(fg * inner[:, :, None], (9, 9))
        den = cv2.blur(inner, (9, 9))[:, :, None]
        edge = ((AL > 0) & (inner == 0))[:, :, None]
        fg = np.where(edge & (den > 0.02), num / np.maximum(den, 1e-3), fg)
        out = AL[:, :, None] * fg + (1 - AL[:, :, None]) * GREEN
        wk.write(np.clip(out, 0, 255).astype(np.uint8))
        g = M * 255
        if hm is not None:
            hh = (skin_mask(f, hs, M) > 0) | (whole > M)  # what --ignore took off the cloth is skin
            ha = cv2.GaussianBlur(hh.astype(np.float32), (5, 5), 0) * (1 - AL)
            out2 = AL[:, :, None] * fg + ha[:, :, None] * f + (1 - AL - ha)[:, :, None] * GREEN
            wh.write(np.clip(out2, 0, 255).astype(np.uint8))
            g = np.where(hh, 128, g).astype(np.uint8)
        wm.write(g)
        if wo:
            o = f.copy()
            cs, _ = cv2.findContours(M, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
            cv2.drawContours(o, cs, -1, (255, 255, 0), 1)
            C.put_text(o, f'{t:.2f}', (6, 22), 0.6)
            wo.write(o)
        masks.append(np.packbits(M))
        ts.append(round(t, 4))
    for w in (wk, wm, wh, wo):
        if w:
            w.close()
    np.savez_compressed(os.path.join(a.out, 'mask.npz'), masks=np.array(masks), t=np.array(ts), size=np.array([W, H]))
    area = [int(np.unpackbits(m, count=W * H).sum()) for m in masks]
    with open(os.path.join(a.out, 'key.json'), 'w') as fo:
        json.dump(dict(clip=os.path.abspath(a.clip), fps=rd.fps, size=[W, H], hue=a.hue, strong=a.strong, deep=a.deep, weak=a.weak,
                       reach=a.reach, chroma_shift=a.chroma_shift, roi=roi,
                       ignore=ign, t=ts, area=area), fo)
    print(f'{len(ts)} frames keyed, cloth in {np.mean(np.array(area) > 60) * 100:.1f}% of them, area median {np.median(area):.0f} px -> {a.out}')


if __name__ == '__main__':
    main()
