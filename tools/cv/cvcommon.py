"""Shared helpers for the fukusa computer-vision tools (tools/cv/README.md).

Video input/output, the per-frame shape descriptors of a binary cloth mask, hand-to-cloth relations, the normalised
feature vectors that fold_phases.py and compare.py work on, the canonical fold phases, and small drawing helpers.
Image coordinates are pixels of the processed frame: x to the right, y down.
"""
import json
import math
import os
import shutil
import subprocess

import cv2
import numpy as np

# ---------------------------------------------------------------------------------------------------------------- phases
# The fold sequence of the lesson (the user's binding sequence; 40-choreography step 3 and 41-fukusa's fold clock).
PHASES = [
    ('draw', 'draw the fukusa from the obi'),
    ('pinch', 'right hand pinches 3 cm inside the far corner B'),
    ('triangle', 'lift until the A-B diagonal is vertical: the cloth hangs as a triangle'),
    ('sail', 'the left hand regrips and folds in the loose sail'),
    ('half', 'left palm up, thumb on the centre; B folded down onto A'),
    ('ichi', 'the right index draws 一 across the top'),
    ('tsu', 'the index curls the tail under (つ): a four-layer pad'),
    ('pad', 'the pad rests on both palms'),
    ('wipe', 'wiping: natsume こ, chashaku three wipes'),
]
PHASE_NAMES = [p[0] for p in PHASES]

# Our own fold clock (41-fukusa FUK_CLOCK_OUT) mapped onto the canonical phases: the truth for renders of our lesson.
# Sub-stage windows between consecutive boundaries, as named by render_ours.js.
CLOCK_TO_PHASE = {
    'draw': 'draw', 'pinch': 'pinch', 'lift': 'triangle', 'sail-open': 'triangle', 'triangle': 'triangle',
    'regrip': 'sail', 'sail': 'sail', 'palm-up': 'half', 'half': 'half', 'ichi': 'ichi', 'tsu': 'tsu', 'pad': 'pad',
    'after': 'wipe',
}

# MediaPipe hand landmark indices
WRIST, THUMB_TIP, INDEX_MCP, INDEX_TIP, MIDDLE_MCP, MIDDLE_TIP = 0, 4, 5, 8, 9, 12
FINGER_CHAINS = [(0, 1, 2, 3, 4), (0, 5, 6, 7, 8), (9, 10, 11, 12), (13, 14, 15, 16), (0, 17, 18, 19, 20), (5, 9, 13, 17)]
PALM = (0, 1, 2, 5, 9, 13, 17)


# ------------------------------------------------------------------------------------------------------------- video I/O
def probe(path):
    cap = cv2.VideoCapture(path)
    if not cap.isOpened():
        raise SystemExit(f'cannot open video {path}')
    info = dict(fps=cap.get(cv2.CAP_PROP_FPS) or 30.0, width=int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)),
                height=int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT)), frames=int(cap.get(cv2.CAP_PROP_FRAME_COUNT)))
    cap.release()
    return info


class VideoReader:
    """Frames of [start, end] seconds, optionally scaled to at most max_width; yields (index, time, frame)."""

    def __init__(self, path, start=None, end=None, max_width=None, step=1):
        self.path = path
        self.cap = cv2.VideoCapture(path)
        if not self.cap.isOpened():
            raise SystemExit(f'cannot open video {path}')
        self.fps = self.cap.get(cv2.CAP_PROP_FPS) or 30.0
        self.width = int(self.cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        self.height = int(self.cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        self.total = int(self.cap.get(cv2.CAP_PROP_FRAME_COUNT))
        self.first = int(round((start or 0) * self.fps))
        self.last = int(round(end * self.fps)) if end is not None else None
        self.step = max(1, int(step))
        self.scale = min(1.0, max_width / self.width) if max_width else 1.0
        self.size = (int(round(self.width * self.scale / 2) * 2), int(round(self.height * self.scale / 2) * 2))

    def __iter__(self):
        if self.first:
            self.cap.set(cv2.CAP_PROP_POS_FRAMES, self.first)
        idx = self.first
        while True:
            if self.last is not None and idx > self.last:
                break
            ok, frame = self.cap.read()
            if not ok:
                break
            if (idx - self.first) % self.step == 0:
                if self.scale != 1.0 or frame.shape[1] != self.size[0]:
                    frame = cv2.resize(frame, self.size, interpolation=cv2.INTER_AREA)
                yield idx, idx / self.fps, frame
            idx += 1
        self.cap.release()


class VideoWriter:
    """H.264 through ffmpeg when it is installed (better quality for re-keying), OpenCV's mp4v otherwise."""

    def __init__(self, path, fps, size, gray=False, crf=17):
        self.path, self.size, self.gray = path, tuple(size), gray
        self.proc = None
        if shutil.which('ffmpeg'):
            cmd = ['ffmpeg', '-y', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'gray' if gray else 'bgr24',
                   '-s', f'{size[0]}x{size[1]}', '-r', f'{fps:.6f}', '-i', '-', '-c:v', 'libx264', '-preset', 'medium',
                   '-crf', str(crf), '-pix_fmt', 'yuv420p', path]
            self.proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
        else:
            self.vw = cv2.VideoWriter(path, cv2.VideoWriter_fourcc(*'mp4v'), fps, self.size, not gray)

    def write(self, frame):
        if frame.shape[1] != self.size[0] or frame.shape[0] != self.size[1]:
            frame = cv2.resize(frame, self.size)
        if self.gray and frame.ndim == 3:
            frame = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        if self.proc:
            self.proc.stdin.write(np.ascontiguousarray(frame).tobytes())
        else:
            self.vw.write(frame if not self.gray else frame)

    def close(self):
        if self.proc:
            self.proc.stdin.close()
            self.proc.wait()
        else:
            self.vw.release()


def read_masks(path, size=None, threshold=None):
    """All frames of a mask video as uint8 arrays: 255 cloth, 128 hands, 0 elsewhere (values snapped)."""
    cap = cv2.VideoCapture(path)
    out = []
    while True:
        ok, f = cap.read()
        if not ok:
            break
        g = f[:, :, 1] if f.ndim == 3 else f
        if size is not None and (g.shape[1], g.shape[0]) != tuple(size):
            g = cv2.resize(g, tuple(size), interpolation=cv2.INTER_AREA)
        snapped = np.zeros_like(g)
        snapped[g > 64] = 128
        snapped[g > 192] = 255
        out.append(snapped)
    cap.release()
    return out


# ----------------------------------------------------------------------------------------------------------- descriptors
def _angle_to_vertical(dx, dy):
    """Angle of the line (dx, dy) from the image vertical in degrees, in (-90, 90]: 0 = vertical, + = top leans right."""
    if dy > 0 or (dy == 0 and dx < 0):
        dx, dy = -dx, -dy  # point the vector upwards (image y grows downwards)
    a = math.degrees(math.atan2(dx, -dy))
    return a if a > -90 else a + 180


def _max_triangle(pts):
    """Largest-area triangle with vertices among the (convex, few) points."""
    n = len(pts)
    best, tri = 0.0, None
    if n < 3:
        return 0.0, None
    p = pts.astype(np.float64)
    for i in range(n - 2):
        d1 = p[i + 1:] - p[i]
        for j in range(i + 1, n - 1):
            a = p[j] - p[i]
            b = p[j + 1:] - p[i]
            ar = 0.5 * np.abs(a[0] * b[:, 1] - a[1] * b[:, 0])
            k = int(np.argmax(ar))
            if ar[k] > best:
                best, tri = float(ar[k]), (i, j, j + 1 + k)
    return best, tri


def describe(mask):
    """Shape descriptors of a binary mask (uint8, cloth > 0). Returns a JSON-ready dict."""
    m = (mask > 0).astype(np.uint8)
    area = int(m.sum())
    h, w = m.shape
    if area < 30:
        return dict(present=False, area=area, area_frac=area / (w * h))
    cnts, _ = cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    cnts = [c for c in cnts if len(c) >= 3]
    allpts = np.vstack(cnts).reshape(-1, 2)
    mo = cv2.moments(m, binaryImage=True)
    cx, cy = mo['m10'] / mo['m00'], mo['m01'] / mo['m00']
    mu20, mu02, mu11 = mo['mu20'] / mo['m00'], mo['mu02'] / mo['m00'], mo['mu11'] / mo['m00']
    common = math.sqrt(4 * mu11 ** 2 + (mu20 - mu02) ** 2)
    l1, l2 = (mu20 + mu02 + common) / 2, max(1e-9, (mu20 + mu02 - common) / 2)
    theta = 0.5 * math.atan2(2 * mu11, mu20 - mu02)  # major axis angle from the image x axis
    orient = _angle_to_vertical(math.cos(theta), math.sin(theta))
    x, y, bw, bh = cv2.boundingRect(allpts)
    hull = cv2.convexHull(allpts)
    hull_area = float(cv2.contourArea(hull))
    peri = cv2.arcLength(hull, True)
    hs = cv2.approxPolyDP(hull, 0.006 * peri, True).reshape(-1, 2)
    if len(hs) > 40:
        hs = cv2.approxPolyDP(hull, 0.015 * peri, True).reshape(-1, 2)
    # corners: polygon approximation of the largest contour, as coarse as needed to get at most 8 vertices
    big = max(cnts, key=cv2.contourArea)
    bperi = cv2.arcLength(big, True)
    eps = 0.02
    corners = cv2.approxPolyDP(big, eps * bperi, True)
    while len(corners) > 8 and eps < 0.2:
        eps *= 1.3
        corners = cv2.approxPolyDP(big, eps * bperi, True)
    corners = corners.reshape(-1, 2)
    # longest diagonal: the farthest pair of hull points
    hp = hull.reshape(-1, 2).astype(np.float64)
    d2 = ((hp[:, None, :] - hp[None, :, :]) ** 2).sum(-1)
    i, j = np.unravel_index(int(np.argmax(d2)), d2.shape)
    p1, p2 = hp[i], hp[j]
    if p1[1] > p2[1]:
        p1, p2 = p2, p1  # p1 is the upper end
    diag_len = float(math.sqrt(d2[i, j]))
    diag_angle = _angle_to_vertical(p2[0] - p1[0], p2[1] - p1[1])
    (rcx, rcy), (rw, rh), ra = cv2.minAreaRect(allpts)
    rect_area = max(1.0, rw * rh)
    tri_area, tri = _max_triangle(hs)
    hu = cv2.HuMoments(mo).flatten()
    hu = [float(-math.copysign(1, v) * math.log10(abs(v))) if v != 0 else 0.0 for v in hu]
    solidity = area / max(1.0, hull_area)
    aspect = max(rw, rh) / max(1.0, min(rw, rh))
    tri_fill = tri_area / max(1.0, hull_area)
    rect_fill = area / rect_area
    if tri_fill > 0.86 and len(corners) <= 4:
        state = 'triangle'
    elif rect_fill > 0.82 and aspect < 1.35:
        state = 'square'
    elif rect_fill > 0.82:
        state = 'rectangle'
    elif solidity < 0.75:
        state = 'concave'
    else:
        state = 'polygon'
    return dict(
        present=True, area=area, area_frac=area / (w * h), centroid=[round(cx, 2), round(cy, 2)],
        orientation=round(orient, 2), axes=[round(4 * math.sqrt(l1), 2), round(4 * math.sqrt(l2), 2)],
        elongation=round(math.sqrt(l1 / l2), 4), bbox=[int(x), int(y), int(bw), int(bh)],
        hull=hs.astype(int).tolist(), hull_area=round(hull_area, 1), solidity=round(solidity, 4),
        corners=corners.astype(int).tolist(), n_corners=int(len(corners)), n_parts=len(cnts),
        diagonal=dict(p1=[round(float(v), 1) for v in p1], p2=[round(float(v), 1) for v in p2], length=round(diag_len, 2),
                      angle=round(diag_angle, 2)),
        min_rect=dict(centre=[round(rcx, 1), round(rcy, 1)], size=[round(rw, 1), round(rh, 1)], angle=round(ra, 2)),
        aspect=round(aspect, 4), rect_fill=round(rect_fill, 4), tri_fill=round(tri_fill, 4),
        triangle=[hs[k].astype(int).tolist() for k in tri] if tri else None,
        extent=round(area / max(1, bw * bh), 4), hu=[round(v, 4) for v in hu], state=state)


def hand_relations(mask, hands, desc):
    """Each hand's relation to the cloth: signed distance (px, + inside) of wrist, thumb tip, index tip and palm centre to
    the cloth's edge, and the palm centre relative to the cloth centroid; plus the distance between the hands."""
    rel = {}
    if not desc.get('present') or not hands:
        return rel
    m = (mask > 0).astype(np.uint8)
    din = cv2.distanceTransform(m, cv2.DIST_L2, 3)
    dout = cv2.distanceTransform(1 - m, cv2.DIST_L2, 3)
    h, w = m.shape
    cx, cy = desc['centroid']

    def sd(p):
        x, y = int(min(w - 1, max(0, round(p[0])))), int(min(h - 1, max(0, round(p[1]))))
        return float(din[y, x] - dout[y, x])

    for hd in hands:
        L = hd['landmarks']
        key = hd['handedness'][0]  # 'L' or 'R'
        palm = np.mean([L[k][:2] for k in (WRIST, INDEX_MCP, MIDDLE_MCP, 17)], axis=0)
        rel[key] = dict(wrist=round(sd(L[WRIST]), 1), thumb=round(sd(L[THUMB_TIP]), 1), index=round(sd(L[INDEX_TIP]), 1),
                        palm=round(sd(palm), 1), rel=[round(float(palm[0] - cx), 1), round(float(palm[1] - cy), 1)])
    if 'L' in rel and 'R' in rel:
        hl = next(hd for hd in hands if hd['handedness'][0] == 'L')['landmarks']
        hr = next(hd for hd in hands if hd['handedness'][0] == 'R')['landmarks']
        rel['wrists'] = round(float(math.dist(hl[WRIST][:2], hr[WRIST][:2])), 1)
        rel['index_tips'] = round(float(math.dist(hl[INDEX_TIP][:2], hr[INDEX_TIP][:2])), 1)
        rel['dy'] = round(float(hl[WRIST][1] - hr[WRIST][1]), 1)  # + when her left hand is lower in the image
    return rel


def hands_mask(shape, hands, scale=1.0):
    """Approximate hand silhouettes drawn from landmarks: palm polygon and thick finger bones."""
    m = np.zeros(shape[:2], np.uint8)
    for hd in hands or []:
        L = np.array([p[:2] for p in hd['landmarks']], np.float64)
        size = max(4.0, float(np.linalg.norm(L[WRIST] - L[MIDDLE_MCP])))
        th = max(2, int(round(size * 0.32 * scale)))
        cv2.fillConvexPoly(m, cv2.convexHull(L[list(PALM)].astype(np.int32)), 255)
        for ch in FINGER_CHAINS:
            for a, b in zip(ch[:-1], ch[1:]):
                cv2.line(m, tuple(L[a].astype(int)), tuple(L[b].astype(int)), 255, th, cv2.LINE_AA)
        for p in L:
            cv2.circle(m, tuple(p.astype(int)), th // 2 + 1, 255, -1)
    return m


# --------------------------------------------------------------------------------------------------- normalised features
FEATURES = ['area', 'diag', 'tri', 'rect', 'logasp', 'solid', 'hands', 'handsdy', 'height', 'speed']


def load_desc(path):
    with open(path) as f:
        return json.load(f)


def _interp_nan(x):
    x = np.asarray(x, np.float64).copy()
    ok = np.isfinite(x)
    if ok.sum() == 0:
        return np.zeros_like(x)
    if ok.sum() < len(x):
        idx = np.arange(len(x))
        x[~ok] = np.interp(idx[~ok], idx[ok], x[ok])
    return x


def median_filter(x, k):
    if k <= 1:
        return np.asarray(x, np.float64)
    x = np.asarray(x, np.float64)
    r = k // 2
    pad = np.pad(x, r, mode='edge')
    return np.array([np.median(pad[i:i + k]) for i in range(len(x))])


def features(doc, smooth=5):
    """Per-frame normalised feature matrix (N x len(FEATURES)) of a descriptor document, plus times and the reference size.
    Sizes are divided by the clip's own cloth size (the 98th percentile of the area), so two videos filmed at different
    distances compare; angles are in units of 90 degrees."""
    frames = doc['frames']
    t = np.array([f['t'] for f in frames], np.float64)
    pres = np.array([f['cloth'].get('present', False) for f in frames])
    area = np.array([f['cloth'].get('area', 0) for f in frames], np.float64)
    ref = float(np.percentile(area[pres], 98)) if pres.any() else 1.0
    size = math.sqrt(max(ref, 1.0))
    g = lambda key, sub=None: np.array([(f['cloth'].get(key, {}) or {}).get(sub, np.nan) if sub else f['cloth'].get(key, np.nan)
                                        if f['cloth'].get('present') else np.nan for f in frames], np.float64)
    a = np.where(pres, area / ref, 0.0)
    diag = np.abs(g('diagonal', 'angle')) / 90.0
    tri = g('tri_fill')
    rect = g('rect_fill')
    logasp = np.log(g('aspect'))
    solid = g('solidity')
    cy = np.array([f['cloth']['centroid'][1] if f['cloth'].get('present') else np.nan for f in frames])
    cx = np.array([f['cloth']['centroid'][0] if f['cloth'].get('present') else np.nan for f in frames])
    hands = np.array([f.get('relations', {}).get('wrists', np.nan) for f in frames], np.float64) / size
    handsdy = np.array([f.get('relations', {}).get('dy', np.nan) for f in frames], np.float64) / size
    cxi, cyi = _interp_nan(cx), _interp_nan(cy)
    height = -(cyi - np.median(cyi)) / size
    dtt = np.gradient(t) if len(t) > 1 else np.ones_like(t)
    speed = np.hypot(np.gradient(cxi), np.gradient(cyi)) / np.maximum(dtt, 1e-6) / size
    cols = [a, diag, tri, rect, logasp, solid, hands, handsdy, height, speed]
    valid = np.stack([np.isfinite(c) for c in cols], 1)
    F = np.stack([median_filter(_interp_nan(c), smooth) for c in cols], 1)
    F[:, FEATURES.index('area')] = median_filter(a, smooth)
    return dict(t=t, F=F, valid=valid, present=pres, ref_area=ref, size=size, names=list(FEATURES))


# ------------------------------------------------------------------------------------------------------------- drawing
def put_text(img, text, org, scale=0.5, color=(255, 255, 255), thick=1):
    cv2.putText(img, text, org, cv2.FONT_HERSHEY_SIMPLEX, scale, (0, 0, 0), thick + 2, cv2.LINE_AA)
    cv2.putText(img, text, org, cv2.FONT_HERSHEY_SIMPLEX, scale, color, thick, cv2.LINE_AA)


def draw_hands(img, hands, scale=1.0):
    for hd in hands or []:
        c = (255, 160, 0) if hd['handedness'].startswith('L') else (0, 160, 255)
        L = [(int(p[0] * scale), int(p[1] * scale)) for p in hd['landmarks']]
        for ch in FINGER_CHAINS:
            for a, b in zip(ch[:-1], ch[1:]):
                cv2.line(img, L[a], L[b], c, 1, cv2.LINE_AA)
        for p in L:
            cv2.circle(img, p, 2, c, -1)
        put_text(img, hd['handedness'][0], (L[0][0] + 4, L[0][1] + 12), 0.45, c)


def dump_json(path, obj):
    tmp = path + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(obj, f, separators=(',', ':'))
    os.replace(tmp, path)
