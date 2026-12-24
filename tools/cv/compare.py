#!/usr/bin/env python3
"""Compare a filmed fukusa folding (theirs) with ours, phase by phase (tools/cv/README.md).

  python tools/cv/compare.py THEIRS/descriptors.json OURS/descriptors.json --out DIR
         [--ours-truth truth.json | --ours-phases phases.json] [--theirs-phases phases.json]
         [--align-by mapped|detected|given] [--phases draw,pinch,...] [--theirs-span S,E] [--templates ours|default|FILE]
         [--no-video]

Both inputs come from fukusa_key.py (keyed the same way). Phases: ours from the render's truth.json (our fold clock,
exact) when given, else detected (fold_phases.py); theirs detected independently AND mapped from ours through a global
DTW alignment of the two descriptor sequences (or read from --theirs-phases, e.g. times marked by hand). Ours is cut to
the span of the phases compared (--phases); cut theirs to the same part of the folding with --theirs-span (seconds on
its own clock) or by keying only that window. The independent detection of theirs uses templates fitted on OUR clip
(the same viewpoint, once the camera is fitted) when our phases are known, else the default templates.
Per phase: DTW on the normalised descriptors aligns the frames; along that path the report gives the duration ratio
(ours / theirs, and the tempo), the silhouette IoU after a similarity alignment (scale, rotation, translation) per frame
pair ('shape') and under one similarity transform for the whole clip ('fixed view': where the cloth is, not only its
shape), the diagonal-angle error (after removing the clip's in-plane rotation), and the hand-to-cloth relations (each
hand's fingertips and palm against the cloth edge and centroid, in cloth sizes; which hand is higher; the distance
between the hands). Writes summary.txt (the table), summary.json, phases.csv, warp.png (the time map) and
sidebyside.mp4 (theirs | ours | the two aligned silhouettes: theirs magenta, ours green, overlap white).
"""
import argparse
import csv
import json
import math
import os
import sys

import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cvcommon as C  # noqa: E402
import fold_phases as FP  # noqa: E402

DTW_FEATURES = dict(area=2.0, diag=1.5, logasp=1.0, solid=1.0, tri=0.5, rect=0.5, hands=1.0, handsdy=0.7, height=0.7)


# ------------------------------------------------------------------------------------------------------------- DTW
def dtw(A, B, band=None, pen=0.0):
    """Symmetric DTW (steps (1,1) weighted 2, (1,0) and (0,1) weighted 1) on row vectors; optional Sakoe-Chiba band as a
    fraction of the longer sequence; pen is added to every step off the diagonal. Returns the path [(i, j)] and the
    normalised cost."""
    n, m = len(A), len(B)
    if n == 0 or m == 0:
        return [], float('inf')
    cost = np.sqrt(((A[:, None, :] - B[None, :, :]) ** 2).sum(-1)).tolist()
    INF = float('inf')
    w = int(max(n, m) * band) if band else max(n, m)
    D = [[INF] * m for _ in range(n)]
    for i in range(n):
        ci, Di = cost[i], D[i]
        Dp = D[i - 1] if i else None
        jc = i * m / n
        lo, hi = max(0, int(jc - w)), min(m, int(jc + w) + 1)
        for j in range(lo, hi):
            c = ci[j]
            if i == 0 and j == 0:
                Di[j] = c
                continue
            best = INF
            if i and j:
                v = Dp[j - 1] + 2 * c
                best = v if v < best else best
            if i:
                v = Dp[j] + c + pen
                best = v if v < best else best
            if j:
                v = Di[j - 1] + c + pen
                best = v if v < best else best
            Di[j] = best
    i, j = n - 1, m - 1
    path = [(i, j)]
    while i or j:
        c = cost[i][j]
        cands = []  # (cost through this predecessor, diagonal first on a tie, i, j)
        if i and j:
            cands.append((D[i - 1][j - 1] + 2 * c, 0, i - 1, j - 1))
        if i:
            cands.append((D[i - 1][j] + c + pen, 1, i - 1, j))
        if j:
            cands.append((D[i][j - 1] + c + pen, 1, i, j - 1))
        _, _, i, j = min(cands)
        path.append((i, j))
    path.reverse()
    return path, D[n - 1][m - 1] / (n + m)


def align(A, B, band=None, slope=0.09):
    """Frame alignment of A (theirs) and B (ours). A is first resampled to B's length, so the diagonal means 'the same
    share of the way through' whatever the two tempi; every step off it then costs slope x the median frame distance.
    Where the descriptors say nothing (the cloth held still) the path therefore keeps an even tempo instead of sliding
    about, and a real change of tempo still wins easily where the cloth changes. Returns the path as (i, j) pairs in
    A's and B's own frame indices, with every frame of A in it, and the normalised cost."""
    n, m = len(A), len(B)
    if n == 0 or m == 0:
        return [], float('inf')
    if n != m:
        x = np.linspace(0, n - 1, m)
        A2 = np.stack([np.interp(x, np.arange(n), A[:, c]) for c in range(A.shape[1])], 1)
    else:
        A2 = A
    step = max(1, (len(A2) * m) // 20000)
    med = float(np.median(np.sqrt(((A2[::step, None, :] - B[None, ::step, :]) ** 2).sum(-1))))
    p2, cost = dtw(A2, B, band, slope * med)
    k = (n - 1) / (m - 1) if m > 1 else 0.0
    have = {}
    for i2, j in p2:
        have.setdefault(int(round(i2 * k)), set()).add(j)
    ii = sorted(have)
    jj = [float(np.mean(sorted(have[i]))) for i in ii]
    for i in range(n):
        if i not in have:
            have[i] = {int(round(float(np.interp(i, ii, jj))))}
    return sorted((i, j) for i, js in have.items() for j in js), cost


def dtw_matrix(featT, featO):
    """The two sequences as weighted, jointly z-scored feature rows (plus the area and diagonal rates of change)."""
    names = featT['names']
    cols = [names.index(k) for k in DTW_FEATURES]
    w = np.array(list(DTW_FEATURES.values()))
    XT, XO = featT['F'][:, cols], featO['F'][:, cols]
    allx = np.vstack([XT, XO])
    mu, sd = allx.mean(0), np.maximum(allx.std(0), 1e-6)
    ZT, ZO = (XT - mu) / sd * w, (XO - mu) / sd * w

    def rate(f, z):
        t = f['t']
        dt = np.gradient(t) if len(t) > 1 else np.ones_like(t)
        out = []
        for k in ('area', 'diag'):
            j = names.index(k)
            out.append(C.median_filter(np.gradient(f['F'][:, j]) / np.maximum(dt, 1e-6), 5))
        return np.stack(out, 1)

    RT, RO = rate(featT, ZT), rate(featO, ZO)
    rr = np.vstack([RT, RO])
    rs = np.maximum(rr.std(0), 1e-6)
    return np.hstack([ZT, RT / rs * 0.7]), np.hstack([ZO, RO / rs * 0.7])


# -------------------------------------------------------------------------------------------- masks and alignment
def load_masks(doc, base, max_side=320):
    path = os.path.join(base, doc['meta']['outputs']['mask'])
    W, H = doc['meta']['size']
    k = min(1.0, max_side / max(W, H))
    size = (int(round(W * k)), int(round(H * k)))
    ms = C.read_masks(path, size)
    return [(m == 255).astype(np.uint8) for m in ms], k


def fit_to(m, shape):
    """A mask scaled uniformly to fit inside shape (h, w) and centred: a different aspect ratio is padded, never
    stretched (the similarity alignment takes care of scale and position, not of a stretch)."""
    h, w = m.shape[:2]
    k = min(shape[0] / h, shape[1] / w)
    nw, nh = max(1, int(round(w * k))), max(1, int(round(h * k)))
    r = cv2.resize(m, (nw, nh), interpolation=cv2.INTER_NEAREST)
    out = np.zeros(shape[:2], m.dtype)
    y0, x0 = (shape[0] - nh) // 2, (shape[1] - nw) // 2
    out[y0:y0 + nh, x0:x0 + nw] = r
    return out


def _moments(m):
    mo = cv2.moments(m, binaryImage=True)
    if mo['m00'] < 5:
        return None
    return np.array([mo['m10'] / mo['m00'], mo['m01'] / mo['m00']]), mo['m00']


def iou(a, b):
    u = np.count_nonzero(a | b)
    return np.count_nonzero(a & b) / u if u else 1.0


def warp_sim(m, s, th, src_c, dst_c, shape):
    """Scale by s and rotate by th (degrees, counter-clockwise on screen) about src_c, then move src_c to dst_c."""
    M = cv2.getRotationMatrix2D((float(src_c[0]), float(src_c[1])), th, s)
    M[:, 2] += np.array(dst_c) - np.array(src_c)
    return cv2.warpAffine(m, M, (shape[1], shape[0]), flags=cv2.INTER_NEAREST)


def best_similarity(mt, mo, rot0=0.0):
    """Similarity transform of ours (mo) onto theirs (mt) maximising IoU: centroids matched, scale from the areas,
    rotation and scale refined on a small grid. Returns (iou, s, th, ours_centroid, theirs_centroid)."""
    a, b = _moments(mt), _moments(mo)
    if a is None or b is None:
        return 0.0, 1.0, 0.0, None, None
    (ct, at), (co, ao) = a, b
    s0 = math.sqrt(at / ao)
    best = (-1, s0, rot0)
    for th in np.arange(-24, 25, 6) + rot0:
        for s in (0.92 * s0, s0, 1.08 * s0):
            v = iou(mt > 0, warp_sim(mo, s, th, co, ct, mt.shape) > 0)
            if v > best[0]:
                best = (v, s, th)
    v0, s1, th1 = best
    for th in (th1 - 3, th1, th1 + 3):
        for s in (0.97 * s1, s1, 1.03 * s1):
            v = iou(mt > 0, warp_sim(mo, s, th, co, ct, mt.shape) > 0)
            if v > best[0]:
                best = (v, s, th)
    return best[0], best[1], best[2], co, ct


# --------------------------------------------------------------------------------------------------------- phases
def phase_list(res):
    return [(p['name'], p['start'], p['end']) for p in res['phases']]


def idx_range(t, a, b):
    sel = np.nonzero((t >= a - 1e-6) & (t < b - 1e-6))[0]
    return (int(sel[0]), int(sel[-1])) if len(sel) else None


def map_phases(path, tT, tO, ours_phases):
    """Theirs' phase times implied by ours' through a frame alignment path (theirs index i <-> ours index j)."""
    P = np.array(path)
    out = []
    for name, a, b in ours_phases:
        ja = int(np.searchsorted(tO, a - 1e-6))
        jb = int(np.searchsorted(tO, b - 1e-6))
        ia = P[P[:, 1] >= ja][:, 0].min() if (P[:, 1] >= ja).any() else len(tT)
        ib = P[P[:, 1] >= jb][:, 0].min() if (P[:, 1] >= jb).any() else len(tT)
        dt = float(np.median(np.diff(tT))) if len(tT) > 1 else 1 / 30
        ta = float(tT[ia]) - dt / 2 if ia < len(tT) else float(tT[-1]) + dt / 2
        tb = float(tT[ib]) - dt / 2 if ib < len(tT) else float(tT[-1]) + dt / 2
        if ia == 0:
            ta = float(tT[0])
        out.append((name, round(ta, 3), round(tb, 3)))
    return out


# ------------------------------------------------------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('theirs')
    ap.add_argument('ours')
    ap.add_argument('--out', required=True)
    ap.add_argument('--ours-truth', default=None, help="our render's truth.json: exact phases from our fold clock")
    ap.add_argument('--ours-phases', default=None)
    ap.add_argument('--theirs-phases', default=None, help='phases.json for theirs (e.g. marked by hand)')
    ap.add_argument('--align-by', choices=['mapped', 'detected', 'given'], default=None)
    ap.add_argument('--phases', default=None, help='phase names, in order (default: all nine)')
    ap.add_argument('--band', type=float, default=0.35, help='global DTW band, fraction of the longer clip')
    ap.add_argument('--pairs', type=int, default=40, help='frame pairs per phase for the silhouette measures')
    ap.add_argument('--no-video', action='store_true')
    ap.add_argument('--tempo-flag', type=float, default=0.15, help='flag phases whose tempo differs by more than this')
    ap.add_argument('--min-diff', type=float, default=0.3,
                    help='... and whose duration differs from an even tempo by at least this many seconds')
    ap.add_argument('--theirs-span', default=None, help='S,E: use only this part of theirs (seconds on its own clock)')
    ap.add_argument('--templates', default=None,
                    help="phase templates for the independent detection of theirs: 'ours' (fitted on our clip: the same "
                         "viewpoint; the default when our phases are known), 'default', or a templates file")
    ap.add_argument('--slope', type=float, default=0.09,
                    help='cost of a step off an even tempo in the alignment, as a share of the median frame distance')
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    dT, dO = C.load_desc(a.theirs), C.load_desc(a.ours)
    baseT, baseO = os.path.dirname(os.path.abspath(a.theirs)), os.path.dirname(os.path.abspath(a.ours))
    order = a.phases.split(',') if a.phases else list(C.PHASE_NAMES)
    offT = offO = 0  # first frame used of each clip
    if a.theirs_span:
        s0, s1 = [float(v) for v in a.theirs_span.split(',')]
        keep = [k for k, f in enumerate(dT['frames']) if s0 - 1e-6 <= f['t'] <= s1 + 1e-6]
        if not keep:
            raise SystemExit(f'--theirs-span {a.theirs_span}: no frame of theirs lies in it')
        offT = keep[0]
        dT = dict(dT, frames=dT['frames'][keep[0]:keep[-1] + 1])
    tO = np.array([f['t'] for f in dO['frames']], np.float64)

    # ---- phases
    if a.ours_truth:
        ours_ph = [p for p in FP.truth_phases(a.ours_truth) if p[0] in order]
        ours_src = 'truth'
    elif a.ours_phases:
        ours_ph = [p for p in phase_list(json.load(open(a.ours_phases))) if p[0] in order]
        ours_src = 'given'
    else:
        ours_ph = phase_list(FP.phases_from(dO, order))
        ours_src = 'detected'
    # clip our phases to our clip, then cut our clip to the span of the phases compared
    ours_ph = [(n, max(x, tO[0]), min(y, tO[-1] + 1e-3)) for n, x, y in ours_ph if y > tO[0] and x < tO[-1]]
    if not ours_ph:
        raise SystemExit('none of the phases lies in our clip')
    inside = np.nonzero((tO >= ours_ph[0][1] - 1e-6) & (tO < ours_ph[-1][2] - 1e-6))[0]
    offO = int(inside[0])
    dO = dict(dO, frames=dO['frames'][offO:int(inside[-1]) + 1])
    fT, fO = C.features(dT), C.features(dO)
    tT, tO = fT['t'], fO['t']
    names = [n for n, _, _ in ours_ph]
    tpl_src = a.templates or ('ours' if ours_src != 'detected' else 'default')
    templates = (FP.fit_templates([(dO, ours_ph)], names) if tpl_src == 'ours' else
                 None if tpl_src == 'default' else FP.load_templates(tpl_src))
    theirs_det = phase_list(FP.phases_from(dT, names, templates))
    ZT, ZO = dtw_matrix(fT, fO)
    gpath, gcost = align(ZT, ZO, a.band, a.slope)
    theirs_map = map_phases(gpath, tT, tO, ours_ph)
    theirs_given = [p for p in phase_list(json.load(open(a.theirs_phases))) if p[0] in order] if a.theirs_phases else None
    align_by = a.align_by or ('given' if theirs_given else 'mapped' if ours_src == 'truth' else 'detected')
    theirs_ph = {'given': theirs_given, 'mapped': theirs_map, 'detected': theirs_det}[align_by]
    if theirs_ph is None:
        raise SystemExit('--align-by given needs --theirs-phases')

    # ---- masks
    mT, kT = load_masks(dT, baseT)
    mO, kO = load_masks(dO, baseO)
    mT, mO = mT[offT:offT + len(dT['frames'])], mO[offO:offO + len(dO['frames'])]
    shape = mT[0].shape
    if mO[0].shape != shape:
        mO = [fit_to(m, shape) for m in mO]

    # ---- per phase
    rows, full_path = [], []
    pairs_all = []
    for (name, oa, ob), (_, ta, tb) in zip(ours_ph, theirs_ph):
        ro, rt = idx_range(tO, oa, ob), idx_range(tT, ta, tb)
        if ro is None or rt is None:
            rows.append(dict(phase=name, missing=True))
            continue
        p, c = align(ZT[rt[0]:rt[1] + 1], ZO[ro[0]:ro[1] + 1], None, a.slope)
        p = [(i + rt[0], j + ro[0]) for i, j in p]
        full_path += p
        sel = p if len(p) <= a.pairs else [p[int(round(k))] for k in np.linspace(0, len(p) - 1, a.pairs)]
        pairs_all += [(name, i, j) for i, j in sel]
        rows.append(dict(phase=name, theirs=[round(ta, 3), round(tb, 3)], ours=[round(oa, 3), round(ob, 3)],
                         theirs_dur=round(tb - ta, 3), ours_dur=round(ob - oa, 3),
                         ratio=round((ob - oa) / max(1e-6, tb - ta), 3), dtw_cost=round(c, 3), pairs=sel))
    # per-pair similarity, then one transform for the whole clip
    per = {}
    for name, i, j in pairs_all:
        if (i, j) not in per:
            per[(i, j)] = best_similarity(mT[i], mO[j])
    good = [v for v in per.values() if v[3] is not None and v[0] > 0.3]
    if good:
        gs = float(np.median([v[1] for v in good]))
        gth = float(np.median([v[2] for v in good]))
        # translation: theirs centroid minus ours centroid after the global scale/rotation about the frame centre
        cen = np.array([shape[1] / 2, shape[0] / 2])
        R = cv2.getRotationMatrix2D((float(cen[0]), float(cen[1])), gth, gs)
        offs = [np.array(v[4]) - (R[:, :2] @ np.array(v[3]) + R[:, 2]) for v in good]
        gt = np.median(np.array(offs), 0)
        G = R.copy()
        G[:, 2] += gt
    else:
        gs, gth, G = 1.0, 0.0, np.array([[1.0, 0, 0], [0, 1.0, 0]])
    fixed = {}
    for (i, j) in per:
        w = cv2.warpAffine(mO[j], G, (shape[1], shape[0]), flags=cv2.INTER_NEAREST)
        fixed[(i, j)] = iou(mT[i] > 0, w > 0)

    def frame(doc, k):
        return doc['frames'][k]

    sizeT, sizeO = fT['size'], fO['size']
    for r in rows:
        if r.get('missing'):
            continue
        sel = r.pop('pairs')
        sh = [per[(i, j)][0] for i, j in sel]
        fx = [fixed[(i, j)] for i, j in sel]
        dang, rel = [], {'L': [], 'R': []}
        higher, hd = [], []
        for i, j in sel:
            cT, cO = frame(dT, i)['cloth'], frame(dO, j)['cloth']
            if cT.get('present') and cO.get('present'):
                d = (cT['diagonal']['angle'] - (cO['diagonal']['angle'] - gth))
                d = (d + 90) % 180 - 90
                dang.append(abs(d))
            RT, RO = frame(dT, i).get('relations', {}), frame(dO, j).get('relations', {})
            for k in ('L', 'R'):
                if k in RT and k in RO:
                    e = [abs(RT[k][q] / sizeT - RO[k][q] / sizeO) for q in ('index', 'thumb', 'palm')]
                    th = math.radians(-gth)
                    ox, oy = RO[k]['rel']
                    orx, ory = ox * math.cos(th) - oy * math.sin(th), ox * math.sin(th) + oy * math.cos(th)
                    e.append(math.hypot(RT[k]['rel'][0] / sizeT - orx / sizeO, RT[k]['rel'][1] / sizeT - ory / sizeO))
                    rel[k].append(e)
            if 'dy' in RT and 'dy' in RO:
                higher.append(float(np.sign(RT['dy']) == np.sign(RO['dy'])))
                hd.append(RO['wrists'] / sizeO / max(1e-6, RT['wrists'] / sizeT))
        r['iou_shape'] = round(float(np.mean(sh)), 3) if sh else None
        r['iou_fixed'] = round(float(np.mean(fx)), 3) if fx else None
        r['diag_err'] = round(float(np.mean(dang)), 1) if dang else None
        for k in ('L', 'R'):
            if rel[k]:
                m = np.mean(np.array(rel[k]), 0)
                r[f'hand_{k}'] = dict(index=round(float(m[0]), 3), thumb=round(float(m[1]), 3), palm=round(float(m[2]), 3),
                                      position=round(float(m[3]), 3))
        r['same_hand_higher'] = round(float(np.mean(higher)), 2) if higher else None
        r['hands_dist_ratio'] = round(float(np.median(hd)), 2) if hd else None
    valid = [r for r in rows if not r.get('missing')]
    tot_T = sum(r['theirs_dur'] for r in valid)
    tot_O = sum(r['ours_dur'] for r in valid)
    tempo = tot_O / max(1e-6, tot_T)
    for r in valid:
        r['tempo_vs_overall'] = round(r['ratio'] / tempo, 3)
        r['flag'] = ('ours slower' if r['tempo_vs_overall'] > 1 + a.tempo_flag else
                     'ours faster' if r['tempo_vs_overall'] < 1 - a.tempo_flag else '')
        if abs(r['ours_dur'] - r['theirs_dur'] * tempo) < a.min_diff:
            r['flag'] = ''  # a short phase: the difference is within what a boundary can be off by
    # how far the independent detection of theirs puts each phase's start from the one used (a measure of doubt)
    det = {n: x for n, x, _ in theirs_det}
    for r in valid:
        r['detected_start_diff'] = round(det[r['phase']] - r['theirs'][0], 3) if r['phase'] in det else None
    # agreement of theirs' independent detection with the mapped phases
    agree = FP.score_against(dict(phases=[dict(name=n, start=x, end=y) for n, x, y in theirs_det]), theirs_map)

    summary = dict(tool='compare.py', theirs=os.path.abspath(a.theirs), ours=os.path.abspath(a.ours), ours_phases_from=ours_src,
                   theirs_phases_aligned_by=align_by, templates=tpl_src, overall_ratio=round(tempo, 3),
                   global_dtw_cost=round(gcost, 3), theirs_span=[round(float(tT[0]), 3), round(float(tT[-1]), 3)],
                   ours_span=[round(float(tO[0]), 3), round(float(tO[-1]), 3)],
                   view=dict(scale=round(gs, 3), rotation_deg=round(gth, 2)),
                   mean_iou_shape=round(float(np.mean([r['iou_shape'] for r in valid if r['iou_shape'] is not None])), 3) if valid else None,
                   mean_iou_fixed=round(float(np.mean([r['iou_fixed'] for r in valid if r['iou_fixed'] is not None])), 3) if valid else None,
                   theirs_detected=theirs_det, theirs_mapped=theirs_map, ours_phases=ours_ph,
                   detected_vs_mapped=dict(agreement=agree['agreement'], mean_boundary_err=agree['mean_boundary_err']),
                   phases=rows)
    with open(os.path.join(a.out, 'summary.json'), 'w') as f:
        json.dump(summary, f, indent=1)
    # table
    lines = [f"theirs: {a.theirs}", f"ours:   {a.ours}",
             f"ours' phases: {ours_src}; theirs' phases for alignment: {align_by}; overall duration ratio ours/theirs "
             f"{tempo:.3f}; view: scale {gs:.3f}, rotation {gth:+.1f} deg",
             f"theirs {tT[0]:.2f}-{tT[-1]:.2f} s ({len(tT)} frames), ours {tO[0]:.2f}-{tO[-1]:.2f} s ({len(tO)} frames)",
             f"theirs detected (templates: {tpl_src}) vs mapped from ours: {agree['agreement'] * 100:.1f}% agreement, mean "
             f"boundary difference {agree['mean_boundary_err']} s", '',
             f"{'phase':<9} {'theirs':>15} {'ours':>15} {'dur T':>6} {'dur O':>6} {'ratio':>6} {'tempo':>6} {'det':>6} "
             f"{'IoU sh':>6} {'IoU fx':>6} {'diag°':>6} {'L pos':>6} {'R pos':>6} {'higher':>6}  flag"]
    for r in rows:
        if r.get('missing'):
            lines.append(f"{r['phase']:<9} (not found in one of the clips)")
            continue
        f2 = lambda v, fmt='{:6.2f}': (fmt.format(v) if v is not None else '     -')
        lines.append(f"{r['phase']:<9} {r['theirs'][0]:7.2f}-{r['theirs'][1]:<7.2f} {r['ours'][0]:7.2f}-{r['ours'][1]:<7.2f} "
                     f"{r['theirs_dur']:6.2f} {r['ours_dur']:6.2f} {r['ratio']:6.2f} {r['tempo_vs_overall']:6.2f} "
                     f"{f2(r['detected_start_diff'], '{:+6.2f}')} "
                     f"{f2(r['iou_shape'])} {f2(r['iou_fixed'])} {f2(r['diag_err'], '{:6.1f}')} "
                     f"{f2(r.get('hand_L', {}).get('position'))} {f2(r.get('hand_R', {}).get('position'))} "
                     f"{f2(r['same_hand_higher'])}  {r['flag']}")
    lines.append('')
    lines.append(f"mean IoU (shape) {summary['mean_iou_shape']}, mean IoU (fixed view) {summary['mean_iou_fixed']}")
    lines.append('ratio = our duration / theirs; tempo = ratio / overall ratio (1 = same relative speed); det = where the '
                 "independent detection puts the phase's start in theirs, minus the start used (seconds: how sure the "
                 'boundary is); IoU sh = silhouette IoU after a similarity alignment per frame pair; IoU fx = under one '
                 'transform for the whole clip; diag° = mean diagonal-angle error; L/R pos = palm position relative to the '
                 'cloth centroid, difference in cloth sizes; higher = share of frames where the same hand is the higher '
                 f'one; flag = tempo off by more than {a.tempo_flag * 100:.0f}% and by at least {a.min_diff} s')
    txt = '\n'.join(lines)
    with open(os.path.join(a.out, 'summary.txt'), 'w') as f:
        f.write(txt + '\n')
    print(txt)
    with open(os.path.join(a.out, 'phases.csv'), 'w', newline='') as f:
        cols = ['phase', 'theirs_start', 'theirs_end', 'ours_start', 'ours_end', 'theirs_dur', 'ours_dur', 'ratio',
                'tempo_vs_overall', 'detected_start_diff', 'iou_shape', 'iou_fixed', 'diag_err', 'same_hand_higher',
                'hands_dist_ratio', 'flag']
        w = csv.writer(f)
        w.writerow(cols)
        for r in valid:
            w.writerow([r['phase'], *r['theirs'], *r['ours'], r['theirs_dur'], r['ours_dur'], r['ratio'], r['tempo_vs_overall'],
                        r['detected_start_diff'], r['iou_shape'], r['iou_fixed'], r['diag_err'], r['same_hand_higher'],
                        r['hands_dist_ratio'], r['flag']])
    # ---- warp plot
    plot_warp(os.path.join(a.out, 'warp.png'), tT, tO, gpath, full_path, theirs_ph, ours_ph)
    # ---- side-by-side
    if not a.no_video:
        sidebyside(os.path.join(a.out, 'sidebyside.mp4'), dT, dO, baseT, baseO, full_path, mT, mO, G, rows, theirs_ph, per,
                   offT, offO)
    print('->', a.out)


def plot_warp(path, tT, tO, gpath, ppath, theirs_ph, ours_ph):
    W, H, m = 720, 560, 60
    img = np.full((H, W, 3), 255, np.uint8)
    t0, t1 = tT[0], tT[-1]
    o0, o1 = tO[0], tO[-1]
    X = lambda t: int(m + (t - t0) / max(1e-6, t1 - t0) * (W - 2 * m))
    Y = lambda t: int(H - m - (t - o0) / max(1e-6, o1 - o0) * (H - 2 * m))
    for (n, a, b), (_, c, d) in zip(theirs_ph, ours_ph):
        cv2.rectangle(img, (X(a), Y(c)), (X(b), Y(d)), (235, 235, 235), -1)
        cv2.putText(img, n, (X(a) + 2, Y(c) - 4), cv2.FONT_HERSHEY_SIMPLEX, 0.38, (90, 90, 90), 1, cv2.LINE_AA)
    cv2.line(img, (X(t0), Y(o0)), (X(t1), Y(o1)), (200, 200, 200), 1)
    for pth, col in ((gpath, (180, 180, 255)), (ppath, (40, 40, 200))):
        if pth:
            pts = np.array([[X(tT[i]), Y(tO[j])] for i, j in pth], np.int32)
            cv2.polylines(img, [pts], False, col, 2, cv2.LINE_AA)
    cv2.rectangle(img, (m, m), (W - m, H - m), (0, 0, 0), 1)
    cv2.putText(img, 'theirs time (s)', (W // 2 - 50, H - 20), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 0, 0), 1, cv2.LINE_AA)
    cv2.putText(img, 'ours (s)', (6, m - 20), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 0, 0), 1, cv2.LINE_AA)
    for s in range(int(math.ceil(t0)), int(t1) + 1, 2):
        cv2.putText(img, str(s), (X(s) - 6, H - m + 16), cv2.FONT_HERSHEY_SIMPLEX, 0.38, (0, 0, 0), 1, cv2.LINE_AA)
    for s in range(int(math.ceil(o0)), int(o1) + 1, 2):
        cv2.putText(img, str(s), (m - 28, Y(s) + 4), cv2.FONT_HERSHEY_SIMPLEX, 0.38, (0, 0, 0), 1, cv2.LINE_AA)
    cv2.putText(img, 'light: global DTW   dark: per-phase DTW', (m, m - 6), cv2.FONT_HERSHEY_SIMPLEX, 0.42, (0, 0, 0), 1,
                cv2.LINE_AA)
    cv2.imwrite(path, img)


def sidebyside(path, dT, dO, baseT, baseO, full_path, mT, mO, G, rows, theirs_ph, per, offT=0, offO=0):
    vT = os.path.join(baseT, dT['meta']['outputs']['keyed'])
    vO = os.path.join(baseO, dO['meta']['outputs']['keyed'])
    capT, capO = cv2.VideoCapture(vT), cv2.VideoCapture(vO)
    framesO = []
    while True:
        ok, f = capO.read()
        if not ok:
            break
        framesO.append(cv2.resize(f, (int(f.shape[1] * 360 / f.shape[0]), 360)))
    framesO = framesO[offO:offO + len(dO['frames'])]
    for _ in range(offT):
        capT.read()
    match = {}
    for i, j in full_path:
        match.setdefault(i, []).append(j)
    fps = dT['meta']['fps']
    tT = [f['t'] for f in dT['frames']]
    tO = [f['t'] for f in dO['frames']]
    sh = mT[0].shape
    writer = None
    i = 0
    phase_at = lambda t: next((n for n, a, b in theirs_ph if a <= t < b), '')
    while i < len(tT):
        ok, f = capT.read()
        if not ok:
            break
        ft = cv2.resize(f, (int(f.shape[1] * 360 / f.shape[0]), 360))
        js = match.get(i)
        if js:
            j = int(np.median(js))
            fo = framesO[min(j, len(framesO) - 1)].copy()
            w = cv2.warpAffine(mO[j], G, (sh[1], sh[0]), flags=cv2.INTER_NEAREST)
            a, b = mT[i] > 0, w > 0
            ov = np.zeros((sh[0], sh[1], 3), np.uint8)
            ov[a & ~b] = (255, 0, 255)
            ov[b & ~a] = (0, 200, 0)
            ov[a & b] = (255, 255, 255)
            ov = cv2.resize(ov, (int(sh[1] * 360 / sh[0]), 360), interpolation=cv2.INTER_NEAREST)
            v = iou(a, b)
            C.put_text(ov, f'fixed-view IoU {v:.2f}', (8, 350), 0.5)
            C.put_text(fo, f'ours t={tO[j]:.2f}', (8, 350), 0.5)
        else:
            fo = np.zeros_like(framesO[0])
            ov = np.zeros((360, int(sh[1] * 360 / sh[0]), 3), np.uint8)
        C.put_text(ft, f'theirs t={tT[i]:.2f}  {phase_at(tT[i])}', (8, 350), 0.5)
        canvas = np.hstack([ft, fo, ov])
        if canvas.shape[1] % 2:
            canvas = canvas[:, :-1]
        if writer is None:
            writer = C.VideoWriter(path, fps, (canvas.shape[1], canvas.shape[0]), crf=20)
        writer.write(canvas)
        i += 1
    if writer:
        writer.close()


if __name__ == '__main__':
    main()
