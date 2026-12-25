#!/usr/bin/env python3
"""Tables of a keyed film clip: the cloth's outline, both hands and elbows over time, and where things move or rest.

  python tools/cv/film_measure.py --clip clip.mp4 --key KEYDIR --hands hands.json --camera camera.json --out DIR
         [--plane-z 0.33] [--diag 0.404] [--stab stab.json] [--descriptors]

Per output frame (tracks.csv, tracks.json): cloth area; outline extremes; the longest straight edge of the outline's hull
(ends, length, angle: 0 = level, 90 = upright); length along the main axis and mean width; both palms and grips (between
thumb and index tip) with their state (seen / bridged / anchor / lost, see filmhands.py); elbows of the body model (guessed
through the sleeves); the motion (mean change of brightness inside cloth and hands between frames 0.1 s apart, in grey
levels).
Metres: a picture gives no depth, so heights and widths are read on one upright plane, --plane-z in front of the stage's
origin, facing the guest. An error of 0.1 m in that depth changes a height of 0.4 m by about 0.03 m and a length by 5%.
Lengths are also given in diagonals of the silk (--diag metres), the unit that needs no scale.
"""
import argparse
import csv
import json
import os
import sys

import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cvcommon as C  # noqa: E402
import film_camera as F  # noqa: E402


def truth_hands(path, cam):
    """render_ours.js's truth.json in the form of filmhands.py's hands.json: our own render needs no detection."""
    cx, cy = cam['crop'][:2]
    px = lambda X: [float(v) for v in F.project(cam, np.array(X, float)).ravel()[:2] - (cx, cy)]
    out = []
    for f in json.load(open(path))['frames']:
        seen = {h['handedness'][0]: h['landmarks'] for h in f['hands']}
        q = f['points']
        out.append(dict(t=f['t'], pose={'el' + s: px(q[s]['elbow']) + [1.0] for s in 'LR'}, points=q,
                        hands={s: dict(state='truth', L=seen[s]) if s in seen else dict(state='truth', palm=px(q[s]['palm'])) for s in 'LR'}))
    return out


def longest_edge(pts, slack=0.035):
    """Longest nearly straight run of the hull (it may bow by `slack` of its length, as a hanging edge does): (p, q, length)."""
    h = cv2.convexHull(pts).reshape(-1, 2).astype(float)
    n = len(h)
    best = (h[0], h[0], 0.0)
    for i in range(n):
        for j in range(1, n):
            k = (i + j) % n
            d = h[k] - h[i]
            L = np.hypot(*d)
            if L <= best[2]:
                continue
            between = h[[(i + m) % n for m in range(1, j)]] if j > 1 else np.zeros((0, 2))
            if len(between) == 0 or np.abs(np.cross(d, between - h[i])).max() / L <= slack * L:
                best = (h[i], h[k], L)
    return best


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--clip', required=True)
    ap.add_argument('--key', required=True)
    ap.add_argument('--hands', help='hands.json of filmhands.py')
    ap.add_argument('--truth', help='instead of --hands: truth.json of render_ours.js (--key: the folder with its mask.mp4)')
    ap.add_argument('--camera', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--plane-z', type=float, default=0.33)
    ap.add_argument('--diag', type=float, default=0.404)
    ap.add_argument('--descriptors', action='store_true', help="also write descriptors.json, compare.py's input")
    ap.add_argument('--stab', default=None, help='stab.json of filmclip.py: adds the source time of every frame')
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    cam = json.load(open(a.camera))
    cx, cy = cam['crop'][:2]
    if a.truth:
        hd = truth_hands(a.truth, cam)
        W, H = cam['crop'][2:]
        ts, masks, mc = [h['t'] for h in hd], [], cv2.VideoCapture(os.path.join(a.key, 'mask.mp4'))
        while mc.isOpened() and len(masks) < len(ts):
            ok, f = mc.read()
            if not ok:
                break
            masks.append(np.packbits(f[..., 1] > 190))
        ts = ts[:len(masks)]
    else:
        d = np.load(os.path.join(a.key, 'mask.npz'))
        masks, ts = d['masks'], d['t']
        W, H = (int(v) for v in d['size'])
        hd = json.load(open(a.hands))['frames']
    ht = np.array([h['t'] for h in hd])
    stab = json.load(open(a.stab))['frames'] if a.stab else None

    def stage(p):
        q = F.on_plane(cam, (p[0] + cx, p[1] + cy), [0, 0, a.plane_z], [0, 0, 1])
        return q[:2]

    def track(side, what):
        v, st = [], []
        for h in hd:
            r = h['hands'][side]
            st.append(r['state'])
            if 'L' in r:
                L = np.array(r['L'])[:, :2]
                v.append(L[[0, 5, 9, 17]].mean(0) if what == 'palm' else (L[4] + L[8]) / 2 if what == 'grip' else L[0])
            else:
                v.append(np.array(r['palm']) if what == 'palm' and 'palm' in r else [np.nan] * 2)
        return np.array(v, float), st

    T = {}
    for s in 'LR':
        for w in ('palm', 'grip', 'wrist'):
            v, st = track(s, w)
            ok = np.isfinite(v[:, 0])
            sm = np.array([[np.median(v[max(0, i - 1):i + 2, k][ok[max(0, i - 1):i + 2]]) if ok[max(0, i - 1):i + 2].any() else np.nan
                            for k in (0, 1)] for i in range(len(v))])
            T[s + w] = sm
            T[s + 'state'] = st
    el = {s: np.array([(h['pose'] or {}).get('el' + s, [np.nan] * 3) for h in hd], float) for s in 'LR'}
    cap = cv2.VideoCapture(a.clip)
    greys, rows, desc = [], [], []
    lag = 3
    for i, t in enumerate(ts):
        ok, f = cap.read()
        if not ok:
            break
        g = cv2.GaussianBlur(cv2.cvtColor(f, cv2.COLOR_BGR2GRAY), (5, 5), 0)
        M = np.unpackbits(masks[i], count=W * H).reshape(H, W)
        j = int(np.argmin(np.abs(ht - t)))
        r = dict(t=round(float(t), 3), src=stab[i]['src'] if stab else None, repeat=bool(i and stab[i]['src'] == stab[i - 1]['src']) if stab else None)  # a frame the film did not have
        near = cv2.dilate(M, np.ones((9, 9), np.uint8))
        for s in 'LR':
            p = T[s + 'palm'][j]
            if np.isfinite(p[0]):
                cv2.circle(near, (int(p[0]), int(p[1])), 34, 1, -1)
        greys.append(g)
        r['motion'] = round(float(np.abs(g.astype(np.int16) - greys[-1 - lag])[near > 0].mean()), 2) if len(greys) > lag and near.any() else None
        greys = greys[-lag - 1:]
        r['area'] = int(M.sum())
        if r['area'] > 60:
            ys, xs = np.where(M > 0)
            pts = np.stack([xs, ys], 1).astype(np.int32)
            cen, axis = pts.mean(0), np.linalg.svd((pts - pts.mean(0))[::3].astype(float), full_matrices=False)[2][0]
            u = (pts - cen) @ axis
            e0, e1 = np.percentile(u, [0.3, 99.7])
            p, q, L = longest_edge(pts)
            if p[1] > q[1]:
                p, q = q, p
            top, bot = pts[ys == ys.min()].mean(0), pts[ys == ys.max()].mean(0)
            sp, sq, st, sb = stage(p), stage(q), stage(top), stage(bot)
            r.update(cx=round(cen[0], 1), cy=round(cen[1], 1), top=[round(float(v), 1) for v in top], bottom=[round(float(v), 1) for v in bot],
                     edge=[[round(float(v), 1) for v in w] for w in (p, q)], edge_px=round(float(L), 1),
                     edge_deg=round(float(np.degrees(np.arctan2(abs(q[1] - p[1]), q[0] - p[0]))), 1),
                     edge_diag=round(float(np.hypot(*(sp - sq))) / a.diag, 3), long_px=round(float(e1 - e0), 1),
                     width_px=round(r['area'] / max(1.0, float(e1 - e0)), 1), top_m=round(float(st[1]), 3), bottom_m=round(float(sb[1]), 3))
        for s in 'LR':
            r[s + '_state'] = T[s + 'state'][j]
            for w in ('palm', 'grip', 'wrist'):
                p = T[s + w][j]
                if np.isfinite(p[0]):
                    r[f'{s}_{w}'] = [round(float(v), 1) for v in p]
                    r[f'{s}_{w}_m'] = [round(float(v), 3) for v in stage(p)]
            if np.isfinite(el[s][j][0]):
                r[s + '_elbow'] = [round(float(v), 2) for v in el[s][j]]
        if 'points' in hd[j]:
            r['points'] = hd[j]['points']
        if 'L_palm_m' in r and 'R_palm_m' in r:
            v = np.subtract(r['R_palm_m'], r['L_palm_m'])
            r['hands_diag'] = round(float(np.hypot(*v)) / a.diag, 3)
            r['hands_dy_diag'] = round(float(v[1]) / a.diag, 3)  # + = right hand higher
        rows.append(r)
        if a.descriptors:
            q = C.describe(M * 255)
            hands = [dict(handedness=dict(L='Left', R='Right')[s], landmarks=h['L']) for s, h in hd[j]['hands'].items() if 'L' in h]
            desc.append(dict(i=i, t=round(float(t), 4), cloth=q, hands=hands, relations=C.hand_relations(M, hands, q)))
    if a.descriptors:
        C.dump_json(os.path.join(a.out, 'descriptors.json'), dict(meta=dict(video=os.path.abspath(a.clip), size=[W, H], fps=cap.get(5),
                    outputs={k: os.path.abspath(os.path.join(a.key, k + '.mp4')) for k in ('keyed', 'mask')}), frames=desc))
    json.dump(dict(plane_z=a.plane_z, diag=a.diag, size=[W, H], frames=rows), open(os.path.join(a.out, 'tracks.json'), 'w'))
    keys = []
    for r in rows:
        keys += [k for k in r if k not in keys and k != 'points']
    with open(os.path.join(a.out, 'tracks.csv'), 'w', newline='') as fo:
        w = csv.writer(fo)
        w.writerow(keys)
        for r in rows:
            w.writerow([' '.join(map(str, np.ravel(r[k]))) if isinstance(r.get(k), list) else r.get(k, '') for k in keys])
    print(f'{len(rows)} frames -> {a.out}/tracks.csv')


if __name__ == '__main__':
    main()
