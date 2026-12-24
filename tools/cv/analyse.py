#!/usr/bin/env python3
"""One reference clip through the whole pipeline: key it, fit our camera, render ours, compare (tools/cv/README.md).

  python tools/cv/analyse.py VIDEO --name sabaki --contact [--every 2]           (1) pictures to choose the window from
  python tools/cv/analyse.py VIDEO --name sabaki --start S --end E               (2) everything, for that window
         [--teacher shizue|ifu] [--phases draw,pinch,...,pad] [--hue H1-H2] [--sv S,V] [--cut-threads PX]
         [--handedness swap] [--hands mediapipe|none] [--cam theta,phi,r[,tx,ty,tz] --fov 30] [--theirs-phases FILE]
         [--from pick|key|cam|render|ours|compare] [--until key|cam|...] [--work /home/user/cv/work]

Steps of (2), each skipped when its output is already there (redo one and all that follow with --from):
  pick     the fukusa's colour, on 16 frames                       -> WORK/NAME/theirs/pick.png      LOOK
  key      green-screen clip, mask, descriptors, overlay           -> WORK/NAME/theirs/ (sheet.png   LOOK)
  cam      our camera fitted to their view (skipped with --cam)    -> WORK/NAME/cam/best.png         LOOK
  render   ours from that camera at their frame rate and aspect    -> WORK/NAME/ours/
  ours     our clip keyed the same way                             -> WORK/NAME/ours_key/
  compare  phases, timing, silhouettes, hands; side by side        -> WORK/NAME/cmp/ (summary.txt, sheet.png  LOOK)
S and E are seconds of the video. --phases names the phases the window shows, in order (default: draw ... pad, without
the wipes); our clip is rendered over the same phases. Nothing is written inside the repository.
"""
import argparse
import json
import os
import subprocess
import sys

import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cvcommon as C  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
PY = sys.executable
STEPS = ['pick', 'key', 'cam', 'render', 'ours', 'compare']
DEFAULT_PHASES = [p for p in C.PHASE_NAMES if p != 'wipe']
# our lesson's clock (step 3, seconds): where each phase begins and where the last one ends, with a little room;
# compare.py cuts our clip to the exact fold clock afterwards
OURS_FROM = dict(draw=9.5, pinch=11.1, triangle=12.2, sail=15.9, half=19.1, ichi=23.1, tsu=24.3, pad=26.1, wipe=27.2)
OURS_TO = dict(draw=12.1, pinch=13.1, triangle=16.8, sail=20.0, half=24.0, ichi=25.2, tsu=27.0, pad=28.1, wipe=33.5)


def run(cmd, quiet=False):
    print('$', ' '.join(str(c) for c in cmd), flush=True)
    r = subprocess.run([str(c) for c in cmd], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    out = '\n'.join(l for l in r.stdout.replace('\r', '\n').splitlines()
                    if l.strip() and not l.startswith(('W0000', 'I0000', 'INFO:', 'WARNING: All', 'frame ')))
    if not quiet or r.returncode:
        print(out[-4000:], flush=True)
    if r.returncode:
        raise SystemExit(f'failed ({r.returncode}): {" ".join(str(c) for c in cmd)}')
    return out


def contact(video, out_dir, every, cols=6, rows=5, width=320):
    """Numbered sheets of the whole video, one frame every `every` seconds, each tile stamped with its time."""
    info = C.probe(video)
    dur = info['frames'] / info['fps']
    cap = cv2.VideoCapture(video)
    th = int(round(info['height'] * width / info['width'] / 2) * 2)
    times = np.arange(0, dur, every)
    os.makedirs(out_dir, exist_ok=True)
    files = []
    for s in range(0, len(times), cols * rows):
        tiles = []
        for t in times[s:s + cols * rows]:
            cap.set(cv2.CAP_PROP_POS_FRAMES, int(round(t * info['fps'])))
            ok, f = cap.read()
            f = cv2.resize(f, (width, th), interpolation=cv2.INTER_AREA) if ok else np.zeros((th, width, 3), np.uint8)
            C.put_text(f, f'{int(t // 60)}:{t % 60:04.1f}  ({t:.0f} s)', (6, 18), 0.5)
            tiles.append(f)
        while len(tiles) % cols:
            tiles.append(np.zeros_like(tiles[0]))
        path = os.path.join(out_dir, f'contact-{len(files) + 1:02d}.png')
        cv2.imwrite(path, np.vstack([np.hstack(tiles[i:i + cols]) for i in range(0, len(tiles), cols)]))
        files.append(path)
    print(f"{info['width']}x{info['height']}, {info['fps']:.3f} fps, {dur:.1f} s -> {len(files)} sheet(s):")
    for p in files:
        print('  ', p)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('video')
    ap.add_argument('--name', required=True, help='a short name for this clip: its folder under --work')
    ap.add_argument('--work', default='/home/user/cv/work')
    ap.add_argument('--contact', action='store_true', help='only write contact sheets of the whole video')
    ap.add_argument('--every', type=float, default=2.0, help='seconds between the tiles of the contact sheets')
    ap.add_argument('--start', type=float, default=None)
    ap.add_argument('--end', type=float, default=None)
    ap.add_argument('--teacher', default='shizue', choices=['shizue', 'ifu'])
    ap.add_argument('--phases', default=','.join(DEFAULT_PHASES))
    ap.add_argument('--hue', default='auto')
    ap.add_argument('--sv', default=None)
    ap.add_argument('--cut-threads', type=int, default=0)
    ap.add_argument('--static', default='auto', choices=['auto', 'on', 'off'])
    ap.add_argument('--handedness', default='keep', choices=['keep', 'swap'])
    ap.add_argument('--hands', default='mediapipe', choices=['mediapipe', 'none'])
    ap.add_argument('--theirs-hands-json', default=None,
                    help="hand points from a file instead (a render's truth.json: only for trying the tools on a render)")
    ap.add_argument('--cam', default=None, help='our camera, if already known (skips the fit)')
    ap.add_argument('--fov', type=float, default=30)
    ap.add_argument('--theirs-phases', default=None, help="phases.json with theirs' phase times marked by hand")
    ap.add_argument('--from', dest='first', default=None, choices=STEPS, help='redo this step and all that follow')
    ap.add_argument('--until', default='compare', choices=STEPS, help='stop after this step')
    ap.add_argument('--html', default=None)
    a = ap.parse_args()
    W = os.path.join(os.path.abspath(a.work), a.name)
    J = lambda *p: os.path.join(W, *p)
    T = lambda n: os.path.join(HERE, n)
    if a.contact:
        contact(a.video, J('contact'), a.every)
        return
    if a.start is None or a.end is None:
        raise SystemExit('give the window with --start S --end E (seconds of the video); --contact shows the video')
    phases = a.phases.split(',')
    bad = [p for p in phases if p not in C.PHASE_NAMES]
    if bad or phases != [p for p in C.PHASE_NAMES if p in phases]:
        raise SystemExit(f"--phases: use {', '.join(C.PHASE_NAMES)}, in that order")
    os.makedirs(W, exist_ok=True)
    redo = STEPS[STEPS.index(a.first):] if a.first else []
    last = STEPS.index(a.until)
    todo = lambda step, out: STEPS.index(step) <= last and (step in redo or not os.path.exists(out))
    html = ['--html', a.html] if a.html else []
    look = []
    key_opts = ['--start', a.start, '--end', a.end, '--hue', a.hue, '--handedness', a.handedness, '--static', a.static]
    key_opts += ['--hands-json', a.theirs_hands_json] if a.theirs_hands_json else ['--hands', a.hands]
    key_opts += (['--sv', a.sv] if a.sv else []) + (['--cut-threads', a.cut_threads] if a.cut_threads else [])

    # ---- pick, key
    if todo('pick', J('theirs', 'pick.png')):
        run([PY, T('fukusa_key.py'), a.video, '--out', J('theirs'), '--pick-only', '--auto-seconds', 0] + key_opts)
    look.append(J('theirs', 'pick.png'))
    if last >= 1:
        if todo('key', J('theirs', 'descriptors.json')):
            run([PY, T('fukusa_key.py'), a.video, '--out', J('theirs'), '--auto-seconds', 0, '--keep-hands', '--overlay'] + key_opts)
            run([PY, T('sheet.py'), J('theirs', 'overlay.mp4'), J('theirs', 'keyed.mp4'), '--out', J('theirs', 'sheet.png'),
                 '--n', 12, '--offset', a.start, '--cols', 2], quiet=True)
            run([PY, T('fold_phases.py'), J('theirs', 'descriptors.json'), '--phases', a.phases, '--plot', J('theirs', 'phases.png')])
        look += [J('theirs', 'sheet.png'), J('theirs', 'phases.png')]
        meta = C.load_desc(J('theirs', 'descriptors.json'))['meta']
        print(f"theirs: hue {meta['colour']['h_lo']}-{meta['colour']['h_hi']}, a hand in "
              f"{meta['hand_detect_rate'] * 100:.0f}% of frames, both in {meta['two_hands_rate'] * 100:.0f}%")
    # ---- our camera
    cam, fov = a.cam, a.fov
    if last >= 2 and not cam:
        if todo('cam', J('cam', 'cameras.json')):
            run([PY, T('fit_camera.py'), J('theirs', 'descriptors.json'), '--out', J('cam'), '--teacher', a.teacher, '--phases',
                 a.phases, '--fov', a.fov] + (['--theirs-phases', a.theirs_phases] if a.theirs_phases else []) + html)
        best = json.load(open(J('cam', 'cameras.json')))['best']
        cam, fov = best['cam'], best['fov']
        print(f"our camera: --cam {cam} --fov {fov} (silhouette IoU {best['score']})")
        look.append(J('cam', 'best.png'))
    # ---- ours
    o0, o1 = OURS_FROM[phases[0]], OURS_TO[phases[-1]]
    if last >= 3 and todo('render', J('ours', 'truth.json')):
        run(['node', T('render_ours.js'), '--out', J('ours'), '--teacher', a.teacher, '--match', a.video, '--cam', cam, '--fov', fov,
             '--start', o0, '--end', o1, '--passes', 'keyed'] + html)
    if last >= 4 and todo('ours', J('ours_key', 'descriptors.json')):
        run([PY, T('fukusa_key.py'), J('ours', 'keyed.mp4'), '--out', J('ours_key'), '--hands-json', J('ours', 'truth.json'),
             '--keep-hands', '--time-offset', o0])
    # ---- compare
    if last >= 5:
        if todo('compare', J('cmp', 'summary.json')):
            run([PY, T('compare.py'), J('theirs', 'descriptors.json'), J('ours_key', 'descriptors.json'), '--out', J('cmp'),
                 '--ours-truth', J('ours', 'truth.json'), '--phases', a.phases]
                + (['--theirs-phases', a.theirs_phases] if a.theirs_phases else []))
            run([PY, T('sheet.py'), J('cmp', 'sidebyside.mp4'), '--out', J('cmp', 'sheet.png'), '--n', 12, '--cols', 1, '--width', 960],
                quiet=True)
        else:
            print(open(J('cmp', 'summary.txt')).read())
        look += [J('cmp', 'sheet.png'), J('cmp', 'warp.png')]
    print('\nlook at:')
    for p in look:
        print('  ', p)
    if last >= 5:
        print('numbers:', J('cmp', 'summary.txt'), '| side by side:', J('cmp', 'sidebyside.mp4'), '| green screen:',
              J('theirs', 'keyed.mp4'))


if __name__ == '__main__':
    main()
