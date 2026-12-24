#!/usr/bin/env python3
"""A test clip on a real photograph of two hands: a silk-coloured cloth held between them folds and opens.

  python tools/cv/handsclip.py PHOTO --out CLIP.mp4 [--hue 4] [--seconds 5] [--fps 30] [--width 640]

Our avatars' hands are not what MediaPipe was trained on, so the self-test cannot check the hand tracking and the colour
pick next to real skin on a render. This makes a stand-in: the photograph drifts and zooms slowly (so it is a video),
and a quadrilateral of the given hue (OpenCV units: 4 vermilion, 150 purple) with a lit and a shaded half, a soft
gradient and weave noise is drawn between the two hands MediaPipe finds in it. Writes CLIP.mp4 and CLIP.mask.mp4 (the
ground truth). Any photograph showing two hands works, e.g. MediaPipe's own sample:
https://storage.googleapis.com/mediapipe-tasks/hand_landmarker/woman_hands.jpg (keep it outside the repository).
"""
import argparse
import math
import os
import sys

import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cvcommon as C  # noqa: E402


def find_hands(img, model):
    import mediapipe as mp
    from mediapipe.tasks import python as mpt
    from mediapipe.tasks.python import vision
    opts = vision.HandLandmarkerOptions(base_options=mpt.BaseOptions(model_asset_path=model), num_hands=2,
                                        min_hand_detection_confidence=0.3)
    with vision.HandLandmarker.create_from_options(opts) as lm:
        rgb = np.ascontiguousarray(cv2.cvtColor(img, cv2.COLOR_BGR2RGB))
        res = lm.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb))
    h, w = img.shape[:2]
    return [np.array([[p.x * w, p.y * h] for p in lms]) for lms in res.hand_landmarks]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('photo')
    ap.add_argument('--out', required=True)
    ap.add_argument('--hue', type=int, default=4)
    ap.add_argument('--seconds', type=float, default=5.0)
    ap.add_argument('--fps', type=float, default=30.0)
    ap.add_argument('--width', type=int, default=640)
    ap.add_argument('--hand-model', default=os.environ.get('CV_HAND_MODEL', '/home/user/cv/models/hand_landmarker.task'))
    ap.add_argument('--seed', type=int, default=3)
    a = ap.parse_args()
    img = cv2.imread(a.photo)
    if img is None:
        raise SystemExit(f'cannot read {a.photo}')
    k = a.width / img.shape[1]
    W, H = int(round(img.shape[1] * k / 2) * 2), int(round(img.shape[0] * k / 2) * 2)
    img = cv2.resize(img, (W, H), interpolation=cv2.INTER_AREA)
    hands = find_hands(img, a.hand_model)
    if len(hands) < 2:
        raise SystemExit(f'MediaPipe found {len(hands)} hand(s) in the photograph: two are needed')
    # the cloth is held at the two palms' inner edges (between index and thumb roots)
    grip = [0.5 * (L[C.INDEX_MCP] + L[2]) for L in hands]
    pa, pb = (grip[0], grip[1]) if grip[0][1] < grip[1][1] else (grip[1], grip[0])
    size = float(np.linalg.norm(pb - pa))
    rng = np.random.default_rng(a.seed)
    n = int(round(a.seconds * a.fps))
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    base = os.path.splitext(a.out)[0]
    wv = C.VideoWriter(a.out, a.fps, (W, H), crf=24)
    wm = C.VideoWriter(base + '.mask.mp4', a.fps, (W, H), gray=True, crf=8)
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    for i in range(n):
        u = i / max(1, n - 1)
        M = cv2.getRotationMatrix2D((W / 2, H / 2), 1.5 * math.sin(2 * math.pi * u * 1.3), 1.0 + 0.04 * math.sin(2 * math.pi * u))
        M[:, 2] += (6 * math.sin(2 * math.pi * u * 0.7), 5 * math.cos(2 * math.pi * u))
        f = cv2.warpAffine(img, M, (W, H), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE).astype(np.float32)
        fold = 0.5 - 0.5 * math.cos(2 * math.pi * u)  # 0 open .. 1 folded .. 0
        mid, d = (pa + pb) / 2, pb - pa
        nrm = np.array([-d[1], d[0]]) / max(1e-6, np.linalg.norm(d))
        wdt = 0.45 * size * (1 - 0.8 * fold)
        quad = np.array([pa, mid + nrm * wdt, pb, mid - nrm * wdt * 0.25])
        quad = (M[:, :2] @ quad.T).T + M[:, 2]
        mask = np.zeros((H, W), np.uint8)
        cv2.fillConvexPoly(mask, quad.astype(np.int32), 255, cv2.LINE_AA)
        mask = (mask > 127).astype(np.uint8) * 255
        lit = ((xx - quad[0][0]) * (quad[2][1] - quad[0][1]) - (yy - quad[0][1]) * (quad[2][0] - quad[0][0])) > 0
        val = np.where(lit, 205.0, 150.0) + 25 * np.sin((xx + yy) / 90.0) + rng.normal(0, 5, (H, W))
        sat = np.where(lit, 205.0, 225.0) + rng.normal(0, 6, (H, W))
        hsv = np.stack([np.full((H, W), a.hue % 180, np.float32), np.clip(sat, 0, 255), np.clip(val, 0, 255)], -1)
        silk = cv2.GaussianBlur(cv2.cvtColor(hsv.astype(np.uint8), cv2.COLOR_HSV2BGR), (0, 0), 0.8).astype(np.float32)
        alpha = cv2.GaussianBlur(mask, (0, 0), 0.9).astype(np.float32)[..., None] / 255.0
        f = f * (1 - alpha) + silk * alpha + rng.normal(0, 2.5, f.shape)
        wv.write(np.clip(f, 0, 255).astype(np.uint8))
        wm.write(mask)
    wv.close()
    wm.close()
    print(f'{n} frames, {W}x{H}, cloth hue {a.hue % 180}: {a.out}')


if __name__ == '__main__':
    main()
