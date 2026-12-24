#!/usr/bin/env python3
"""Split a keyed fukusa clip into its fold phases and print the phase times (tools/cv/README.md).

  python tools/cv/fold_phases.py DESCRIPTORS.json [--out phases.json] [--phases draw,pinch,...,wipe]
         [--templates FILE] [--truth truth.json] [--plot phases.png]
  python tools/cv/fold_phases.py DESCRIPTORS.json --truth truth.json --learn templates.json   (fit templates)

The phases come in a known order (cvcommon.PHASES: draw from the obi, pinch, lift to the vertical diagonal / hanging
triangle, sail fold, palm up + half fold, 一, つ, pad on the palms, wipes). The clip is cut into exactly that sequence by
dynamic programming over all boundary placements, minimising
  sum over frames of the phase template's cost (how far the frame's normalised descriptors - cloth area, diagonal angle,
  aspect, solidity, the distance and height difference between the hands, speed - lie from what the phase looks like)
  + lam * the spread of the descriptors inside each phase (so boundaries fall where the descriptors change),
with a minimum duration per phase. Drop phases the clip does not show with --phases (e.g. a clip that starts with the
cloth already in the hands: --phases pinch,triangle,sail,half,ichi,tsu,pad).
Templates: tools/cv/templates_default.json (fitted on our lesson's own render with --learn, from one camera: in front
of the host, a little to her right); a phase missing from the file falls back to a broad built-in prior. What a phase
looks like depends on the viewpoint, so for a filmed clip fit templates on OUR render from the camera fitted to that
clip (fit_camera.py, render_ours.js, fukusa_key.py, then --learn) and pass them with --templates; compare.py does
exactly that by itself.
--truth: a render's truth.json (our fold clock) or a phases.json; prints the boundary errors and frame agreement.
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

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_TEMPLATES = os.path.join(HERE, 'templates_default.json')
# weight of each feature in the template cost (cvcommon.FEATURES order); triangle/rectangle fill are left to the
# change term, they depend on the viewpoint
WEIGHTS = dict(area=1.5, diag=1.2, tri=0.0, rect=0.0, logasp=0.6, solid=0.6, hands=0.8, handsdy=0.5, height=0.3, speed=0.4)
SIGMA_FLOOR = dict(area=0.12, diag=0.15, tri=0.1, rect=0.1, logasp=0.25, solid=0.1, hands=0.35, handsdy=0.4, height=0.25,
                   speed=0.3)
# broad priors (used for a phase with no fitted template): what the user's sequence implies
PRIOR = {
    'draw': dict(area=(0.1, 0.15), diag=(0.2, 0.4), logasp=(1.5, 0.8)),
    'pinch': dict(area=(0.25, 0.15), hands=(0.5, 0.5)),
    'triangle': dict(area=(0.7, 0.25), diag=(0.08, 0.15), hands=(1.4, 0.6)),
    'sail': dict(area=(0.7, 0.2), diag=(0.08, 0.15)),
    'half': dict(area=(0.4, 0.15), diag=(0.5, 0.4)),
    'ichi': dict(area=(0.2, 0.1), diag=(0.9, 0.2), hands=(0.5, 0.4)),
    'tsu': dict(area=(0.17, 0.1), diag=(0.85, 0.2), hands=(0.6, 0.4)),
    'pad': dict(area=(0.13, 0.08), logasp=(0.6, 0.3), hands=(0.3, 0.3), speed=(0.15, 0.3)),
    'wipe': dict(area=(0.08, 0.08), speed=(0.8, 0.6)),
}


def load_templates(path):
    T = {}
    if path and os.path.exists(path):
        with open(path) as f:
            T = json.load(f).get('phases', {})
    return T


def template_cost(F, valid, names, phases, templates):
    """N x K matrix: cost of each frame under each phase's template (robust, clipped squared z-scores)."""
    N, K = F.shape[0], len(phases)
    out = np.zeros((N, K))
    for k, ph in enumerate(phases):
        tp = templates.get(ph)
        for j, nm in enumerate(names):
            w = WEIGHTS.get(nm, 0)
            if not w:
                continue
            if tp and nm in tp:
                mu, sd = tp[nm]
            elif ph in PRIOR and nm in PRIOR[ph]:
                mu, sd = PRIOR[ph][nm]
            else:
                continue
            sd = max(sd, SIGMA_FLOOR.get(nm, 0.1))
            z2 = np.minimum(((F[:, j] - mu) / sd) ** 2, 9.0)
            wv = np.where(valid[:, j], w, 0.3 * w)
            out[:, k] += wv * z2
    return out


def segment(feat, phases, templates, lam=0.3, min_dur=0.25, max_n=2400):
    """Optimal ordered segmentation. Returns a list of (start_index, end_index) per phase (inclusive) in feat's frames."""
    t, F, valid = feat['t'], feat['F'], feat['valid']
    names = feat['names']
    N = len(t)
    stride = max(1, int(math.ceil(N / max_n)))
    idx = np.arange(0, N, stride)
    Fs, Vs, ts = F[idx], valid[idx], t[idx]
    n, K = len(idx), len(phases)
    fps = 1.0 / max(1e-6, np.median(np.diff(ts))) if n > 1 else 30.0
    mlen = max(1, int(round(min_dur * fps)))
    if n < K * mlen:
        mlen = max(1, n // K)
    cost = template_cost(Fs, Vs, names, phases, templates)
    cum = np.vstack([np.zeros((1, K)), np.cumsum(cost, 0)])
    # spread term: z-scored features, piecewise-constant residual from cumulative sums
    used = [j for j, nm in enumerate(names) if nm in ('area', 'diag', 'logasp', 'solid', 'tri', 'rect', 'hands')]
    Z = Fs[:, used]
    Z = (Z - Z.mean(0)) / np.maximum(Z.std(0), 1e-6)
    S1 = np.vstack([np.zeros((1, Z.shape[1])), np.cumsum(Z, 0)])
    S2 = np.vstack([np.zeros((1, Z.shape[1])), np.cumsum(Z ** 2, 0)])
    INF = 1e18
    D = np.full((K, n), INF)
    B = np.zeros((K, n), np.int64)
    for k in range(K):
        for e in range(n):
            s = np.arange(0, e - mlen + 2)  # segment [s, e]
            if k == 0:
                s = s[:1]  # the first phase starts at frame 0
            if not len(s):
                continue
            L = (e + 1 - s).astype(np.float64)
            sse = ((S2[e + 1] - S2[s]) - (S1[e + 1] - S1[s]) ** 2 / L[:, None]).sum(1)
            c = cum[e + 1, k] - cum[s, k] + lam * sse
            if k > 0:
                prev = np.where(s >= 1, D[k - 1, np.maximum(s - 1, 0)], INF)
                c = c + prev
            j = int(np.argmin(c))
            D[k, e] = c[j]
            B[k, e] = s[j]
    # trace back from the last frame
    segs = []
    e = n - 1
    for k in range(K - 1, -1, -1):
        s = int(B[k, e])
        segs.append((s, e))
        e = s - 1
    segs.reverse()
    # back to full-rate indices
    full = []
    for k, (s, e) in enumerate(segs):
        s_full = idx[s]
        e_full = idx[segs[k + 1][0]] - 1 if k + 1 < K else N - 1
        full.append((int(s_full), int(e_full)))
    fit = [float(cost[s:e + 1, k].mean()) for k, (s, e) in enumerate(segs)]
    return full, fit, float(D[K - 1, n - 1])


def expand(phases, templates, sub):
    """Each phase becomes `sub` consecutive sub-states (its beginning, middle and end look different: the cloth opens
    while it is lifted, closes while it is folded). A sub-state without its own template uses the phase's."""
    names, tps = [], {}
    for ph in phases:
        for q in range(sub):
            nm = f'{ph}#{q}'
            names.append(nm)
            tp = templates.get(nm) or templates.get(ph)
            if tp:
                tps[nm] = tp
            elif ph in PRIOR:
                tps[nm] = {k: list(v) for k, v in PRIOR[ph].items()}
    return names, tps


def phases_from(doc, phases=None, templates=None, lam=0.1, min_dur=0.25, smooth=5, sub=3):
    phases = phases or list(C.PHASE_NAMES)
    templates = load_templates(DEFAULT_TEMPLATES) if templates is None else templates
    feat = C.features(doc, smooth)
    names, tps = expand(phases, templates, sub)
    segs_s, fit_s, total = segment(feat, names, tps, lam, min_dur / sub)
    segs, fit = [], []
    for k in range(len(phases)):
        part = segs_s[k * sub:(k + 1) * sub]
        segs.append((part[0][0], part[-1][1]))
        L = [b - a + 1 for a, b in part]
        fit.append(float(np.average(fit_s[k * sub:(k + 1) * sub], weights=L)))
    t = feat['t']
    dt = float(np.median(np.diff(t))) if len(t) > 1 else 1 / 30
    out = []
    for ph, (s, e), f in zip(phases, segs, fit):
        t0 = float(t[s]) - (dt / 2 if s > 0 else 0)
        t1 = float(t[e]) + (dt / 2 if e < len(t) - 1 else 0)
        means = {nm: round(float(feat['F'][s:e + 1, j].mean()), 3) for j, nm in enumerate(feat['names'])}
        out.append(dict(name=ph, start=round(t0, 3), end=round(t1, 3), duration=round(t1 - t0, 3), first=int(s), last=int(e),
                        fit=round(f, 2), means=means))
    return dict(tool='fold_phases.py', phases=out, order=phases, lam=lam, min_dur=min_dur, sub=sub, total_cost=round(total, 1),
                ref_area=feat['ref_area'], size=feat['size'])


def truth_phases(path, t_of_frames=None):
    """Phase intervals of a truth file: a render's truth.json (our fold clock) or a phases.json."""
    with open(path) as f:
        T = json.load(f)
    if 'phases' in T:
        return [(p['name'], p['start'], p['end']) for p in T['phases']]
    fr = T['frames']
    labs = [C.CLOCK_TO_PHASE.get(f['stageName'], f['stageName']) for f in fr]
    times = [f['t'] for f in fr]
    dt = 1.0 / T.get('fps', 30)
    out = []
    for i, lb in enumerate(labs):
        if not out or out[-1][0] != lb:
            out.append([lb, times[i] - (dt / 2 if i else 0), times[i]])
        out[-1][2] = times[i] + dt / 2
    return [tuple(o) for o in out]


def score_against(res, truth):
    """Boundary errors (s) between detected and true phases with the same names, and the share of time labelled alike."""
    tb = {n: (a, b) for n, a, b in truth}
    rows = []
    for p in res['phases']:
        if p['name'] in tb:
            a, b = tb[p['name']]
            rows.append(dict(name=p['name'], start_err=round(p['start'] - a, 3), end_err=round(p['end'] - b, 3),
                             true=[round(a, 3), round(b, 3)], found=[p['start'], p['end']]))
    lo = max(min(a for _, a, _ in truth), res['phases'][0]['start'])
    hi = min(max(b for _, _, b in truth), res['phases'][-1]['end'])
    grid = np.arange(lo, hi, 0.01)
    lab = lambda segs, x: next((n for n, a, b in segs if a <= x < b), None)
    found = [(p['name'], p['start'], p['end']) for p in res['phases']]
    agree = float(np.mean([lab(found, x) == lab(truth, x) for x in grid])) if len(grid) else 0.0
    errs = [abs(r['start_err']) for r in rows[1:]]
    return dict(rows=rows, agreement=round(agree, 4), mean_boundary_err=round(float(np.mean(errs)), 3) if errs else None,
                max_boundary_err=round(float(np.max(errs)), 3) if errs else None)


def fit_templates(pairs, phases=None, sub=3):
    """Templates (mean, spread of every feature) per phase and per sub-state, pooled over (descriptors document, truth)
    pairs; truth is a path (truth.json / phases.json) or a list of (name, start, end)."""
    phases = phases or list(C.PHASE_NAMES)
    rows, durs = {}, {}
    for doc, truth in pairs:
        feat = C.features(doc)
        for name, a, b in (truth_phases(truth) if isinstance(truth, str) else truth):
            if name not in phases:
                continue
            sel = (feat['t'] >= a) & (feat['t'] < b)
            if sel.sum() < 3:
                continue
            rows.setdefault(name, []).append(feat['F'][sel])
            durs.setdefault(name, []).append(b - a)
            for q in range(sub):
                qa, qb = a + (b - a) * q / sub, a + (b - a) * (q + 1) / sub
                sq = (feat['t'] >= qa) & (feat['t'] < qb)
                if sq.sum() >= 2:
                    rows.setdefault(f'{name}#{q}', []).append(feat['F'][sq])
    names = list(C.FEATURES)
    T = {}
    for key, chunks in rows.items():
        X = np.vstack(chunks)
        T[key] = {nm: [round(float(X[:, j].mean()), 4), round(float(X[:, j].std()), 4)] for j, nm in enumerate(names)}
        if key in durs:
            T[key]['duration'] = round(float(np.mean(durs[key])), 3)
    return T


def learn(pairs, path, phases=None, sub=3):
    """Fit templates on (descriptors, truth) pairs and write them to a file (--learn)."""
    T = fit_templates(pairs, phases, sub)
    sources = [doc['meta'].get('video') for doc, _ in pairs]
    with open(path, 'w') as f:
        json.dump(dict(tool='fold_phases.py --learn', sources=sources, features=list(C.FEATURES), sub=sub, phases=T), f,
                  indent=1)
    print(f'templates for {len(T)} phases and sub-states from {len(pairs)} clip(s) -> {path}')


PHASE_COLOURS = [(180, 119, 31), (14, 127, 255), (44, 160, 44), (40, 39, 214), (189, 103, 148), (75, 86, 140),
                 (194, 119, 227), (127, 127, 127), (34, 189, 188)]


def plot(doc, res, path, truth=None):
    feat = C.features(doc)
    t, F = feat['t'], feat['F']
    W, H = 1400, 620
    img = np.full((H, W, 3), 255, np.uint8)
    x0, x1 = 70, W - 20
    tx = lambda x: int(x0 + (x - t[0]) / max(1e-6, t[-1] - t[0]) * (x1 - x0))
    names = res['order']
    col = {n: PHASE_COLOURS[C.PHASE_NAMES.index(n) % len(PHASE_COLOURS)] if n in C.PHASE_NAMES else (0, 0, 0)
           for n in names}

    def band(y0, y1, segs, label):
        for n, a, b in segs:
            c = col.get(n, (200, 200, 200))
            cv2.rectangle(img, (tx(a), y0), (tx(b), y1), tuple(int(v * 0.5 + 127) for v in c), -1)
            cv2.putText(img, n, (tx(a) + 3, y1 - 6), cv2.FONT_HERSHEY_SIMPLEX, 0.42, (0, 0, 0), 1, cv2.LINE_AA)
        cv2.putText(img, label, (4, y1 - 6), cv2.FONT_HERSHEY_SIMPLEX, 0.42, (0, 0, 0), 1, cv2.LINE_AA)

    band(10, 40, [(p['name'], p['start'], p['end']) for p in res['phases']], 'found')
    if truth:
        band(44, 74, truth, 'truth')
    show = [('area', 0, 1.2, (40, 39, 214)), ('diag', 0, 1, (180, 119, 31)), ('logasp', 0, 2.5, (44, 160, 44)),
            ('solid', 0.3, 1, (14, 127, 255)), ('hands', 0, 2.5, (189, 103, 148)), ('speed', 0, 2.5, (127, 127, 127))]
    y_top, y_bot = 90, H - 30
    rh = (y_bot - y_top) / len(show)
    for r, (nm, lo, hi, c) in enumerate(show):
        j = feat['names'].index(nm)
        ya, yb = int(y_top + r * rh + 4), int(y_top + (r + 1) * rh - 4)
        cv2.line(img, (x0, yb), (x1, yb), (220, 220, 220), 1)
        v = np.clip((F[:, j] - lo) / (hi - lo), 0, 1)
        pts = np.stack([[tx(x) for x in t], (yb - v * (yb - ya)).astype(int)], 1).astype(np.int32)
        cv2.polylines(img, [pts], False, c, 2, cv2.LINE_AA)
        cv2.putText(img, nm, (4, (ya + yb) // 2), cv2.FONT_HERSHEY_SIMPLEX, 0.45, c, 1, cv2.LINE_AA)
    for p in res['phases']:
        cv2.line(img, (tx(p['start']), 40), (tx(p['start']), y_bot), (120, 120, 120), 1)
    for s in range(int(math.ceil(t[0])), int(t[-1]) + 1):
        cv2.line(img, (tx(s), y_bot), (tx(s), y_bot + 5), (0, 0, 0), 1)
        if s % 2 == 0:
            cv2.putText(img, str(s), (tx(s) - 8, y_bot + 20), cv2.FONT_HERSHEY_SIMPLEX, 0.42, (0, 0, 0), 1, cv2.LINE_AA)
    cv2.imwrite(path, img)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('descriptors', nargs='+', help='one descriptors.json (several with --learn)')
    ap.add_argument('--out', default=None, help='phases.json (default: next to the descriptors)')
    ap.add_argument('--phases', default=None, help='comma list, in order (default: all nine)')
    ap.add_argument('--templates', default=DEFAULT_TEMPLATES)
    ap.add_argument('--lam', type=float, default=0.1, help='weight of the within-phase spread (change detection)')
    ap.add_argument('--min-dur', type=float, default=0.25, help='shortest phase, seconds')
    ap.add_argument('--smooth', type=int, default=5, help='median filter length on the descriptors, frames')
    ap.add_argument('--sub', type=int, default=3, help='sub-states per phase')
    ap.add_argument('--truth', default=None, nargs='+', help='truth.json or phases.json (one per descriptors with --learn)')
    ap.add_argument('--plot', default=None)
    ap.add_argument('--learn', default=None, help='write templates fitted on --truth to this file instead')
    a = ap.parse_args()
    doc = C.load_desc(a.descriptors[0])
    phases = a.phases.split(',') if a.phases else None
    if a.learn:
        if not a.truth:
            raise SystemExit('--learn needs --truth')
        if len(a.truth) != len(a.descriptors):
            raise SystemExit('--learn needs one --truth per descriptors file')
        learn([(C.load_desc(d), t) for d, t in zip(a.descriptors, a.truth)], a.learn, phases, a.sub)
        return
    res = phases_from(doc, phases, load_templates(a.templates), a.lam, a.min_dur, a.smooth, a.sub)
    truth = truth_phases(a.truth[0]) if a.truth else None
    if truth:
        res['truth_check'] = score_against(res, truth)
    out = a.out or os.path.join(os.path.dirname(os.path.abspath(a.descriptors[0])), 'phases.json')
    with open(out, 'w') as f:
        json.dump(res, f, indent=1)
    print(f"{'phase':<9} {'start':>7} {'end':>7} {'dur':>6} {'fit':>6}" + ('   true start  err' if truth else ''))
    tb = {n: (x, y) for n, x, y in truth} if truth else {}
    for p in res['phases']:
        line = f"{p['name']:<9} {p['start']:7.2f} {p['end']:7.2f} {p['duration']:6.2f} {p['fit']:6.2f}"
        if p['name'] in tb:
            line += f"   {tb[p['name']][0]:9.2f} {p['start'] - tb[p['name']][0]:+6.2f}"
        print(line)
    if truth:
        tc = res['truth_check']
        print(f"agreement with truth: {tc['agreement'] * 100:.1f}% of the time; boundary error mean "
              f"{tc['mean_boundary_err']} s, max {tc['max_boundary_err']} s")
    if a.plot:
        plot(doc, res, a.plot, truth)
    print('->', out)


if __name__ == '__main__':
    main()
