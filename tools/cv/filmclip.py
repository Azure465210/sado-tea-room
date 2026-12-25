#!/usr/bin/env python3
"""Prepare a real clip (a phone or screen recording) for the other tools: steady picture, even frame times, a crop.

  python tools/cv/filmclip.py VIDEO --out DIR [--crop X,Y,W,H] [--person X,Y,W,H] [--ref T] [--end S] [--fps 29.97]

A screen recording has uneven frame times and a hand-held picture drifts, so positions cannot be compared over time and a
frame number is not a time. This tool
  1. tracks corners of the still background (everything outside --person) from ONE reference frame (--ref, seconds) into
     every frame (Lucas-Kanade from the reference itself, so errors do not add up) and fits a similarity per frame;
  2. warps every frame onto the reference frame, so the room stands still, and cuts out --crop (pixels of the reference);
  3. writes clip.mp4 at an even rate: output frame k shows the source at time k / fps (a missing frame repeats the one
     before it).
Writes clip.mp4 and stab.json: per output frame the source time shown, the similarity (scale, rotation, shift), the number
of points it rests on, its residual, and the parallax: how far the far and the near background disagree with the common
fit (px), which bounds the error left in positions at the person's depth.
"""
import argparse
import os
import sys

import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cvcommon as C  # noqa: E402


def box(s):
    return [int(v) for v in s.split(',')]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('video')
    ap.add_argument('--out', required=True)
    ap.add_argument('--crop', default=None, help='X,Y,W,H of the output in reference-frame pixels (default: everything)')
    ap.add_argument('--person', default=None, help='X,Y,W,H left out of the tracking (the moving person)')
    ap.add_argument('--ref', type=float, default=None, help='time of the reference frame (default: the middle)')
    ap.add_argument('--end', type=float, default=None)
    ap.add_argument('--fps', type=float, default=30000 / 1001)
    ap.add_argument('--split-y', type=int, default=None, help='row that parts far from near background (default: half)')
    ap.add_argument('--crf', type=int, default=12)
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    cap = cv2.VideoCapture(a.video)
    W, H = int(cap.get(3)), int(cap.get(4))
    times = []
    while cap.grab():
        times.append(cap.get(cv2.CAP_PROP_POS_MSEC) / 1000)
    cap.release()
    t0 = times[0]
    times = [t - t0 for t in times]
    end = a.end if a.end is not None else times[-1]
    tref = a.ref if a.ref is not None else end / 2
    iref = int(np.argmin(np.abs(np.array(times) - tref)))
    cap = cv2.VideoCapture(a.video)
    for _ in range(iref + 1):
        cap.grab()
    ref = cv2.cvtColor(cap.retrieve()[1], cv2.COLOR_BGR2GRAY)
    cap.release()
    person = box(a.person) if a.person else None
    split = a.split_y or H // 2
    pts = []
    for lo, hi in ((0, split), (split, H)):
        m = np.zeros((H, W), np.uint8)
        m[lo + 8:hi - 8, 8:W - 8] = 255
        if person:
            x, y, w, h = person
            m[max(0, y):y + h, max(0, x):x + w] = 0
        p = cv2.goodFeaturesToTrack(ref, 260, 0.01, 14, mask=m)
        pts.append(p)
    n_far = len(pts[0])
    p0 = np.vstack(pts).astype(np.float32)
    far = np.arange(len(p0)) < n_far
    weight = np.where(far, 1.0 / n_far, 1.0 / (len(p0) - n_far))
    X, Y, CW, CH = box(a.crop) if a.crop else (0, 0, W, H)
    CW, CH = CW // 2 * 2, CH // 2 * 2
    lk = dict(winSize=(25, 25), maxLevel=4, criteria=(cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 30, 0.01))
    # two passes over the frames, outwards from the reference (each frame starts from its neighbour's result), are the
    # careful way; the drift is small, so one pass in time order with the last good fit as the first guess is enough
    fits, guess = [], np.array([[1, 0, 0], [0, 1, 0]], float)
    cap = cv2.VideoCapture(a.video)
    out = C.VideoWriter(os.path.join(a.out, 'clip.mp4'), a.fps, (CW, CH), crf=a.crf)
    recs, k, last, lastrec = [], 0, None, None
    c = np.array([X + CW / 2, Y + CH / 2])
    for i, t in enumerate(times):
        if t > end + 1e-6:
            break
        ok, f = cap.read()
        if not ok:
            break
        g = cv2.cvtColor(f, cv2.COLOR_BGR2GRAY)
        init = (p0[:, 0] @ guess[:, :2].T + guess[:, 2]).astype(np.float32)[:, None]
        q, s, _ = cv2.calcOpticalFlowPyrLK(ref, g, p0, init.copy(), flags=cv2.OPTFLOW_USE_INITIAL_FLOW, **lk)
        b, s2, _ = cv2.calcOpticalFlowPyrLK(g, ref, q, p0.copy(), flags=cv2.OPTFLOW_USE_INITIAL_FLOW, **lk)
        good = (s[:, 0] == 1) & (s2[:, 0] == 1) & (np.abs(b - p0).max(axis=(1, 2)) < 0.7)
        A, inl = (None, None)
        if good.sum() >= 12:
            A, inl = cv2.estimateAffinePartial2D(p0[good], q[good], ransacReprojThreshold=6.0)
        if A is None:
            A, info = guess, dict(n=0, residual=None, parallax=None)
        else:
            idx = np.where(good)[0][inl[:, 0] == 1]
            # weighted least squares on the inliers: far and near background count the same
            P, Q, w = p0[idx, 0].astype(float), q[idx, 0].astype(float), weight[idx]
            w = w / w.sum()
            mp, mq = (w[:, None] * P).sum(0), (w[:, None] * Q).sum(0)
            z, u = (P - mp) @ [1, 1j], (Q - mq) @ [1, 1j]
            r = (w * np.conj(z) * u).sum() / (w * np.abs(z) ** 2).sum()
            A = np.array([[r.real, -r.imag, 0], [r.imag, r.real, 0]])
            A[:, 2] = mq - A[:, :2] @ mp
            d = Q - (P @ A[:, :2].T + A[:, 2])
            par = [np.median(d[far[idx] == v], axis=0) if (far[idx] == v).sum() > 4 else np.array([np.nan] * 2)
                   for v in (True, False)]
            info = dict(n=int(len(idx)), residual=round(float(np.sqrt((w[:, None] * d ** 2).sum())), 2),
                        parallax=[[round(float(v), 2) for v in p] for p in par])
        guess = A
        st = cv2.warpAffine(f, np.hstack([A[:, :2], (A[:, 2] + A[:, :2] @ [X, Y])[:, None]]), (CW, CH),
                            flags=cv2.INTER_CUBIC | cv2.WARP_INVERSE_MAP, borderMode=cv2.BORDER_REPLICATE)
        sh = A[:, :2] @ c + A[:, 2] - c
        rec = dict(src=round(t, 4), scale=round(float(np.hypot(A[0, 0], A[1, 0])), 5),
                   rot=round(float(np.degrees(np.arctan2(A[1, 0], A[0, 0]))), 3), shift=[round(float(v), 2) for v in sh], **info)
        kk = int(round(t * a.fps))
        while k < kk:  # hold the last frame where the recording skipped one
            out.write(last if last is not None else st)
            recs.append(dict(lastrec or rec, t=round(k / a.fps, 4), held=True))
            k += 1
        if k == kk:
            out.write(st)
            recs.append(dict(rec, t=round(k / a.fps, 4)))
            k += 1
        last, lastrec = st, rec
    out.close()
    C.dump_json(os.path.join(a.out, 'stab.json'), dict(video=os.path.abspath(a.video), fps=a.fps, first_pts=t0, ref=times[iref],
                crop=[X, Y, CW, CH], source_size=[W, H], frames=recs))
    sh = np.array([r['shift'] for r in recs])
    par = np.array([np.subtract(*r['parallax']) if r['parallax'] else [np.nan] * 2 for r in recs])
    held = sum(1 for r in recs if r.get('held'))
    print(f'{len(recs)} frames ({held} repeats), drift x {sh[:, 0].min():.0f}..{sh[:, 0].max():.0f} y {sh[:, 1].min():.0f}..{sh[:, 1].max():.0f} px, '
          f'scale {min(r["scale"] for r in recs):.4f}..{max(r["scale"] for r in recs):.4f}, points min {min(r["n"] for r in recs)}, '
          f'residual median {np.nanmedian([r["residual"] or np.nan for r in recs]):.2f} px, far-near parallax median '
          f'{np.nanmedian(np.hypot(*par.T)):.1f} max {np.nanmax(np.hypot(*par.T)):.1f} px')


if __name__ == '__main__':
    main()
