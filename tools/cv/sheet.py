#!/usr/bin/env python3
"""Contact sheet of a video: still frames side by side, to LOOK at a keyed clip before trusting its numbers.

  python tools/cv/sheet.py VIDEO [VIDEO2 ...] --out sheet.png [--times 12.6,15.7,19.3 | --n 12] [--offset 9.5]
         [--cols 4] [--width 320]

--times are seconds on the clip's own clock: with --offset (the lesson time of the clip's first frame, e.g. a render's
--start) they read in lesson seconds. Without --times, --n frames are spread evenly over the clip. With several videos
of the same length (e.g. a render's natural.mp4, the key's keyed.mp4 and overlay.mp4) each moment gets one tile per
video, side by side. The sheet is a picture for looking at: it is never committed.
"""
import argparse
import os
import sys

import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cvcommon as C  # noqa: E402


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('videos', nargs='+')
    ap.add_argument('--out', required=True)
    ap.add_argument('--times', default=None, help='comma list of seconds')
    ap.add_argument('--n', type=int, default=12)
    ap.add_argument('--offset', type=float, default=0.0, help="the time of the clip's first frame")
    ap.add_argument('--cols', type=int, default=None)
    ap.add_argument('--width', type=int, default=320, help='tile width, pixels')
    a = ap.parse_args()
    clips = []
    for v in a.videos:
        info = C.probe(v)
        clips.append((v, info, cv2.VideoCapture(v)))
    info = clips[0][1]
    dur = max(0.0, (info['frames'] - 1) / info['fps'])
    if a.times:
        times = [float(x) for x in a.times.split(',')]
    else:
        times = [a.offset + dur * (k + 0.5) / a.n for k in range(a.n)]
    tw = a.width
    th = int(round(info['height'] * tw / info['width'] / 2) * 2)
    tiles = []
    for t in times:
        row = []
        for v, inf, cap in clips:
            k = int(round((t - a.offset) * inf['fps']))
            k = min(max(k, 0), max(0, inf['frames'] - 1))
            cap.set(cv2.CAP_PROP_POS_FRAMES, k)
            ok, f = cap.read()
            f = cv2.resize(f, (tw, th), interpolation=cv2.INTER_AREA) if ok else np.zeros((th, tw, 3), np.uint8)
            row.append(f)
        tile = np.hstack(row)
        label = f'{t:.2f}'
        (lw, _), _ = cv2.getTextSize(label, cv2.FONT_HERSHEY_SIMPLEX, 0.5, 1)
        C.put_text(tile, label, (tile.shape[1] - lw - 6, 18), 0.5)  # top right: clear of the clips' own captions
        tiles.append(tile)
    cols = a.cols or max(1, min(len(tiles), (4 if len(clips) == 1 else max(1, 4 // len(clips)))))
    while len(tiles) % cols:
        tiles.append(np.zeros_like(tiles[0]))
    sheet = np.vstack([np.hstack(tiles[i:i + cols]) for i in range(0, len(tiles), cols)])
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    cv2.imwrite(a.out, sheet)
    print(f'{len(times)} moments x {len(clips)} clip(s) -> {a.out} ({sheet.shape[1]} x {sheet.shape[0]})')


if __name__ == '__main__':
    main()
