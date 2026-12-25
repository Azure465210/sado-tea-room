#!/usr/bin/env python3
"""The film's own camera, measured from a tatami mat, in our stage's axes (for render_ours.js --cam-file).

  python tools/cv/film_camera.py --out camera.json --size 1920,1080 --crop 480,60,680,900 --mat 1.91,0.955
         --corners "NLx,NLy FLx,FLy FRx,FRy NRx,NRy" --knees "Rx,Ry Lx,Ly" [--knee-z 0.285] [--check x,y,X,Z]...

A tatami is a rectangle of known size (Kyoma 1.91 x 0.955 m; the sides are always 2:1). Its four corners in one steady
picture (near left, far left, far right, near right, seen from the camera) give the camera's focal length, place and tilt,
the principal point taken at the picture's centre. --knees: where the front of the person's right and left knee meets the
floor: the stage is moved so that they lie where our host's knees do (x = 0 between them, z = --knee-z), so both people
sit in the same place. --check: a floor point at mat coordinates X, Z that was not used, to see the error.
Prints the camera, the error of the corners, the seat's direction, and how much a slip of 3 px in the corners changes it.
"""
import argparse
import json

import cv2
import numpy as np
from scipy.optimize import least_squares


def project(cam, X):
    X = np.atleast_2d(np.asarray(X, float))
    Y = (X - np.asarray(cam['C'])) @ np.asarray(cam['R']).T
    W, H = cam['size']
    return np.c_[W / 2 + cam['f'] * Y[:, 0] / Y[:, 2], H / 2 + cam['f'] * Y[:, 1] / Y[:, 2]]


def ray(cam, p):
    W, H = cam['size']
    d = np.asarray(cam['R']).T @ np.array([(p[0] - W / 2) / cam['f'], (p[1] - H / 2) / cam['f'], 1.0])
    return np.asarray(cam['C'], float), d / np.linalg.norm(d)


def on_plane(cam, p, point, normal):
    """Where the picture point p meets the plane through `point` with that normal."""
    o, d = ray(cam, p)
    n = np.asarray(normal, float)
    return o + d * (np.dot(np.asarray(point, float) - o, n) / np.dot(d, n))


def solve(corners, Lx, Lz, size):
    X = np.array([[0, 0, 0], [0, 0, -Lz], [Lx, 0, -Lz], [Lx, 0, 0]], float)
    P = np.array(corners, float)
    W, H = size

    def proj(p):
        Y = X @ cv2.Rodrigues(p[1:4])[0].T + p[4:7]
        return np.c_[W / 2 + p[0] * Y[:, 0] / Y[:, 2], H / 2 + p[0] * Y[:, 1] / Y[:, 2]]

    best = None
    for f0 in (0.5 * W, 0.8 * W, 1.1 * W, 1.6 * W):
        K = np.array([[f0, 0, W / 2], [0, f0, H / 2], [0, 0, 1.0]])
        _, rv, tv = cv2.solvePnP(X, P, K, None)
        r = least_squares(lambda p: (proj(p) - P).ravel(), np.r_[f0, rv.ravel(), tv.ravel()], x_scale=np.r_[1000, np.ones(6)])
        if best is None or r.cost < best.cost:
            best = r
    p = best.x
    R = cv2.Rodrigues(p[1:4])[0]
    return dict(f=float(p[0]), R=R, C=-R.T @ p[4:7], size=list(size)), float(np.sqrt(2 * best.cost / 8))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    pts = lambda s: [[float(v) for v in q.split(',')] for q in s.split()]
    ap.add_argument('--out', required=True)
    ap.add_argument('--size', default='1920,1080')
    ap.add_argument('--crop', required=True)
    ap.add_argument('--mat', default='1.91,0.955')
    ap.add_argument('--corners', required=True, type=pts)
    ap.add_argument('--knees', required=True, type=pts)
    ap.add_argument('--knee-z', type=float, default=0.285)
    ap.add_argument('--check', action='append', default=[])
    a = ap.parse_args()
    size = [int(v) for v in a.size.split(',')]
    Lx, Lz = (float(v) for v in a.mat.split(','))
    cam, err = solve(a.corners, Lx, Lz, size)
    kr, kl = (on_plane(cam, p, [0, 0, 0], [0, 1, 0]) for p in a.knees)
    move = np.array([-(kr[0] + kl[0]) / 2, 0, a.knee_z - (kr[2] + kl[2]) / 2])
    stage = dict(f=round(cam['f'], 2), size=size, crop=[int(v) for v in a.crop.split(',')], R=np.round(cam['R'], 7).tolist(),
                 C=np.round(cam['C'] + move, 5).tolist(), mat_to_stage=np.round(move, 5).tolist())
    json.dump(stage, open(a.out, 'w'), indent=1)
    seat = np.degrees(np.arctan2(kl[2] - kr[2], kl[0] - kr[0]))
    print(f"f {cam['f']:.0f} px (vertical field of view {2 * np.degrees(np.arctan(size[1] / 2 / cam['f'])):.1f} deg), corners' error {err:.1f} px")
    print(f"camera in stage metres {stage['C']}, knees {np.linalg.norm(kl - kr):.3f} m wide, seat turned {seat:.1f} deg from the mat")
    for s in a.check:
        x, y, X, Z = (float(v) for v in s.split(','))
        q = project(cam, [X, 0, Z])[0]
        print(f'check ({X}, {Z}): expected at {q.round(1).tolist()}, seen at {[x, y]}: {np.hypot(q[0] - x, q[1] - y):.1f} px off')
    rng = np.random.default_rng(0)
    o = [solve(np.array(a.corners) + rng.normal(0, 3, (4, 2)), Lx, Lz, size)[0] for _ in range(40)]
    print('3 px of slip in the corners: f +-%.0f px, camera +-%s m' % (np.std([c['f'] for c in o]), np.std([c['C'] for c in o], axis=0).round(3).tolist()))


if __name__ == '__main__':
    main()
