#!/usr/bin/env python3
"""Key the fukusa out of a video: a green-screen video, a mask video and per-frame descriptors (tools/cv/README.md).

  python tools/cv/fukusa_key.py VIDEO --out DIR [--start S --end E] [--hue auto|H1-H2] [--sv S,V] [--keep-hands]
         [--hands mediapipe|json|none] [--hands-json truth.json] [--handedness swap] [--max-width 960] [--overlay]
         [--pick-only] [--auto-seconds 10] [--static auto|on|off] [--cut-threads PX] [--no-grabcut]

Per frame: an HSV key on the fukusa's colour (picked automatically: the most saturated, compact colour cluster close to
the hands over the first seconds, --pick-only shows it; or the hue range given, OpenCV hue units 0-179, a range may wrap,
e.g. 170-8), a soft
membership map smoothed over time, morphological clean-up and component selection, then GrabCut on a band around the
mask edge. Hands come from MediaPipe's hand landmarker (21 landmarks per hand, image pixels, the person's own left and
right), or from a render's truth.json (--hands json: our avatar's stylised hands are not detected by MediaPipe).

Writes into DIR: keyed.mp4 (only the fukusa, and the hands with --keep-hands, on pure green), mask.mp4 (fukusa 255,
hands 128), descriptors.json (meta + one record per frame: cloth shape, hands, hand-to-cloth relations), descriptors.csv
(the scalar columns), and overlay.mp4 with --overlay (the source with the key, the diagonal, corners and hands drawn).
"""
import argparse
import csv
import json
import math
import os
import sys
import time

import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cvcommon as C  # noqa: E402

DEFAULT_MODEL = os.environ.get('CV_HAND_MODEL', '/home/user/cv/models/hand_landmarker.task')


# ------------------------------------------------------------------------------------------------------------- hands
class MediaPipeHands:
    def __init__(self, model, conf=0.35, handedness='keep'):
        import mediapipe as mp
        from mediapipe.tasks import python as mpt
        from mediapipe.tasks.python import vision
        if not os.path.exists(model):
            raise SystemExit(f'hand landmarker model not found at {model} (README: download hand_landmarker.task)')
        self.mp = mp
        opts = vision.HandLandmarkerOptions(base_options=mpt.BaseOptions(model_asset_path=model),
                                            running_mode=vision.RunningMode.VIDEO, num_hands=2,
                                            min_hand_detection_confidence=conf, min_hand_presence_confidence=conf,
                                            min_tracking_confidence=conf)
        self.lm = vision.HandLandmarker.create_from_options(opts)
        self.swap = handedness == 'swap'
        self.last_ts = -1
        self.tracks = []  # [{'xy': wrist, 'votes': {'Left': v, 'Right': v}}]

    def __call__(self, frame, t, idx=None):
        ts = max(self.last_ts + 1, int(round(t * 1000)))
        self.last_ts = ts
        rgb = np.ascontiguousarray(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB))
        res = self.lm.detect_for_video(self.mp.Image(image_format=self.mp.ImageFormat.SRGB, data=rgb), ts)
        h, w = frame.shape[:2]
        hands = []
        for lms, hd in zip(res.hand_landmarks, res.handedness):
            label = hd[0].category_name
            if self.swap:
                label = 'Left' if label == 'Right' else 'Right'
            hands.append(dict(handedness=label, score=round(float(hd[0].score), 3), source='mediapipe',
                              landmarks=[[round(p.x * w, 2), round(p.y * h, 2), round(p.z * w, 2)] for p in lms]))
        return self._stabilise(hands, w)

    def _stabilise(self, hands, w):
        """Carry each hand's label along its track (nearest wrist), voting, so a label does not flip for a frame or two;
        two hands never share a label."""
        new_tracks = []
        for hd in hands:
            xy = np.array(hd['landmarks'][0][:2])
            best, bd = None, 0.15 * w
            for tr in self.tracks:
                d = float(np.linalg.norm(tr['xy'] - xy))
                if d < bd and all(tr is not n['_src'] for n in new_tracks):
                    best, bd = tr, d
            votes = dict(best['votes']) if best else {'Left': 0.0, 'Right': 0.0}
            for k in votes:
                votes[k] *= 0.9
            votes[hd['handedness']] += hd['score']
            new_tracks.append({'xy': xy, 'votes': votes, '_src': best})
            hd['handedness'] = max(votes, key=votes.get)
        if len(hands) == 2 and hands[0]['handedness'] == hands[1]['handedness']:
            m = [t['votes'][hands[0]['handedness']] for t in new_tracks]
            weaker = int(np.argmin(m))
            hands[weaker]['handedness'] = 'Left' if hands[weaker]['handedness'] == 'Right' else 'Right'
        self.tracks = [{'xy': t['xy'], 'votes': t['votes']} for t in new_tracks]
        return hands


class JsonHands:
    """Hand landmarks from a render's truth.json (or another descriptors.json), matched by frame time."""

    def __init__(self, path, size):
        doc = C.load_desc(path)
        src = doc.get('size') or doc.get('meta', {}).get('size')
        self.k = (size[0] / src[0]) if src else 1.0
        # by the video's frame index: 'i' in a render's truth.json, 'frame' in a descriptors.json
        self.frames = {int(f['i'] if 'i' in f else f['frame']): f.get('hands', []) for f in doc['frames']}

    def __call__(self, frame, t, idx=None):
        out = []
        for hd in self.frames.get(int(idx), []):
            out.append(dict(handedness=hd['handedness'], score=hd.get('score', 1.0), source=hd.get('source', 'json'),
                            landmarks=[[p[0] * self.k, p[1] * self.k, (p[2] if len(p) > 2 else 0)] for p in hd['landmarks']]))
        return out


# -------------------------------------------------------------------------------------------------------- colour model
def hue_dist(H, lo, hi):
    """Circular distance (OpenCV hue units) of each hue to the range [lo, hi] (which may wrap past 179)."""
    H = H.astype(np.int16)
    if lo <= hi:
        inside = (H >= lo) & (H <= hi)
        d = np.minimum(np.abs(H - lo), np.abs(H - hi))
        d = np.minimum(d, 180 - d)
    else:
        inside = (H >= lo) | (H <= hi)
        d = np.minimum(np.abs(H - lo), np.abs(H - hi))
        d = np.minimum(d, 180 - d)
    return np.where(inside, 0, d)


def soft_key(hsv, model):
    H, S, V = hsv[..., 0], hsv[..., 1].astype(np.float32), hsv[..., 2].astype(np.float32)
    ph = np.clip(1.0 - hue_dist(H, model['h_lo'], model['h_hi']) / model['h_feather'], 0, 1)
    ps = np.clip((S - (model['s_min'] - 12)) / 24.0, 0, 1)
    pv = np.clip((V - (model['v_min'] - 12)) / 24.0, 0, 1)
    p = ph * ps * pv
    if model.get('exclude_green'):
        g = (np.abs(H.astype(np.int16) - 60) < 12) & (S > 150) & (V > 150)
        p[g] = 0
    return p.astype(np.float32)


def neighbourhood(shape, hands, frac=2.6):
    """Where to look for the cloth: discs round the hands (frac x hand size), or the middle of the frame."""
    h, w = shape[:2]
    m = np.zeros((h, w), np.uint8)
    if hands:
        for hd in hands:
            L = np.array([p[:2] for p in hd['landmarks']])
            size = max(10.0, float(np.linalg.norm(L[C.WRIST] - L[C.MIDDLE_MCP])) * 2.2)
            c = L.mean(0)
            cv2.circle(m, (int(c[0]), int(c[1])), int(size * frac), 255, -1)
    else:
        cv2.rectangle(m, (int(w * 0.2), int(h * 0.1)), (int(w * 0.8), int(h * 0.95)), 255, -1)
    return m


def _green(hsv):
    return (np.abs(hsv[..., 0].astype(np.int16) - 60) < 12) & (hsv[..., 1] > 150) & (hsv[..., 2] > 150)


def _circ_range(h, lo_q=3, hi_q=97):
    """Hue range (OpenCV units) covering the central part of a set of hues, which may straddle red at 0/180."""
    h = h.astype(np.float64)
    ang = h / 180.0 * 2 * np.pi
    mean = math.atan2(np.sin(ang).mean(), np.cos(ang).mean()) / (2 * np.pi) * 180.0
    rel = (h - mean + 90) % 180 - 90
    lo, hi = np.percentile(rel, lo_q), np.percentile(rel, hi_q)
    return int(math.floor(mean + lo)) % 180, int(math.ceil(mean + hi)) % 180, mean % 180


def pick_hue(samples, s_floor=45, v_floor=40, greenscreen=False, k=9, weak=0.55):
    """samples: [(bgr, hsv, neighbourhood mask, hands)]. The fukusa's colour: saturated pixels near the hands are clustered
    (k-means in Lab on a hue-equalised sample, so a dark brown lid and a bright red silk of similar hue fall apart, and a
    small silk next to a large kimono still gets its own cluster); each cluster is scored by its saturation, how much of
    it forms one compact blob, how much of it lies near the hands rather than all over the frame, how often its blob
    touches a hand (it is held; counted with caution when the hands were found in only a few frames), how much its blob
    changes size (the cloth opens and folds; clothes do not), and its share of the hands' neighbourhood. Clusters of the
    same hue touching the winner (the silk's lit and shaded sides) join it, and the hue range is then widened a unit at a
    time, both only while the wider key stays on the cloth. The HSV key is that hue range and the members'
    saturation/value floors."""
    feats, hues = [], []
    labs = []
    for n, (bgr, hsv, nb, _) in enumerate(samples):
        lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB).astype(np.float32)
        lab[..., 0] *= 0.5  # brightness matters less than chroma
        labs.append(lab)
        sel = (nb > 0) & (hsv[..., 1] >= s_floor) & (hsv[..., 2] >= v_floor)
        if greenscreen:
            sel &= ~_green(hsv)
        f = lab[sel]
        if len(f):
            feats.append(f)
            hues.append(hsv[..., 0][sel].astype(np.int64))
    if not feats:
        raise SystemExit('no saturated colour found near the hands: give the fukusa colour with --hue H1-H2')
    X = np.concatenate(feats)
    Hs = np.concatenate(hues)
    rng = np.random.default_rng(0)
    if len(X) > 60000:
        # hue-equalised sample: a small silk next to a large kimono still gets clusters of its own
        cnt = np.bincount(Hs // 5, minlength=36).astype(np.float64)
        pr = 1.0 / np.maximum(cnt[Hs // 5], 1) ** 0.8
        X = X[rng.choice(len(X), 60000, replace=False, p=pr / pr.sum())]
    k = min(k, max(2, len(X) // 50))
    crit = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 30, 0.5)
    cv2.setRNGSeed(0)
    _, _, centres = cv2.kmeans(X, k, None, crit, 3, cv2.KMEANS_PP_CENTERS)
    # every sample pixel's cluster (unsaturated pixels: none)
    assign = []
    for (bgr, hsv, nb, _), lab in zip(samples, labs):
        d = ((lab[:, :, None, :] - centres[None, None, :, :]) ** 2).sum(-1)
        a = np.argmin(d, -1).astype(np.int16)
        ok = (hsv[..., 1] >= s_floor) & (hsv[..., 2] >= v_floor)
        if greenscreen:
            ok &= ~_green(hsv)
        a[~ok] = -1
        assign.append(a)
    stats = []
    k1 = np.ones((3, 3), np.uint8)
    diag = math.hypot(*samples[0][0].shape[:2])
    for c in range(k):
        sat, comp, near, share, touch, cents, sizes = [], [], [], [], [], [], []
        for (bgr, hsv, nb, hands), a in zip(samples, assign):
            m8 = cv2.morphologyEx((a == c).astype(np.uint8), cv2.MORPH_OPEN, k1)
            tot = int(m8.sum())
            if tot < 50:
                continue
            n, lab_, st, cen = cv2.connectedComponentsWithStats(m8)
            big = 1 + int(np.argmax(st[1:, cv2.CC_STAT_AREA]))
            blob = (lab_ == big).astype(np.uint8)
            cnts, _ = cv2.findContours(blob, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            hull = cv2.contourArea(cv2.convexHull(np.vstack(cnts)))
            comp.append(st[big, cv2.CC_STAT_AREA] / tot * min(1.0, st[big, cv2.CC_STAT_AREA] / max(1.0, hull)))
            inside = (m8 > 0) & (nb > 0)
            near.append(inside.sum() / tot)
            share.append(inside.sum() / max(1, int((nb > 0).sum())))
            sat.append(float(hsv[..., 1][m8 > 0].mean()) / 255.0)
            cents.append(cen[big])
            sizes.append(float(st[big, cv2.CC_STAT_AREA]))
            if hands:
                # held: the silk's blob reaches a hand (within about half a hand) in most frames; an obi or a scarf
                # near the hands rarely does, and never moves with them
                dt = cv2.distanceTransform(1 - blob, cv2.DIST_L2, 3)
                hit = False
                for hd in hands:
                    L = np.array([p[:2] for p in hd['landmarks']])
                    size = max(6.0, float(np.linalg.norm(L[C.WRIST] - L[C.MIDDLE_MCP])))
                    xs = np.clip(L[:, 0].round().astype(int), 0, blob.shape[1] - 1)
                    ys = np.clip(L[:, 1].round().astype(int), 0, blob.shape[0] - 1)
                    hit |= bool(dt[ys, xs].min() < 0.6 * size)
                touch.append(float(hit))
        if not comp:
            stats.append(None)
            continue
        motion = float(np.linalg.norm(np.std(np.array(cents), 0))) / diag if len(cents) > 2 else 0.0
        # held: shrunk towards 'unknown' (0.5) when few frames show a hand, so one stray detection decides nothing
        tch = float((np.sum(touch) + 0.5 * 3) / (len(touch) + 3))
        # the cloth opens and folds: its blob changes size from frame to frame far more than clothes or utensils do
        change = float(np.std(sizes) / max(1.0, np.mean(sizes))) if len(sizes) > 2 else 0.0
        # compactness counts twice: a kimono or sleeve near the hands is large but broken up; the silk is one blob
        score = float(math.sqrt(np.mean(sat)) * np.mean(comp) ** 2 * np.mean(near) * (0.1 + tch) * np.mean(share) ** 0.1
                      * (0.6 + 0.4 * min(1.0, change / 0.3)))
        stats.append(dict(cluster=c, score=round(score, 5), sat=round(float(np.mean(sat)), 3), change=round(change, 3),
                          compact=round(float(np.mean(comp)), 3), near=round(float(np.mean(near)), 3),
                          share=round(float(np.mean(share)), 4), touch=round(tch, 3), motion=round(motion, 4)))
    ranked = sorted([s_ for s_ in stats if s_], key=lambda d: -d['score'])
    if not ranked:
        raise SystemExit('no compact saturated colour found near the hands: give the fukusa colour with --hue H1-H2')
    best = ranked[0]['cluster']
    # the winner's pixels; a same-hue cluster whose pixels mostly touch the winner's blob (the silk's lit or shaded side)
    # joins it, unless the wider key then also picks up something elsewhere in the picture
    def pix(c):
        H, S, V = [], [], []
        for (bgr, hsv, nb, _), a in zip(samples, assign):
            m = a == c
            H.append(hsv[..., 0][m]), S.append(hsv[..., 1][m]), V.append(hsv[..., 2][m])
        return np.concatenate(H), np.concatenate(S), np.concatenate(V)
    Hb, Sb, Vb = pix(best)
    _, _, hmean = _circ_range(Hb)

    def build(members):
        H = np.concatenate([pix(c)[0] for c in members])
        S = np.concatenate([pix(c)[1] for c in members])
        V = np.concatenate([pix(c)[2] for c in members])
        lo, hi, _ = _circ_range(H, 2, 98)
        return dict(h_lo=lo, h_hi=hi, h_feather=5.0, s_min=int(max(s_floor - 10, np.percentile(S, 2) - 10)),
                    v_min=int(max(v_floor - 10, np.percentile(V, 2) - 15)), exclude_green=greenscreen)

    def keyed(model):
        # as the key will run: the strong key plus what the weak one adds where it touches it (hysteresis)
        wk = dict(model, s_min=int(model['s_min'] * weak), v_min=int(model['v_min'] * weak))
        return [cv2.morphologyEx((hysteresis(soft_key(hsv, model) > 0.5, soft_key(hsv, wk) > 0.5) > 0).astype(np.uint8),
                                 cv2.MORPH_OPEN, k1) for bgr, hsv, nb, _ in samples]

    def main_blobs(model):
        out = []
        for kk in keyed(model):
            n, lab_, st, _ = cv2.connectedComponentsWithStats(kk)
            out.append(lab_ == 1 + int(np.argmax(st[1:, cv2.CC_STAT_AREA])) if n > 1 else None)
        return out

    # "thin": gone after an opening about 1.6% of the frame's diagonal wide (17 pixels at 960 x 540: a cord on the obi is
    # about 10 there)
    thin_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (max(5, int(round(diag * 0.016)) | 1),) * 2)
    far_px = max(4.0, diag * 0.01)

    hand_maps = [C.hands_mask(bgr.shape, hands) > 0 if hands else None for bgr, _, _, hands in samples]

    def stray(model, cloth):
        """What a wider key picks up besides the cloth (the winner's own main blob in each sample frame), as a share
        of the key's pixels, averaged over the frames: pixels not connected to the cloth (a pattern of nearly the same
        colour elsewhere), thin pixels away from it even when they are connected (a cord on the obi that the cloth
        hangs in front of), and pixels on a hand (skin)."""
        shares = []
        for kk, blob, hm in zip(keyed(model), cloth, hand_maps):
            tot = int(kk.sum())
            if not tot or blob is None:
                continue
            n, lab_ = cv2.connectedComponents(kk)
            on = np.zeros(n, bool)
            on[np.unique(lab_[blob])] = True
            on[0] = False
            off = (kk > 0) & ~on[lab_]
            away = cv2.distanceTransform((~blob).astype(np.uint8), cv2.DIST_L2, 3) > far_px
            thin = (kk > 0) & (cv2.morphologyEx(kk, cv2.MORPH_OPEN, thin_k) == 0) & away & ~off
            skin = (kk > 0) & hm & ~blob & ~off & ~thin if hm is not None else np.zeros_like(off)
            shares.append(float(off.sum() + thin.sum() + skin.sum()) / tot)
        return float(np.mean(shares)) if shares else 1.0

    members = [best]
    model = build(members)
    cloth = main_blobs(model)
    base = stray(model, cloth)
    for c in range(k):
        if c == best or stats[c] is None:
            continue
        Hc, _, _ = pix(c)
        if not len(Hc):
            continue
        _, _, hm = _circ_range(Hc)
        if min(abs(hm - hmean), 180 - abs(hm - hmean)) > 8:
            continue
        touch, tot = 0, 0
        for (bgr, hsv, nb, _), a in zip(samples, assign):
            wb = cv2.dilate((a == best).astype(np.uint8), np.ones((9, 9), np.uint8))
            mc = a == c
            touch += int((mc & (wb > 0)).sum())
            tot += int(mc.sum())
        if not tot or touch / tot <= 0.5:
            continue
        # it joins only if the wider key stays on the cloth
        wider = build(members + [c])
        if stray(wider, cloth) <= base + 0.03:
            members.append(c)
            model = wider
    # The hue range so far follows how k-means happened to cut the silk's lit and shaded sides. Widen it a unit at a
    # time, up to 6 units each way, for as long as the key stays on the cloth (the same test as above).
    for key, sgn in (('h_hi', 1), ('h_lo', -1)):
        ok = 0
        for nn in range(1, 7):
            if stray(dict(model, **{key: (model[key] + sgn * nn) % 180}), cloth) > base + 0.02:
                break
            ok = nn
        if ok:
            model[key] = (model[key] + sgn * ok) % 180
    model.pop('exclude_green')
    model.update(method='auto', clusters=members, stray=round(stray(dict(model, exclude_green=greenscreen), cloth), 4),
                 centres=[[round(float(v), 1) for v in c] for c in centres], candidates=ranked[:6])
    return model


# ---------------------------------------------------------------------------------------------------- per-frame mask
def hysteresis(strong, weak):
    """Pixels of the weak key that are connected to the strong key (like Canny's two thresholds)."""
    both = (strong | weak).astype(np.uint8)
    n, lab = cv2.connectedComponents(both)
    if n <= 1:
        return strong.astype(np.uint8) * 255
    seeded = np.zeros(n, bool)
    seeded[np.unique(lab[strong])] = True
    seeded[0] = False
    return seeded[lab].astype(np.uint8) * 255


def cut_threads(m, width):
    """Cut away what hangs on the mask by a thread: parts thinner than `width` pixels that reach further than about
    half that width from the body of the mask (a cord of the cloth's colour that the cloth passes in front of). Sharp
    corners of the cloth keep their tips; a mask that is thin everywhere is left alone."""
    k = max(3, int(width) | 1)
    core = cv2.erode(m, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k)))
    if not core.any():
        return m
    grown = cv2.dilate(core, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * k + 1, 2 * k + 1)))
    return cv2.bitwise_and(m, grown)


def clean(binary, diag, prev, hands_m, threads=0):
    """Morphological clean-up, hole filling and component choice. prev: the previous frame's final mask (or None)."""
    k1 = np.ones((3, 3), np.uint8)
    kc = max(3, int(round(diag * 0.008)) | 1)
    m = cv2.morphologyEx(binary, cv2.MORPH_OPEN, k1)
    m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (kc, kc)))
    if threads:
        m = cut_threads(m, threads)
    n, lab, st, cen = cv2.connectedComponentsWithStats(m)
    if n <= 1:
        return m
    areas = st[1:, cv2.CC_STAT_AREA].astype(np.float64)
    score = areas.copy()
    if prev is not None and prev.any():
        ov = np.array([(prev[lab == i + 1] > 0).mean() for i in range(n - 1)])
        score *= 1 + 1.5 * ov
    if hands_m is not None and hands_m.any():
        dist = cv2.distanceTransform((hands_m == 0).astype(np.uint8), cv2.DIST_L2, 3)
        near = np.array([dist[int(cen[i + 1][1]), int(cen[i + 1][0])] for i in range(n - 1)])
        score *= 1 + 2.0 / (1 + near / (0.04 * diag))
    main = int(np.argmax(score))
    keep = np.zeros(n, bool)
    keep[main + 1] = True
    x, y, w, h = st[main + 1, :4]
    gap = 0.06 * diag
    for i in range(n - 1):
        if i == main or areas[i] < max(40, 0.04 * areas[main]):
            continue
        xi, yi, wi, hi = st[i + 1, :4]
        dx = max(0, max(x, xi) - min(x + w, xi + wi))
        dy = max(0, max(y, yi) - min(y + h, yi + hi))
        if math.hypot(dx, dy) < gap:  # pieces of the cloth split by a finger lying across it
            keep[i + 1] = True
    out = keep[lab].astype(np.uint8) * 255
    # fill holes (fold shadows, a sheen highlight that left the colour range)
    cnts, _ = cv2.findContours(out, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    filled = np.zeros_like(out)
    cv2.drawContours(filled, cnts, -1, 255, -1)
    holes = (filled > 0) & (out == 0)
    if holes.any():
        hn, hl, hs, _ = cv2.connectedComponentsWithStats(holes.astype(np.uint8))
        small = np.zeros(hn, bool)
        small[1:] = hs[1:, cv2.CC_STAT_AREA] < 0.08 * out.sum() / 255
        out[small[hl]] = 255
    return out


def grabcut_band(frame, mask, diag, hands_m, iters=2, work=320):
    """Refine the mask edge with GrabCut on a band around it; pixels away from the edge keep their label."""
    if not mask.any():
        return mask
    band = max(3, int(round(diag * 0.012)))
    ker = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * band + 1, 2 * band + 1))
    dil = cv2.dilate(mask, ker)
    ero = cv2.erode(mask, ker)
    ys, xs = np.nonzero(dil)
    pad = band * 2
    y0, y1 = max(0, ys.min() - pad), min(mask.shape[0], ys.max() + pad + 1)
    x0, x1 = max(0, xs.min() - pad), min(mask.shape[1], xs.max() + pad + 1)
    gc = np.full((y1 - y0, x1 - x0), cv2.GC_BGD, np.uint8)
    d, m, e = dil[y0:y1, x0:x1], mask[y0:y1, x0:x1], ero[y0:y1, x0:x1]
    gc[d > 0] = cv2.GC_PR_BGD
    gc[m > 0] = cv2.GC_PR_FGD
    gc[e > 0] = cv2.GC_FGD
    if hands_m is not None:
        hm = hands_m[y0:y1, x0:x1]
        gc[(hm > 0) & (m == 0)] = cv2.GC_BGD  # skin next to the cloth stays out
    if not (gc == cv2.GC_FGD).any() or not ((gc == cv2.GC_BGD) | (gc == cv2.GC_PR_BGD)).any():
        return mask
    roi = frame[y0:y1, x0:x1]
    k = min(1.0, work / max(roi.shape[:2]))
    if k < 1.0:
        roi_s = cv2.resize(roi, None, fx=k, fy=k, interpolation=cv2.INTER_AREA)
        gc_s = cv2.resize(gc, (roi_s.shape[1], roi_s.shape[0]), interpolation=cv2.INTER_NEAREST)
    else:
        roi_s, gc_s = roi, gc.copy()
    bgd, fgd = np.zeros((1, 65), np.float64), np.zeros((1, 65), np.float64)
    try:
        cv2.grabCut(roi_s, gc_s, None, bgd, fgd, iters, cv2.GC_INIT_WITH_MASK)
    except cv2.error:
        return mask
    fg = ((gc_s == cv2.GC_FGD) | (gc_s == cv2.GC_PR_FGD)).astype(np.uint8) * 255
    if k < 1.0:
        fg = cv2.resize(fg, (roi.shape[1], roi.shape[0]), interpolation=cv2.INTER_LINEAR)
        fg = (fg > 127).astype(np.uint8) * 255
    out = mask.copy()
    sub = out[y0:y1, x0:x1]
    bandsel = (d > 0) & (e == 0)
    sub[bandsel] = fg[bandsel]
    return out


def static_colour(video, start, end, max_width, every, model, samples=90, share=0.9):
    """Pixels that keep the key's colour through (nearly) the whole window: a cord on the obi, a pattern, a lacquered
    utensil of the same hue. The cloth moves, so it is never in this map unless it is held still for the whole clip.
    Returns (map, median number of key pixels per frame, frames looked at)."""
    probe = C.VideoReader(video, start, end, max_width, every)
    n_all = (probe.total - probe.first) if probe.last is None else (min(probe.last, probe.total - 1) - probe.first + 1)
    probe.cap.release()
    step = max(1, int(n_all // max(1, samples)))
    acc, n, areas = None, 0, []
    for _, _, f in C.VideoReader(video, start, end, max_width, max(1, every) * step):
        k = soft_key(cv2.cvtColor(f, cv2.COLOR_BGR2HSV), model) > 0.5
        acc = k.astype(np.float32) if acc is None else acc + k
        areas.append(int(k.sum()))
        n += 1
    if acc is None:
        return None, 0, 0
    return (acc / n) >= share, float(np.median(areas)), n


# ------------------------------------------------------------------------------------------------------------- main
CSV_COLS = ['frame', 't', 'present', 'area', 'area_frac', 'cx', 'cy', 'orientation', 'bx', 'by', 'bw', 'bh', 'hull_area',
            'solidity', 'n_corners', 'diag_len', 'diag_angle', 'aspect', 'rect_fill', 'tri_fill', 'extent', 'elongation',
            'state'] + [f'hu{i}' for i in range(1, 8)] + \
           ['n_hands', 'L_wrist_x', 'L_wrist_y', 'L_index_x', 'L_index_y', 'L_d_index', 'L_d_thumb', 'L_d_palm',
            'R_wrist_x', 'R_wrist_y', 'R_index_x', 'R_index_y', 'R_d_index', 'R_d_thumb', 'R_d_palm', 'hands_dist', 'hands_dy']


def csv_row(rec):
    c = rec['cloth']
    r = dict(frame=rec['frame'], t=rec['t'], present=int(c.get('present', False)), area=c.get('area', 0),
             area_frac=round(c.get('area_frac', 0), 6))
    if c.get('present'):
        r.update(cx=c['centroid'][0], cy=c['centroid'][1], orientation=c['orientation'], bx=c['bbox'][0], by=c['bbox'][1],
                 bw=c['bbox'][2], bh=c['bbox'][3], hull_area=c['hull_area'], solidity=c['solidity'], n_corners=c['n_corners'],
                 diag_len=c['diagonal']['length'], diag_angle=c['diagonal']['angle'], aspect=c['aspect'],
                 rect_fill=c['rect_fill'], tri_fill=c['tri_fill'], extent=c['extent'], elongation=c['elongation'], state=c['state'])
        r.update({f'hu{i + 1}': v for i, v in enumerate(c['hu'])})
    r['n_hands'] = len(rec['hands'])
    for hd in rec['hands']:
        k = hd['handedness'][0]
        L = hd['landmarks']
        r.update({f'{k}_wrist_x': L[0][0], f'{k}_wrist_y': L[0][1], f'{k}_index_x': L[8][0], f'{k}_index_y': L[8][1]})
        rel = rec['relations'].get(k)
        if rel:
            r.update({f'{k}_d_index': rel['index'], f'{k}_d_thumb': rel['thumb'], f'{k}_d_palm': rel['palm']})
    r['hands_dist'] = rec['relations'].get('wrists', '')
    r['hands_dy'] = rec['relations'].get('dy', '')
    return r


def parse_hue(s):
    if s in (None, 'auto'):
        return None
    a, b = s.split('-')
    return int(a) % 180, int(b) % 180


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('video')
    ap.add_argument('--out', required=True)
    ap.add_argument('--start', type=float, default=None, help='seconds')
    ap.add_argument('--end', type=float, default=None, help='seconds')
    ap.add_argument('--hue', default='auto', help="'auto' or H1-H2 in OpenCV hue units (0-179; may wrap, e.g. 172-6)")
    ap.add_argument('--sv', default=None, help='S_MIN,V_MIN overriding the automatic saturation/value floors (0-255)')
    ap.add_argument('--auto-seconds', type=float, default=10.0,
                    help='how much of the start the colour is picked from (0: the whole window)')
    ap.add_argument('--max-width', type=int, default=960, help='frames are processed at most this wide')
    ap.add_argument('--every', type=int, default=1, help='process every Nth frame')
    ap.add_argument('--smooth', type=float, default=0.6, help='weight of the current frame in the soft key (1 = no smoothing)')
    ap.add_argument('--weak', type=float, default=0.55,
                    help='saturation/value floors of the weak key, as a fraction of the strong ones (1 = no hysteresis)')
    ap.add_argument('--static', choices=['auto', 'on', 'off'], default='auto',
                    help="leave out pixels that keep the key's colour through the whole window (a cord on the obi, a "
                         'pattern of the same hue: the cloth moves, they do not). auto: only when they are small next to '
                         'the cloth (under a quarter of its usual size) and the clip has at least 20 sampled frames')
    ap.add_argument('--cut-threads', type=int, default=0, metavar='PX',
                    help="cut away parts of the mask thinner than PX pixels that hang on it by a thread (a cord of the "
                         "cloth's colour that the cloth passes in front of); PX a little more than the cord's width in "
                         'the processed frame (15 for a cord 10 pixels wide). Off by default: it also trims the cloth '
                         'where it is seen edge on')
    ap.add_argument('--no-grabcut', action='store_true')
    ap.add_argument('--grabcut-iters', type=int, default=2)
    ap.add_argument('--keep-hands', action='store_true', help='keep the hands in the green-screen video')
    ap.add_argument('--hands', choices=['mediapipe', 'json', 'none'], default=None,
                    help='hand landmarks source (default: json when --hands-json is given, else mediapipe)')
    ap.add_argument('--hands-json', default=None, help="a render's truth.json (or a descriptors.json) with landmarks")
    ap.add_argument('--hand-model', default=DEFAULT_MODEL)
    ap.add_argument('--hand-conf', type=float, default=0.35)
    ap.add_argument('--handedness', choices=['keep', 'swap'], default='keep',
                    help="MediaPipe's labels are the person's own hands in an ordinary (unmirrored) video; swap for a "
                         'mirrored one')
    ap.add_argument('--overlay', action='store_true', help='also write overlay.mp4 (the key drawn on the source)')
    ap.add_argument('--pick-only', action='store_true',
                    help='only pick the colour: write pick.png (the sampled frames with the key tinted and the hands '
                         'drawn) and pick.json, then stop. A quick look before keying a whole clip')
    ap.add_argument('--green', default='0,255,0', help='B,G,R of the background in keyed.mp4')
    ap.add_argument('--time-offset', type=float, default=0.0,
                    help="added to the frame times written (e.g. a render's lesson start, so times read in lesson seconds)")
    a = ap.parse_args(argv)

    os.makedirs(a.out, exist_ok=True)
    rd = C.VideoReader(a.video, a.start, a.end, a.max_width, a.every)
    W, H = rd.size
    diag = math.hypot(W, H)
    fps_out = rd.fps / rd.step
    src = a.hands or ('json' if a.hands_json else 'mediapipe')

    def make_hands():
        if src == 'mediapipe':
            return MediaPipeHands(a.hand_model, a.hand_conf, a.handedness)
        if src == 'json':
            return JsonHands(a.hands_json, (W, H))
        return lambda f, t, i=None: []

    t0 = time.time()
    # ---- pass 1: the colour, from 16 frames of the first seconds (--auto-seconds 0: of the whole window) and the hands
    # in them. The hands are found on every frame of that stretch, so MediaPipe tracks them as it will in pass 2; only
    # the sampled frames are kept in memory.
    auto_end = a.end if a.auto_seconds <= 0 else (a.start or 0) + a.auto_seconds
    if a.end is not None and auto_end is not None:
        auto_end = min(a.end, auto_end)
    pick_rd = C.VideoReader(a.video, a.start, auto_end, a.max_width, a.every)
    n_est = pick_rd.total - pick_rd.first if auto_end is None else int((auto_end - (a.start or 0)) * pick_rd.fps) + 1
    if pick_rd.total > 0:
        n_est = min(n_est, pick_rd.total - pick_rd.first)
    stride = max(1, int(math.ceil(max(1, n_est // pick_rd.step) / 16)))
    hp = make_hands()
    win, win_hands = [], []
    for k, (i, t, f) in enumerate(pick_rd):
        hh = hp(f, t, i)
        if k % stride == 0:
            win.append((i, t, f))
            win_hands.append(hh)
    if not win:
        raise SystemExit('no frames in the requested range')
    pick = list(range(len(win)))
    first = win[0][2]
    hsv0 = cv2.cvtColor(first, cv2.COLOR_BGR2HSV)
    gfrac = float(((np.abs(hsv0[..., 0].astype(int) - 60) < 12) & (hsv0[..., 1] > 150) & (hsv0[..., 2] > 150)).mean())
    greenscreen = gfrac > 0.3
    hue = parse_hue(a.hue)
    if hue is None:
        model = pick_hue([(win[k][2], cv2.cvtColor(win[k][2], cv2.COLOR_BGR2HSV), neighbourhood(first.shape, win_hands[k]),
                           win_hands[k]) for k in pick], greenscreen=greenscreen, weak=a.weak)
    else:
        model = dict(h_lo=hue[0], h_hi=hue[1], h_feather=6.0, s_min=45, v_min=35, method='given')
        # floors from the given colour's own pixels near the hands
        sv = []
        for k in pick:
            hsv = cv2.cvtColor(win[k][2], cv2.COLOR_BGR2HSV)
            sel = (hue_dist(hsv[..., 0], *hue) == 0) & (hsv[..., 1] > 40) & (neighbourhood(first.shape, win_hands[k]) > 0)
            sv.append(hsv[sel][:, 1:3])
        sv = np.concatenate(sv) if sv else np.zeros((0, 2))
        if len(sv) > 100:
            model['s_min'] = int(max(35, 0.45 * np.median(sv[:, 0])))
            model['v_min'] = int(max(25, 0.3 * np.median(sv[:, 1])))
    if a.sv:
        model['s_min'], model['v_min'] = [int(v) for v in a.sv.split(',')]
        model['method'] += '+sv'
    model['exclude_green'] = greenscreen
    print(f"colour: hue {model['h_lo']}-{model['h_hi']}, S>={model['s_min']}, V>={model['v_min']} ({model['method']}"
          f"{', green-screen input' if greenscreen else ''}); hands in {sum(1 for h in win_hands if h)} of "
          f"{len(win_hands)} sampled frames")
    if a.pick_only:
        tiles = []
        for (i, t, f), hh in zip(win, win_hands):
            k = soft_key(cv2.cvtColor(f, cv2.COLOR_BGR2HSV), model) > 0.5
            tile = f.copy()
            tile[k] = (0.4 * tile[k] + np.array([0, 153, 0])).astype(np.uint8)
            C.draw_hands(tile, hh)
            tile = cv2.resize(tile, (320, int(round(H * 320 / W / 2) * 2)), interpolation=cv2.INTER_AREA)
            C.put_text(tile, f'{t + a.time_offset:.2f}', (6, 18), 0.5)
            tiles.append(tile)
        while len(tiles) % 4:
            tiles.append(np.zeros_like(tiles[0]))
        cv2.imwrite(os.path.join(a.out, 'pick.png'), np.vstack([np.hstack(tiles[k:k + 4]) for k in range(0, len(tiles), 4)]))
        with open(os.path.join(a.out, 'pick.json'), 'w') as f:
            json.dump(dict(video=os.path.abspath(a.video), colour=model, greenscreen_input=greenscreen), f, indent=1)
        for c in model.get('candidates', []):
            print('  candidate', c)
        print('->', os.path.join(a.out, 'pick.png'))
        return
    del win, win_hands
    # the weak key (hysteresis): the shaded side of the silk, kept only where it touches the strong key
    weak = dict(model, s_min=int(model['s_min'] * a.weak), v_min=int(model['v_min'] * a.weak))
    # things of the key's colour that never move (a cord on the obi, a pattern): left out of the key
    static, static_info = None, dict(mode=a.static, pixels=0, used=False)
    if a.static != 'off':
        st, med_area, n_st = static_colour(a.video, a.start, a.end, a.max_width, a.every, weak)
        if st is not None and st.any():
            frac = float(st.sum()) / max(1.0, med_area)
            use = a.static == 'on' or (n_st >= 20 and frac < 0.25)
            static_info = dict(mode=a.static, pixels=int(st.sum()), share_of_cloth=round(frac, 3), frames=n_st, used=bool(use))
            if use:
                static = cv2.dilate(st.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
            print(f"static pixels of the key's colour: {int(st.sum())} ({frac * 100:.0f}% of the cloth's usual size) "
                  f"{'left out of the key' if use else 'kept (too large or too few frames: --static on to leave them out)'}")
    hands_fn = make_hands()
    t_hands = 0.0
    hands_seen = []

    # ---- pass 2: key every frame
    green = tuple(int(v) for v in a.green.split(','))
    wk = C.VideoWriter(os.path.join(a.out, 'keyed.mp4'), fps_out, (W, H))
    wm = C.VideoWriter(os.path.join(a.out, 'mask.mp4'), fps_out, (W, H), gray=True, crf=8)
    wo = C.VideoWriter(os.path.join(a.out, 'overlay.mp4'), fps_out, (W, H)) if a.overlay else None
    soft_prev, prev = None, None
    records = []
    csvf = open(os.path.join(a.out, 'descriptors.csv'), 'w', newline='')
    cw = csv.DictWriter(csvf, fieldnames=CSV_COLS, extrasaction='ignore')
    cw.writeheader()
    for idx, t, frame in rd:
        th = time.time()
        hands = hands_fn(frame, t, idx)
        t_hands += time.time() - th
        hands_seen.append(len(hands))
        hsv = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV)
        p = soft_key(hsv, model)
        pw = soft_key(hsv, weak)
        if static is not None:
            p[static] = 0
            pw[static] = 0
        soft = p if soft_prev is None else a.smooth * p + (1 - a.smooth) * soft_prev
        soft_prev = soft
        hm = C.hands_mask(frame.shape, hands) if hands else None
        m = hysteresis(soft > 0.5, pw > 0.5)
        m = clean(m, diag, prev, hm, a.cut_threads)
        if not a.no_grabcut:
            m = grabcut_band(frame, m, diag, hm, a.grabcut_iters)
            if static is not None:
                m[static & (pw <= 0.5)] = 0  # GrabCut must not grow back over what never moves
            m = clean(m, diag, prev, hm, a.cut_threads)
        prev = m
        desc = C.describe(m)
        rel = C.hand_relations(m, hands, desc)
        rec = dict(frame=int(idx), t=round(float(t) + a.time_offset, 4), cloth=desc, hands=hands, relations=rel)
        records.append(rec)
        cw.writerow(csv_row(rec))
        # outputs
        keepm = m > 0
        # the hands: on a green-screen input everything that is not green (exact); else silhouettes from the landmarks
        hands_px = ~_green(hsv) if greenscreen else (hm > 0 if hm is not None else None)
        if a.keep_hands and hands_px is not None:
            keepm = keepm | hands_px
        out = np.empty_like(frame)
        out[:] = green
        out[keepm] = frame[keepm]
        wk.write(out)
        mm = np.zeros((H, W), np.uint8)
        if hands_px is not None:
            mm[hands_px] = 128
        mm[m > 0] = 255
        wm.write(mm)
        if wo:
            ov = frame.copy()
            tint = ov.copy()
            tint[m > 0] = (0.5 * tint[m > 0] + np.array([0, 127, 0])).astype(np.uint8)
            ov = tint
            cnts, _ = cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            cv2.drawContours(ov, cnts, -1, (0, 255, 0), 1)
            if desc.get('present'):
                d = desc['diagonal']
                cv2.line(ov, tuple(int(v) for v in d['p1']), tuple(int(v) for v in d['p2']), (0, 255, 255), 2)
                for c in desc['corners']:
                    cv2.circle(ov, tuple(c), 4, (255, 0, 255), -1)
                C.put_text(ov, f"t={t + a.time_offset:6.2f}  area={desc['area_frac'] * 100:.1f}%  diag={d['angle']:+.0f} deg  "
                               f"{desc['state']}  solid={desc['solidity']:.2f} tri={desc['tri_fill']:.2f}", (8, 20))
            else:
                C.put_text(ov, f't={t + a.time_offset:6.2f}  no cloth', (8, 20))
            C.draw_hands(ov, hands)
            wo.write(ov)
    csvf.close()
    for w in (wk, wm, wo):
        if w:
            w.close()
    model['weak'] = dict(s_min=weak['s_min'], v_min=weak['v_min'])
    meta = dict(tool='fukusa_key.py', video=os.path.abspath(a.video), fps=fps_out, source_fps=rd.fps, every=rd.step,
                size=[W, H], source_size=[rd.width, rd.height], scale=rd.scale, start=a.start, end=a.end,
                time_offset=a.time_offset,
                colour=model, static=static_info, greenscreen_input=greenscreen, hands_source=src,
                hand_detect_rate=round(float(np.mean([n > 0 for n in hands_seen])), 3) if hands_seen else 0.0,
                two_hands_rate=round(float(np.mean([n == 2 for n in hands_seen])), 3) if hands_seen else 0.0,
                grabcut=not a.no_grabcut, smooth=a.smooth, keep_hands=a.keep_hands,
                outputs=dict(keyed='keyed.mp4', mask='mask.mp4', overlay='overlay.mp4' if a.overlay else None,
                             csv='descriptors.csv'))
    C.dump_json(os.path.join(a.out, 'descriptors.json'), dict(meta=meta, frames=records))
    pres = np.mean([r['cloth'].get('present', False) for r in records])
    print(f'{len(records)} frames keyed in {time.time() - t0:.0f} s (hands {t_hands:.0f} s); cloth found in '
          f'{pres * 100:.0f}% of frames; hands in {meta["hand_detect_rate"] * 100:.0f}% -> {a.out}')


if __name__ == '__main__':
    main()
