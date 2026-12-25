#!/usr/bin/env python3
"""A filmed folding against ours with hand-set phases: table of the phases, side-by-side video, contact sheet of key moments.

  python tools/cv/film_compare.py --phases tools/cv/sabaki_phases.json --theirs measure/tracks.json --ours measure_ours/tracks.json
         --theirs-video key/keyed_hands.mp4 --ours-video ours/keyed.mp4 --ours-start 8.5 --out cmp [--roi 0,250,680,560]

For a folding that does not go through our phases (compare.py aligns by our phase list and would force it into them): the
phases file names each part, says whether it is a movement or a hold, and gives both time spans (ours null: we do not have it).
phases.csv: durations, palm heights at the end of each part (diagonals of the silk above that hand's own height on the lap),
the two palms' distance and height difference, the long edge's angle. The side-by-side runs theirs at real speed (long
holds cut to 'show' seconds) and stretches ours to each part; a part we do not have shows our last frame, dimmed.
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


class Track:
    def __init__(self, path):
        d = json.load(open(path))
        self.diag, self.f = d['diag'], d['frames']
        self.t = np.array([r['t'] for r in self.f])

    def lap(self, side, spans):
        v = [r[side + '_palm_m'][1] for r in self.f if side + '_palm_m' in r and any(a <= r['t'] <= b for a, b in spans[side])]
        return float(np.median(v))

    def at(self, t, half=0.12):
        rs = [r for r in self.f if abs(r['t'] - t) <= half]
        med = lambda g: (lambda v: float(np.median(v)) if len(v) else None)([g(r) for r in rs if g(r) is not None])
        o = {k: med(lambda r, k=k: r.get(k)) for k in ('edge_deg', 'edge_diag', 'hands_diag', 'hands_dy_diag', 'long_px', 'width_px', 'area', 'top_m', 'bottom_m')}
        for s in 'LR':
            o[s] = med(lambda r, s=s: r[s + '_palm_m'][1] if s + '_palm_m' in r else None)
            o[s + 'x'] = med(lambda r, s=s: r[s + '_palm_m'][0] if s + '_palm_m' in r else None)
        return o


class Video:
    def __init__(self, path, start, roi):
        self.c, self.start, self.roi, self.i, self.last = cv2.VideoCapture(path), start, roi, -1, None
        self.fps = self.c.get(5)
        self.n = int(self.c.get(7))

    def at(self, t):
        want = min(self.n - 1, max(0, round((t - self.start) * self.fps)))
        if want != self.i:
            if not 0 < want - self.i < 20:
                self.c.set(1, want)
                self.i = want - 1
            while self.i < want:
                ok, f = self.c.read()
                self.i += 1
                if ok:
                    self.last = f
        x, y, w, h = self.roi
        return self.last[y:y + h, x:x + w].copy()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    for n in ('phases', 'theirs', 'ours', 'theirs-video', 'ours-video', 'out'):
        ap.add_argument('--' + n, required=True)
    ap.add_argument('--ours-start', type=float, default=0)
    ap.add_argument('--roi', default='0,250,680,560')
    ap.add_argument('--lap-theirs', default='0.3,1.3', help='span with both hands on the lap: the zero of the heights')
    ap.add_argument('--lap-ours', default='8.5,8.55')
    ap.add_argument('--sheet-scale', type=float, default=0.5)
    ap.add_argument('--no-video', action='store_true')
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    P = json.load(open(a.phases))
    T, U = Track(a.theirs), Track(a.ours)
    span = lambda s: {k: [tuple(float(v) for v in s.split(','))] for k in 'LR'}
    zero = {k: {s: tr.lap(s, span(sp)) for s in 'LR'} for k, tr, sp in (('theirs', T, a.lap_theirs), ('ours', U, a.lap_ours))}
    rel = lambda who, tr, o, s: None if o[s] is None else round((o[s] - zero[who][s]) / tr.diag, 2)
    rows = []
    for p in P['phases']:
        r = dict(name=p['name'], kind=p['kind'])
        for who, tr in (('theirs', T), ('ours', U)):
            sp = p.get(who)
            r[who + '_start'], r[who + '_end'], r[who + '_s'] = (sp[0], sp[1], round(sp[1] - sp[0], 2)) if sp else ('', '', '')
            o = tr.at(sp[1]) if sp else None
            for s, n in (('R', 'right'), ('L', 'left')):
                r[f'{who}_{n}_height'] = rel(who, tr, o, s) if o else ''
            for k in ('hands_diag', 'hands_dy_diag', 'edge_deg'):
                r[f'{who}_{k}'] = (round(o[k], 2) if o[k] is not None else None) if o else ''
        rows.append(r)
    with open(os.path.join(a.out, 'phases.csv'), 'w', newline='') as fo:
        w = csv.DictWriter(fo, rows[0].keys())
        w.writeheader()
        w.writerows(rows)
    tot = {who: {k: round(sum(p[who][1] - p[who][0] for p in P['phases'] if p.get(who) and p['kind'] == k), 2) for k in ('move', 'hold')}
           for who in ('theirs', 'ours')}
    keys = []
    for k in P['keys']:
        keys.append(dict(name=k['name'], **{who: (dict(t=k[who], **{q: (round(v, 3) if v is not None else None) for q, v in tr.at(k[who]).items()},
                                                 right=rel(who, tr, tr.at(k[who]), 'R'), left=rel(who, tr, tr.at(k[who]), 'L')) if k.get(who) is not None else None)
                                            for who, tr in (('theirs', T), ('ours', U))}))
    json.dump(dict(zero_heights_m=zero, seconds=tot, phases=rows, keys=keys), open(os.path.join(a.out, 'compare.json'), 'w'), indent=1)
    print('seconds', tot)
    for r in rows:
        print(f"{r['name'][:52]:52} {r['kind']} | {r['theirs_s']!s:>5} R{r['theirs_right_height']!s:>6} L{r['theirs_left_height']!s:>6} d{r['theirs_hands_diag']!s:>5} a{r['theirs_edge_deg']!s:>6}"
              f" | {r['ours_s']!s:>5} R{r['ours_right_height']!s:>6} L{r['ours_left_height']!s:>6} d{r['ours_hands_diag']!s:>5} a{r['ours_edge_deg']!s:>6}")

    roi = [int(v) for v in a.roi.split(',')]
    vt, vo = Video(a.theirs_video, 0, roi), Video(a.ours_video, a.ours_start, roi)
    sc, tiles = a.sheet_scale, []
    for k in P['keys']:
        x = vt.at(k['theirs'])
        y = vo.at(k['ours']) if k.get('ours') is not None else np.full_like(x, 90)
        x, y = (cv2.resize(v, None, fx=sc, fy=sc, interpolation=cv2.INTER_AREA) for v in (x, y))
        C.put_text(x, f"{k['name']}  {k['theirs']:.1f} s", (6, 20), 0.5)
        C.put_text(y, f"{k.get('ourName', 'ours')}  {k['ours']:.1f} s" if k.get('ours') is not None else 'not in ours', (6, 20), 0.5)
        t = np.vstack([x, y])
        t[:, -2:] = 255
        t[-3:] = 255
        tiles.append(t)
    cols = 7
    while len(tiles) % cols:
        tiles.append(np.full_like(tiles[0], 30))
    cv2.imwrite(os.path.join(a.out, 'key_moments.png'), np.vstack([np.hstack(tiles[i:i + cols]) for i in range(0, len(tiles), cols)]))
    if a.no_video:
        return
    fps, bar = 30, 64
    out = C.VideoWriter(os.path.join(a.out, 'sidebyside.mp4'), fps, (roi[2] * 2, roi[3] + bar), crf=17)
    last = next(p['ours'][0] for p in P['phases'] if p.get('ours'))
    for p in P['phases']:
        t0, t1 = p['theirs']
        full = t1 - t0
        show = min(full, p.get('show', full))
        n = max(1, round(show * fps))
        for i in range(n):
            u = i / n
            x = vt.at(t0 + u * show)
            if p.get('ours'):
                o0, o1 = p['ours']
                to = o0 + u * (o1 - o0)
                y = vo.at(to)
                note = f"ours {to:.2f} s   this part {o1 - o0:.2f} s"
                last = o1
            else:
                y = (vo.at(last) * 0.45).astype(np.uint8)
                note = 'ours: not there'
            f = np.zeros((roi[3] + bar, roi[2] * 2, 3), np.uint8)
            f[bar:, :roi[2]], f[bar:, roi[2]:] = x, y
            f[bar:, roi[2] - 1:roi[2] + 1] = 255
            C.put_text(f, p['name'] + ('  [hold]' if p['kind'] == 'hold' else ''), (10, 24), 0.65)
            C.put_text(f, f"theirs {t0 + u * show:.2f} s   this part {full:.2f} s" + ('  (cut)' if show < full - 1e-6 else ''), (10, 52), 0.55)
            C.put_text(f, note, (roi[2] + 10, 52), 0.55)
            out.write(f)
    out.close()
    print('->', a.out)


if __name__ == '__main__':
    main()
