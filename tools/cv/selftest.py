#!/usr/bin/env python3
"""End-to-end test of the fukusa CV pipeline on our own render used as a stand-in reference (tools/cv/README.md).

  python tools/cv/selftest.py --work DIR [--teacher shizue] [--start 9.5 --end 33.5] [--fps 30] [--skip-render]
         [--parts same,rehearsal,hands] [--hands-photo PHOTO] [--no-mediapipe]

Part 1, the same clip twice (what the pipeline must get exactly right):
  1. render_ours.js: our step 3 from one camera, natural background (the stand-in "filmed" clip) + keyed + ground truth
  2. timewarp.py: a copy of the natural clip with some phases slowed down and others sped up
  3. fukusa_key.py on the natural clip (theirs; hands from the render's truth, and once with MediaPipe), on our keyed
     clip (ours) and on the warped clip
  4. keying accuracy against the ground-truth masks; fold_phases.py against our fold clock
  5. compare.py theirs vs ours (expect duration ratios of 1, the same phases, a high IoU), warped vs ours (expect the
     applied warp, phase by phase), and a part of the folding only (--phases, --theirs-span)
Part 2, a rehearsal of the run on a real video (what to expect when nothing matches exactly):
  6. the OTHER teacher rendered from another camera, then degrade.py: smaller, blurred, noisy, colour-shifted, drifting,
     compressed hard. This is "theirs": another performer, another fukusa colour, an unknown camera
  7. fukusa_key.py on it (automatic colour), fit_camera.py, render_ours.js from the fitted camera at its frame rate,
     fukusa_key.py on ours, compare.py: expect the same timing (both teachers follow one fold clock), the camera found
     to within a grid step, and silhouettes that still agree well
Part 3, real hands (only with a photograph of two hands: --hands-photo, see handsclip.py):
  8. handsclip.py: a vermilion and a purple cloth drawn between the hands of a real photograph that drifts slowly;
     fukusa_key.py with MediaPipe: expect both hands tracked, the cloth's colour picked next to real skin, and the key
     to match the drawn cloth
Writes DIR/selftest.json and prints PASS/FAIL per check. Nothing here is committed: keep DIR outside the repository.
"""
import argparse
import json
import os
import subprocess
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cvcommon as C  # noqa: E402
import fold_phases as FP  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
PY = sys.executable
WARP = '0-3.15:1,3.15-6.85:0.65,6.85-10.05:1.4,10.05-14.05:1,14.05-17.05:0.8,17.05-:1'
# the rehearsal's "unknown" camera: off the grid fit_camera.py searches, at another distance, field of view and target
REH_CAM, REH_FOV = '-0.75,1.1,1.35,-0.02,0.45,0.1', 28


def run(cmd):
    print('$', ' '.join(cmd), flush=True)
    r = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    out = '\n'.join(l for l in r.stdout.splitlines() if not l.startswith(('W0000', 'I0000', 'INFO:', 'WARNING: All')))
    print(out[-3000:], flush=True)
    if r.returncode:
        raise SystemExit(f'failed ({r.returncode}): {" ".join(cmd)}')
    return out


def mask_iou(a, b):
    A, B = C.read_masks(a), C.read_masks(b)
    v = []
    for x, y in zip(A, B):
        X, Y = x == 255, y == 255
        u = (X | Y).sum()
        v.append((X & Y).sum() / u if u else 1.0)
    v = np.array(v)
    return dict(mean=round(float(v.mean()), 4), median=round(float(np.median(v)), 4), p5=round(float(np.percentile(v, 5)), 4))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--work', required=True)
    ap.add_argument('--teacher', default='shizue', choices=['shizue', 'ifu'])
    ap.add_argument('--start', type=float, default=9.5)
    ap.add_argument('--end', type=float, default=33.5)
    ap.add_argument('--fps', type=float, default=30)
    ap.add_argument('--cam', default='-0.35,1.25,1.25,0,0.42,0.05')
    ap.add_argument('--html', default=None)
    ap.add_argument('--skip-render', action='store_true', help='reuse the renders already in DIR; make the missing ones')
    ap.add_argument('--parts', default='same,rehearsal,hands', help='which parts to run (part 1 alone takes half the time)')
    ap.add_argument('--hands-photo', default='/home/user/cv/samples/woman_hands.jpg',
                    help='a photograph of two hands for part 3 (skipped when the file is not there)')
    ap.add_argument('--no-mediapipe', action='store_true')
    a = ap.parse_args()
    W = os.path.abspath(a.work)
    os.makedirs(W, exist_ok=True)
    J = lambda *p: os.path.join(W, *p)
    T = lambda name: os.path.join(HERE, name)
    html = ['--html', a.html] if a.html else []
    span = ['--start', str(a.start), '--end', str(a.end)]
    off = ['--time-offset', str(a.start)]
    parts = a.parts.split(',')
    res = dict(teacher=a.teacher, camera=a.cam, warp=WARP, parts=parts, checks=[])

    def check(name, ok, value):
        res['checks'].append(dict(name=name, ok=bool(ok), value=value))
        print(f"{'PASS' if ok else 'FAIL'}  {name}: {value}", flush=True)

    # ------------------------------------------------------------------------------------ part 1: the same clip twice
    row = lambda r: {k: r.get(k) for k in ('phase', 'theirs', 'ours', 'ratio', 'iou_shape', 'iou_fixed', 'diag_err', 'flag')}
    bound = lambda rs: round(max(max(abs(r['theirs'][0] - r['ours'][0]), abs(r['theirs'][1] - r['ours'][1])) for r in rs), 3)
    # --skip-render reuses a render that is already there (its truth.json), and makes the ones that are missing
    need = lambda d: not (a.skip_render and os.path.exists(os.path.join(d, 'truth.json')))
    if 'same' in parts:
        R = J('render')
        if need(R):
            run(['node', T('render_ours.js'), '--out', R, '--teacher', a.teacher, '--fps', str(a.fps), '--cam', a.cam] + span + html)
        truth = os.path.join(R, 'truth.json')
        run([PY, T('timewarp.py'), os.path.join(R, 'natural.mp4'), '--out', J('warp', 'natural_warped.mp4'), '--speeds', WARP,
             '--truth', truth])
        wtruth = J('warp', 'natural_warped.truth.json')
        run([PY, T('fukusa_key.py'), os.path.join(R, 'natural.mp4'), '--out', J('theirs'), '--hands-json', truth, '--keep-hands',
             '--overlay'] + off)
        run([PY, T('fukusa_key.py'), os.path.join(R, 'keyed.mp4'), '--out', J('ours'), '--hands-json', truth, '--keep-hands'] + off)
        run([PY, T('fukusa_key.py'), J('warp', 'natural_warped.mp4'), '--out', J('warped'), '--hands-json', wtruth, '--keep-hands'] + off)
        if not a.no_mediapipe:
            run([PY, T('fukusa_key.py'), os.path.join(R, 'natural.mp4'), '--out', J('theirs_mp'), '--hands', 'mediapipe', '--overlay'] + off)
            mp = C.load_desc(J('theirs_mp', 'descriptors.json'))['meta']
            res['mediapipe_on_our_avatar'] = dict(frames_with_a_hand=mp['hand_detect_rate'], frames_with_both=mp['two_hands_rate'],
                                                  hue=[mp['colour']['h_lo'], mp['colour']['h_hi']])
        # keying accuracy against the ground truth
        for k in ['theirs', 'ours'] + ([] if a.no_mediapipe else ['theirs_mp']):
            res[f'key_iou_{k}'] = mask_iou(J(k, 'mask.mp4'), os.path.join(R, 'mask.mp4'))
        # phases against our fold clock (default templates)
        for k, tr in (('theirs', truth), ('ours', truth), ('warped', wtruth)) + ((('theirs_mp', truth),) if not a.no_mediapipe else ()):
            run([PY, T('fold_phases.py'), J(k, 'descriptors.json'), '--truth', tr, '--plot', J(k, 'phases.png')])
            res[f'phases_{k}'] = {q: v for q, v in json.load(open(J(k, 'phases.json')))['truth_check'].items() if q != 'rows'}
        # theirs vs ours
        run([PY, T('compare.py'), J('theirs', 'descriptors.json'), J('ours', 'descriptors.json'), '--out', J('cmp_same'),
             '--ours-truth', truth])
        S = json.load(open(J('cmp_same', 'summary.json')))
        res['cmp_same'] = {k: S[k] for k in ('overall_ratio', 'mean_iou_shape', 'mean_iou_fixed', 'detected_vs_mapped', 'view')}
        res['cmp_same']['phases'] = [row(r) for r in S['phases']]
        # warped vs ours
        run([PY, T('compare.py'), J('warped', 'descriptors.json'), J('ours', 'descriptors.json'), '--out', J('cmp_warp'),
             '--ours-truth', truth])
        SW = json.load(open(J('cmp_warp', 'summary.json')))
        M = np.array(json.load(open(J('warp', 'natural_warped.warp.json')))['map'])
        rows = []
        for r in SW['phases']:
            if r.get('missing'):
                continue
            oa, ob = r['ours']
            ta = float(np.interp(oa - a.start, M[:, 1], M[:, 0])) + a.start
            tb = float(np.interp(ob - a.start, M[:, 1], M[:, 0])) + a.start
            rows.append(dict(phase=r['phase'], expected_ratio=round((ob - oa) / (tb - ta), 3), found_ratio=r['ratio'],
                             expected_theirs=[round(ta, 3), round(tb, 3)], found_theirs=r['theirs'], flag=r['flag']))
        res['cmp_warp'] = dict(overall_ratio=SW['overall_ratio'], mean_iou_shape=SW['mean_iou_shape'], phases=rows)
        # a part of the folding only: theirs cut to the hanging triangle ... the pad, ours cut by --phases
        part = ['triangle', 'sail', 'half', 'ichi', 'tsu', 'pad']
        tp = {n: (x, y) for n, x, y in FP.truth_phases(truth)}
        run([PY, T('compare.py'), J('theirs', 'descriptors.json'), J('ours', 'descriptors.json'), '--out', J('cmp_part'),
             '--ours-truth', truth, '--phases', ','.join(part), '--theirs-span', f"{tp[part[0]][0]},{tp[part[-1]][1]}"])
        SP = json.load(open(J('cmp_part', 'summary.json')))
        res['cmp_part'] = dict(theirs_span=SP['theirs_span'], ours_span=SP['ours_span'], phases=[row(r) for r in SP['phases']])

        same = [r for r in S['phases'] if not r.get('missing')]
        check('keying IoU vs ground truth (theirs, median) > 0.9', res['key_iou_theirs']['median'] > 0.9, res['key_iou_theirs'])
        check('keying IoU vs ground truth (ours, median) > 0.9', res['key_iou_ours']['median'] > 0.9, res['key_iou_ours'])
        if not a.no_mediapipe:
            check('keying IoU vs ground truth (theirs, hands from MediaPipe, median) > 0.9',
                  res['key_iou_theirs_mp']['median'] > 0.9, res['key_iou_theirs_mp'])
        check('theirs vs ours: all nine phases found', len(same) == len(C.PHASE_NAMES), [r['phase'] for r in same])
        worst = round(max(abs(r['ratio'] - 1) for r in same), 3)
        check('theirs vs ours: every phase duration ratio within 5% of 1', worst < 0.05, worst)
        check('theirs vs ours: phase boundaries agree within 0.1 s', bound(same) <= 0.1, bound(same))
        check('theirs vs ours: no phase flagged', not any(r['flag'] for r in same), [r['flag'] for r in same])
        check('theirs vs ours: mean silhouette IoU (shape) > 0.85', S['mean_iou_shape'] > 0.85, S['mean_iou_shape'])
        check('theirs vs ours: independent phase detection agrees > 85% with the aligned phases',
              S['detected_vs_mapped']['agreement'] > 0.85, S['detected_vs_mapped'])
        # a boundary is found to within a few frames (0.15 s allowed, as in the rehearsal), so a phase of one second
        # cannot be timed better than ~10% and a duration, which has two boundaries, gets 0.25 s: the checks are on
        # seconds; the worst ratio error is reported with them
        werr = round(max(abs(r['expected_ratio'] - r['found_ratio']) for r in rows), 3)
        dur = lambda q: q[1] - q[0]
        derr = round(max(abs(dur(r['found_theirs']) - dur(r['expected_theirs'])) for r in rows), 3)
        check("warped vs ours: every phase's duration in the warped clip found to within 0.25 s", derr <= 0.25,
              dict(worst_seconds=derr, worst_ratio_error=werr))
        wb = round(max(max(abs(r['expected_theirs'][0] - r['found_theirs'][0]), abs(r['expected_theirs'][1] - r['found_theirs'][1]))
                       for r in rows), 3)
        check('warped vs ours: phase boundaries within 0.15 s of the applied warp', wb <= 0.15, wb)
        flagged = {r['phase']: r['flag'] for r in rows}
        check('warped vs ours: exactly the slowed phase (triangle) and the sped-up phase (sail) are flagged',
              flagged == dict({r['phase']: '' for r in rows}, triangle='ours faster', sail='ours slower'), flagged)
        pr = [r for r in SP['phases'] if not r.get('missing')]
        check('part of the folding (triangle to pad): six phases, boundaries within 0.1 s, ratios within 5%',
              len(pr) == len(part) and bound(pr) <= 0.1 and max(abs(r['ratio'] - 1) for r in pr) < 0.05,
              dict(boundary=bound(pr) if pr else None, phases=[r['phase'] for r in pr]))
        check('phase detection with the default templates vs our fold clock > 80% agreement',
              res['phases_theirs']['agreement'] > 0.8, res['phases_theirs'])

    # ------------------------------------------------------------------- part 2: a rehearsal of the run on a real video
    if 'rehearsal' in parts:
        other = 'ifu' if a.teacher == 'shizue' else 'shizue'
        R2 = J('reh_render')
        if need(R2):
            run(['node', T('render_ours.js'), '--out', R2, '--teacher', other, '--fps', str(a.fps), '--cam', REH_CAM, '--fov',
                 str(REH_FOV), '--passes', 'natural,mask'] + span + html)
        run([PY, T('degrade.py'), os.path.join(R2, 'natural.mp4'), '--out', J('filmed', 'filmed.mp4'), '--truth',
             os.path.join(R2, 'truth.json'), '--mask', os.path.join(R2, 'mask.mp4')])
        ftruth = J('filmed', 'filmed.truth.json')
        run([PY, T('fukusa_key.py'), J('filmed', 'filmed.mp4'), '--out', J('filmed_key'), '--hands-json', ftruth, '--keep-hands',
             '--overlay'] + off)
        res['reh_key_iou'] = mask_iou(J('filmed_key', 'mask.mp4'), J('filmed', 'filmed.mask.mp4'))
        run([PY, T('fit_camera.py'), J('filmed_key', 'descriptors.json'), '--out', J('filmed_cam'), '--teacher', a.teacher] + html)
        best = json.load(open(J('filmed_cam', 'cameras.json')))['best']
        true_cam = [float(v) for v in REH_CAM.split(',')]
        res['reh_camera'] = dict(true=dict(theta=true_cam[0], phi=true_cam[1], r=true_cam[2], fov=REH_FOV),
                                 fitted={k: best[k] for k in ('theta', 'phi', 'r', 'fov', 'score')})
        if need(J('reh_ours')):
            run(['node', T('render_ours.js'), '--out', J('reh_ours'), '--teacher', a.teacher, '--match', J('filmed', 'filmed.mp4'),
                 '--cam', best['cam'], '--fov', str(best['fov']), '--passes', 'keyed'] + span + html)
        otruth = J('reh_ours', 'truth.json')
        run([PY, T('fukusa_key.py'), J('reh_ours', 'keyed.mp4'), '--out', J('reh_ours_key'), '--hands-json', otruth, '--keep-hands'] + off)
        run([PY, T('compare.py'), J('filmed_key', 'descriptors.json'), J('reh_ours_key', 'descriptors.json'), '--out', J('cmp_reh'),
             '--ours-truth', otruth])
        SR = json.load(open(J('cmp_reh', 'summary.json')))
        rr = [r for r in SR['phases'] if not r.get('missing')]
        det = FP.score_against(dict(phases=[dict(name=n, start=x, end=y) for n, x, y in SR['theirs_detected']]),
                               FP.truth_phases(ftruth))
        res['cmp_reh'] = dict(overall_ratio=SR['overall_ratio'], mean_iou_shape=SR['mean_iou_shape'],
                              mean_iou_fixed=SR['mean_iou_fixed'], view=SR['view'], detected_vs_mapped=SR['detected_vs_mapped'],
                              detected_vs_truth={q: v for q, v in det.items() if q != 'rows'}, phases=[row(r) for r in rr])
        check('rehearsal: keying IoU of the degraded clip vs its ground truth (median) > 0.88',
              res['reh_key_iou']['median'] > 0.88, res['reh_key_iou'])
        check('rehearsal: fitted camera within one grid step of the true one (theta 0.2, phi 0.1)',
              abs(best['theta'] - true_cam[0]) <= 0.2 + 1e-9 and abs(best['phi'] - true_cam[1]) <= 0.1 + 1e-9, res['reh_camera'])
        check('rehearsal: all nine phases found', len(rr) == len(C.PHASE_NAMES), [r['phase'] for r in rr])
        check('rehearsal: phase boundaries within 0.15 s of the fold clock', bound(rr) <= 0.15, bound(rr))
        worst = round(max(abs(r['ratio'] - 1) for r in rr), 3)
        check('rehearsal: every phase duration ratio within 0.12 of 1, none flagged',
              worst < 0.12 and not any(r['flag'] for r in rr), dict(worst=worst, flags=[r['flag'] for r in rr]))
        check('rehearsal: mean silhouette IoU (shape) > 0.8', SR['mean_iou_shape'] > 0.8, SR['mean_iou_shape'])
        check('rehearsal: phase detection with templates fitted on ours agrees > 85% with the fold clock',
              det['agreement'] > 0.85, res['cmp_reh']['detected_vs_truth'])

    # ------------------------------------------------------------------------------------------ part 3: real hands
    if 'hands' in parts and not a.no_mediapipe:
        if not os.path.exists(a.hands_photo):
            print(f'part 3 skipped: no photograph at {a.hands_photo} (--hands-photo)')
            res['hands'] = dict(skipped=f'no photograph at {a.hands_photo}')
        else:
            res['hands'] = {}
            for name, hue in (('vermilion', 4), ('purple', 150)):
                clip = J('hands', name, 'clip.mp4')
                run([PY, T('handsclip.py'), a.hands_photo, '--out', clip, '--hue', str(hue)])
                run([PY, T('fukusa_key.py'), clip, '--out', J('hands', name, 'key'), '--hands', 'mediapipe', '--keep-hands', '--overlay'])
                m = C.load_desc(J('hands', name, 'key', 'descriptors.json'))['meta']
                lo, hi = m['colour']['h_lo'], m['colour']['h_hi']
                v = dict(key_iou=mask_iou(J('hands', name, 'key', 'mask.mp4'), J('hands', name, 'clip.mask.mp4')), hue=[lo, hi],
                         frames_with_both_hands=m['two_hands_rate'])
                res['hands'][name] = v
                inside = (lo <= hue <= hi) if lo <= hi else (hue >= lo or hue <= hi)
                check(f'real hands, {name} cloth: both hands tracked in > 90% of frames, the hue picked, keying IoU (median) > 0.9',
                      m['two_hands_rate'] > 0.9 and inside and v['key_iou']['median'] > 0.9, v)

    res['passed'] = all(c['ok'] for c in res['checks'])
    with open(J('selftest.json'), 'w') as f:
        json.dump(res, f, indent=1)
    print('ALL PASS' if res['passed'] else 'SOME CHECKS FAILED', '->', J('selftest.json'))
    sys.exit(0 if res['passed'] else 1)


if __name__ == '__main__':
    main()
