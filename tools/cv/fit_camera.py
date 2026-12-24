#!/usr/bin/env python3
"""Find the camera from which our render looks most like a filmed clip (for render_ours.js --cam).

  python tools/cv/fit_camera.py THEIRS/descriptors.json --out DIR [--teacher shizue] [--theirs-phases phases.json]
         [--phases pinch,triangle,...]
         [--theta -1.2:1.2:0.2] [--phi 0.85:1.45:0.1] [--r 1.25] [--fov 30] [--target 0,0.42,0.05]
         [--moments triangle:15.7,sail:19.3,ichi:24.1]

For a few moments of our lesson whose cloth shape is distinctive (the hanging triangle, the folded sail, the folded strip)
it takes theirs' frames spread over the same phases (detected by fold_phases.py, or --theirs-phases), renders our
ground-truth cloth masks from a grid of orbit cameras (theta, phi; render_ours.js --views), and scores every camera by
the silhouette IoU after a similarity alignment (scale, rotation and position do not matter, the viewing direction
does). Writes cameras.json (all cameras, best first; 'cam' is the --cam value for render_ours.js) and best.png (theirs
against our best view at each moment).
"""
import argparse
import json
import os
import subprocess
import sys

import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import compare as CMP  # noqa: E402
import cvcommon as C  # noqa: E402
import fold_phases as FP  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))


def frange(spec):
    a, b, s = [float(v) for v in spec.split(':')]
    return [round(v, 4) for v in np.arange(a, b + s / 2, s)]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('theirs')
    ap.add_argument('--out', required=True)
    ap.add_argument('--teacher', default='shizue')
    ap.add_argument('--html', default=None)
    ap.add_argument('--theirs-phases', default=None)
    ap.add_argument('--phases', default=None, help='the phases the clip shows, in order (default: all nine)')
    ap.add_argument('--theta', default='-1.2:1.2:0.2')
    ap.add_argument('--phi', default='0.85:1.45:0.1')
    ap.add_argument('--r', type=float, default=1.25)
    ap.add_argument('--fov', type=float, default=30)
    ap.add_argument('--target', default='0,0.42,0.05')
    ap.add_argument('--moments', default='triangle:15.7,sail:19.3,ichi:24.1')
    ap.add_argument('--frames', type=int, default=12, help="theirs' frames per moment (spread over the phase)")
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    doc = C.load_desc(a.theirs)
    base = os.path.dirname(os.path.abspath(a.theirs))
    moments = [(m.split(':')[0], float(m.split(':')[1])) for m in a.moments.split(',')]
    if a.theirs_phases:
        ph = {p['name']: (p['start'], p['end']) for p in json.load(open(a.theirs_phases))['phases']}
    else:
        ph = {p['name']: (p['start'], p['end'])
              for p in FP.phases_from(doc, a.phases.split(',') if a.phases else None)['phases']}
    masks, k = CMP.load_masks(doc, base, 320)
    t = np.array([f['t'] for f in doc['frames']])
    theirs = {}
    for name, _ in moments:
        if name not in ph:
            continue
        s, e = ph[name]
        idx = np.nonzero((t >= s) & (t < e))[0]  # the best-matching frame of the whole phase: timing does not matter
        if len(idx):
            theirs[name] = [int(i) for i in idx[np.linspace(0, len(idx) - 1, min(a.frames, len(idx))).round().astype(int)]]
    if not theirs:
        raise SystemExit('none of the moments\' phases found in theirs')
    W, H = doc['meta']['size']
    w = 320
    h = int(round(H * w / W / 2) * 2)
    views = [(th, phi) for th in frange(a.theta) for phi in frange(a.phi)]
    spec = ';'.join(f'{th},{phi},{a.r},{a.fov}' for th, phi in views)
    vdir = os.path.join(a.out, 'render')
    cmd = ['node', os.path.join(HERE, 'render_ours.js'), '--out', vdir, '--teacher', a.teacher, '--size', f'{w}x{h}',
           '--views', spec, '--at', ','.join(str(m[1]) for m in moments if m[0] in theirs),
           '--cam', f'0,1,1,{a.target}', '--fov', str(a.fov)]
    if a.html:
        cmd += ['--html', a.html]
    print('rendering', len(views), 'cameras x', len(theirs), 'moments ...')
    subprocess.run(cmd, check=True)
    index = json.load(open(os.path.join(vdir, 'views.json')))
    files = {(f['view'], round(f['t'], 2)): os.path.join(vdir, 'views', f['file']) for f in index['files']}
    shape = masks[0].shape
    scores = []
    for vi, (th, phi) in enumerate(views):
        per, which = {}, {}
        for name, tm in moments:
            if name not in theirs:
                continue
            g = cv2.imread(files[(vi, round(tm, 2))], cv2.IMREAD_GRAYSCALE)
            mo = (cv2.resize(g, (shape[1], shape[0]), interpolation=cv2.INTER_AREA) > 192).astype(np.uint8)
            vals = [CMP.best_similarity(masks[i], mo)[0] for i in theirs[name]]
            per[name] = max(vals)
            which[name] = theirs[name][int(np.argmax(vals))]  # their frame that looks most like ours at this moment
        scores.append(dict(theta=th, phi=phi, r=a.r, fov=a.fov, score=round(float(np.mean(list(per.values()))), 4),
                           per_moment={k_: round(v, 3) for k_, v in per.items()}, theirs_frame=which,
                           cam=f'{th},{phi},{a.r},{a.target}'))
    scores.sort(key=lambda d: -d['score'])
    with open(os.path.join(a.out, 'cameras.json'), 'w') as f:
        json.dump(dict(best=scores[0], cameras=scores, theirs_frames=theirs), f, indent=1)
    # picture: theirs | our best view, per moment
    best_i = views.index((scores[0]['theta'], scores[0]['phi']))
    rows = []
    for name, tm in moments:
        if name not in theirs:
            continue
        g = cv2.imread(files[(best_i, round(tm, 2))], cv2.IMREAD_GRAYSCALE)
        mo = (cv2.resize(g, (shape[1], shape[0]), interpolation=cv2.INTER_AREA) > 192).astype(np.uint8) * 255
        ti = scores[0]['theirs_frame'][name]
        mt = masks[ti] * 255
        row = np.hstack([cv2.cvtColor(mt, cv2.COLOR_GRAY2BGR), cv2.cvtColor(mo, cv2.COLOR_GRAY2BGR)])
        C.put_text(row, f'{name}: theirs at {t[ti]:.2f} s | ours at {tm} s (theta {scores[0]["theta"]}, phi {scores[0]["phi"]}, '
                        f'IoU {scores[0]["per_moment"][name]})', (6, 16), 0.42)
        rows.append(row)
    cv2.imwrite(os.path.join(a.out, 'best.png'), np.vstack(rows))
    print('best cameras:')
    for s in scores[:5]:
        print(f"  theta {s['theta']:+.2f} phi {s['phi']:.2f}  IoU {s['score']:.3f}  {s['per_moment']}  --cam {s['cam']}")
    print('->', a.out)


if __name__ == '__main__':
    main()
