#!/usr/bin/env python3
"""Hands and elbows of a filmed person, when the hands are small and half hidden by a cloth.

  python tools/cv/filmhands.py detect CLIP --out DIR --start S --end E [--every 2] [--key DIR]   (one part of the clip)
  python tools/cv/filmhands.py join CLIP --out DIR [--anchors anchors.json] [--key DIR]          (all parts together)

detect: MediaPipe's body model finds shoulders, elbows and wrists on the whole picture; its hand model then runs, in still
picture mode, on enlarged crops: round each hand the body model points to, and round both ends of the cloth (--key: the
folder of filmkey.py). Every candidate is kept (candidates_S.json), so the parts of a clip can be done side by side.
join: picks one candidate per hand and frame with a shortest path over time (its handedness, its score, its distance to the
body model's wrist, to the hand-set anchors, and to the pick before it; the price of 'not found' is fixed), then marks each
frame of each hand as 'seen', 'bridged' (a gap of at most --bridge seconds between two sightings, filled along a straight
line), 'anchor' (only the hand-set points say where it is) or 'lost'. Nothing is invented silently: hands.json keeps the
mark. anchors.json: {"L": [[t, x, y], ...], "R": [...]} are palm centres read off the picture by eye;
"refuse": {"L": [[t0, t1], ...]} are times when that hand is hidden and any detection of it is false.
Coordinates are clip pixels; left and right are the person's own.
"""
import argparse
import glob
import json
import os
import sys

import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cvcommon as C  # noqa: E402

MODELS = os.environ.get('CV_MODELS', '/home/user/cv/models')


def load_masks(key):
    d = np.load(os.path.join(key, 'mask.npz'))
    W, H = (int(v) for v in d['size'])
    return d['masks'], W, H


def unpack(m, W, H):
    return np.unpackbits(m, count=W * H).reshape(H, W)


def detect(a):
    import mediapipe as mp
    from mediapipe.tasks import python as mpt
    from mediapipe.tasks.python import vision
    base = lambda n: mpt.BaseOptions(model_asset_path=os.path.join(MODELS, n))
    pose = vision.PoseLandmarker.create_from_options(vision.PoseLandmarkerOptions(
        base_options=base('pose_landmarker_heavy.task'), num_poses=1, min_pose_detection_confidence=0.3))
    hand = vision.HandLandmarker.create_from_options(vision.HandLandmarkerOptions(
        base_options=base('hand_landmarker.task'), num_hands=2, min_hand_detection_confidence=0.15,
        min_hand_presence_confidence=0.15))
    img = lambda f: mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(f[:, :, ::-1]))
    masks = load_masks(a.key)[0] if a.key else None
    rd = C.VideoReader(a.clip, a.start, a.end, step=a.every)
    W, H = rd.size
    recs = []
    for idx, t, f in rd:
        rec = dict(i=idx, t=round(t, 4), pose=None, cands=[])
        r = pose.detect(img(f))
        centres = []
        if r.pose_landmarks:
            P = np.array([[p.x * W, p.y * H, p.visibility] for p in r.pose_landmarks[0]])
            rec['pose'] = {n: [round(float(v), 2) for v in P[k]] for n, k in dict(
                nose=0, shL=11, shR=12, elL=13, elR=14, wrL=15, wrR=16, hipL=23, hipR=24, ixL=19, ixR=20).items()}
            for wr, ix, pk in ((15, 19, 17), (16, 20, 18)):
                centres.append((P[[wr, ix, pk], :2].mean(0), 92))
        if masks is not None and idx < len(masks):
            m = unpack(masks[idx], W, H)
            ys = np.where(m.any(1))[0]
            if len(ys):
                xs = np.where(m.any(0))[0]
                top = [np.where(m[ys[0]:ys[0] + 6].any(0))[0].mean(), ys[0]]
                bot = [np.where(m[ys[-1] - 5:ys[-1] + 1].any(0))[0].mean(), ys[-1]]
                if ys[-1] - ys[0] > 90:
                    centres += [(np.array(top), 80), (np.array(bot) - [0, 20], 80)]
                centres.append((np.array([(xs[0] + xs[-1]) / 2, (ys[0] + ys[-1]) / 2]),
                                int(min(170, max(75, 0.62 * max(xs[-1] - xs[0], ys[-1] - ys[0]))))))
        for c, h in centres:
            x0, y0 = int(np.clip(c[0] - h, 0, W - 2 * h)), int(np.clip(c[1] - h, 0, H - 2 * h))
            cr = cv2.resize(f[y0:y0 + 2 * h, x0:x0 + 2 * h], (480, 480), interpolation=cv2.INTER_CUBIC)
            r = hand.detect(img(cr))
            for hl, hd in zip(r.hand_landmarks, r.handedness):
                rec['cands'].append(dict(s=hd[0].category_name[0], p=round(hd[0].score, 3),
                                         L=[[round(p.x * 2 * h + x0, 2), round(p.y * 2 * h + y0, 2), round(p.z, 4)] for p in hl]))
        recs.append(rec)
    C.dump_json(os.path.join(a.out, f'candidates_{a.start:07.2f}.json'), dict(start=a.start, end=a.end, size=[W, H], frames=recs))
    print(f'{len(recs)} frames, {sum(len(r["cands"]) for r in recs)} candidates')


def palm(L):
    return np.mean([L[k][:2] for k in (0, 5, 9, 17)], axis=0)


def anchor_at(anc, t):
    if not anc:
        return None
    A = np.array(anc, float)
    if t < A[0, 0] - 0.3 or t > A[-1, 0] + 0.3:
        return None
    return np.array([np.interp(t, A[:, 0], A[:, 1]), np.interp(t, A[:, 0], A[:, 2])])


def join(a):
    frames = {}
    for p in sorted(glob.glob(os.path.join(a.out, 'candidates_*.json'))):
        for r in json.load(open(p))['frames']:
            frames[r['i']] = r
    F = [frames[k] for k in sorted(frames)]
    anc = json.load(open(a.anchors)) if a.anchors else {}
    out = [dict(i=r['i'], t=r['t'], pose=r['pose'], hands={}) for r in F]
    for side in 'LR':
        A = anc.get(side)
        refuse = anc.get('refuse', {}).get(side, [])
        opts, costs = [], []
        for r in F:
            an = anchor_at(A, r['t'])
            pw = np.array(r['pose']['wr' + side]) if r['pose'] else None
            po = np.array(r['pose']['wr' + ('R' if side == 'L' else 'L')]) if r['pose'] else None
            O, K = [None], [a.lost]
            for c in r['cands'] if not any(t0 <= r['t'] <= t1 for t0, t1 in refuse) else []:
                L = np.array(c['L'])
                size = np.linalg.norm(L[0, :2] - L[9, :2])
                if not 14 < size < 90:
                    continue
                q = palm(c['L'])
                cost = (0.0 if c['s'] == side else 1.1 * c['p']) + 0.6 * (1 - c['p'])
                if an is not None:
                    d = np.linalg.norm(q - an)
                    if d > a.gate:
                        continue
                    cost += d / a.gate
                elif pw is not None:
                    cost += min(1.5, np.linalg.norm(L[0, :2] - pw[:2]) / 80)
                    if po is not None and np.linalg.norm(L[0, :2] - po[:2]) + 25 < np.linalg.norm(L[0, :2] - pw[:2]):
                        cost += 1.0
                O.append(c)
                K.append(cost)
            opts.append(O)
            costs.append(K)
        # shortest path; 'lost' keeps the last seen place in its state, approximated by a gentle price for the jump
        back, best = [], np.array(costs[0], float)
        for i in range(1, len(F)):
            dt = F[i]['t'] - F[i - 1]['t']
            b, nb = [], []
            for j, c in enumerate(opts[i]):
                tr = []
                for k, p in enumerate(opts[i - 1]):
                    if c is None or p is None:
                        tr.append(best[k] + (0.15 if (c is None) != (p is None) else 0))
                    else:
                        v = np.linalg.norm(palm(c['L']) - palm(p['L'])) / max(dt, 1e-3)
                        tr.append(best[k] + min(2.0, v / 900))
                m = int(np.argmin(tr))
                b.append(m)
                nb.append(tr[m] + costs[i][j])
            back.append(b)
            best = np.array(nb)
        j = int(np.argmin(best))
        pick = [j]
        for b in reversed(back):
            j = b[j]
            pick.append(j)
        pick = pick[::-1]
        seen = [i for i, j in enumerate(pick) if opts[i][j] is not None]
        for i, j in enumerate(pick):
            c = opts[i][j]
            if c is not None:
                out[i]['hands'][side] = dict(state='seen', p=c['p'], label=c['s'], L=c['L'])
        for u, v in zip(seen[:-1], seen[1:]):
            if v - u > 1 and F[v]['t'] - F[u]['t'] <= a.bridge:
                Lu, Lv = np.array(opts[u][pick[u]]['L']), np.array(opts[v][pick[v]]['L'])
                for k in range(u + 1, v):
                    w = (F[k]['t'] - F[u]['t']) / (F[v]['t'] - F[u]['t'])
                    out[k]['hands'][side] = dict(state='bridged', L=np.round(Lu + (Lv - Lu) * w, 2).tolist())
        for i in range(len(F)):
            if side not in out[i]['hands']:
                an = anchor_at(A, F[i]['t'])
                out[i]['hands'][side] = dict(state='anchor', palm=[round(float(v), 1) for v in an]) if an is not None else dict(state='lost')
    C.dump_json(os.path.join(a.out, 'hands.json'), dict(clip=os.path.abspath(a.clip), frames=out, anchors=anc))
    for side in 'LR':
        st = [o['hands'][side]['state'] for o in out]
        print(side, {s: f'{st.count(s) / len(st) * 100:.0f}%' for s in ('seen', 'bridged', 'anchor', 'lost')})


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('mode', choices=['detect', 'join'])
    ap.add_argument('clip')
    ap.add_argument('--out', required=True)
    ap.add_argument('--key', default=None)
    ap.add_argument('--start', type=float, default=0.0)
    ap.add_argument('--end', type=float, default=None)
    ap.add_argument('--every', type=int, default=2)
    ap.add_argument('--anchors', default=None)
    ap.add_argument('--gate', type=float, default=60, help='a candidate farther than this from the anchor is refused (px)')
    ap.add_argument('--lost', type=float, default=1.0, help="price of 'not found' for one frame")
    ap.add_argument('--bridge', type=float, default=0.35, help='longest gap filled between two sightings (s)')
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    (detect if a.mode == 'detect' else join)(a)


if __name__ == '__main__':
    main()
