# Fukusa computer vision (`tools/cv/`)

Tools that cut the fukusa out of a lesson video, measure its shape and the hands frame by frame, split the folding into
its phases, and compare a filmed folding with ours, phase by phase. Nothing here changes the lesson; the tools read the
built page (`dist/sado-tea-room.html`) and video files. **Videos, renders, frames and masks are never committed**
(`tools/cv/.gitignore`); keep them in a work folder outside the repository (below: `/home/user/cv/work`).

| Tool | What it does |
|---|---|
| `analyse.py` | One reference clip through everything below, in one command; lists the pictures to look at. |
| `fukusa_key.py` | Keys the fukusa: green-screen video, mask video, per-frame descriptors (JSON and CSV), optional overlay video. |
| `fold_phases.py` | Splits a keyed clip into the fold phases and prints their times; can plot the descriptors with the phases. |
| `render_ours.js` | Renders our step 3 (Playwright) from any camera at a video's frame rate: natural, keyed (green) and ground-truth mask passes, plus `truth.json`. |
| `fit_camera.py` | Finds the orbit camera from which our render looks most like their clip (for `render_ours.js --cam`). |
| `compare.py` | Aligns theirs and ours (DTW), reports per-phase timing, silhouette IoU, diagonal angle and hand-to-cloth relations, and writes a side-by-side video. |
| `filmclip.py` | A screen recording or hand-held clip made steady (similarity to one reference frame, from the background only), cropped, at a constant frame rate; every frame keeps its source time. |
| `filmkey.py` | Keys one known silk colour by chroma, with a rule for the deeply shaded side; green-screen clips without and with the hands. For film where the automatic key fails. |
| `filmhands.py` | Both hands through a whole folding: landmarks on enlarged crops, joined by a body model's wrists, gaps bridged, hidden spans from palm points read off the picture. Every frame says which. |
| `film_camera.py` | The film's camera in stage metres from the four corners of one tatami mat, for `render_ours.js --cam-file`. |
| `film_measure.py` | Per frame, for a film or for our render: the cloth's outline, long edge, palms, elbows, distances in diagonals of the silk (`tracks.csv`). |
| `film_compare.py` | Table, side-by-side video and contact sheet for a folding whose parts are named and timed by hand, including parts we do not have. |
| `sabaki_phases.json` | The hand-set parts of the filmed sabaki against our step 3 (times only). |
| `sheet.py` | Contact sheet of one or several clips, to look at a key before trusting its numbers. |
| `timewarp.py`, `degrade.py`, `handsclip.py` | Test helpers: a time-warped copy of a clip; a render made to look filmed (small, blurred, noisy, drifting, compressed); a silk-coloured cloth drawn between the hands of a real photograph. |
| `selftest.py` | The whole pipeline end to end on our own render used as a stand-in reference, with pass/fail checks. |
| `cvcommon.py` | Shared code: video input/output, the shape descriptors, the normalised features, the phase list. |
| `templates_default.json` | Phase templates for `fold_phases.py`, fitted on our render from one camera (`fold_phases.py --learn`). |

## Setup

```bash
/usr/bin/python3.12 -m venv /home/user/cv/venv312          # MediaPipe 0.10.21 has wheels up to Python 3.12
/home/user/cv/venv312/bin/pip install -r tools/cv/requirements.txt
mkdir -p /home/user/cv/models && curl -L -o /home/user/cv/models/hand_landmarker.task \
  https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task
npm --prefix selector run build && node tools/build.js      # render_ours.js renders dist/sado-tea-room.html
```
ffmpeg is used for H.264 output when installed (OpenCV's mp4v otherwise). `render_ours.js` needs Playwright with
Chromium (it renders with SwiftShader, about 0.3 s a frame at 960 × 540 for the three passes). Another model path:
`--hand-model` or `CV_HAND_MODEL`.

## Running it on the reference videos

Put the videos in `/home/user/cv/videos/` (below `sabaki.mp4`, `tatami.mp4`, `usucha.mp4`). Per video, two commands:

```bash
P=/home/user/cv/venv312/bin/python; A=tools/cv/analyse.py; V=/home/user/cv/videos
# 1. contact sheets of the whole video (one tile every 2 s, stamped with its time): choose the folding's window
$P $A $V/sabaki.mp4 --name sabaki --contact
# 2. everything for that window (S, E in seconds of the video); look at the pictures it lists, read cmp/summary.txt
$P $A $V/sabaki.mp4 --name sabaki --start S --end E --teacher shizue
```
`analyse.py` writes into `/home/user/cv/work/NAME/`: `theirs/` (the key: `pick.png`, `keyed.mp4` = the green-screen
clip, `mask.mp4`, `overlay.mp4`, `descriptors.json|csv`, `sheet.png`, `phases.png`), `cam/` (our camera fitted to
their view: `best.png`), `ours/` and `ours_key/` (our render from that camera at their frame rate, keyed the same
way), and `cmp/` (`summary.txt`, `summary.json`, `phases.csv`, `warp.png`, `sidebyside.mp4`, `sheet.png`). A step whose
output exists is skipped; `--from key` (or `pick`, `cam`, `render`, `ours`, `compare`) redoes that step and all after
it, `--until key` stops early.

Look before trusting the numbers, and correct with the options below. After changing the window or an option of the
key (`--hue`, `--sv`, `--cut-threads`, `--static`, `--handedness`) add `--from pick`, so the key and all that follows are
redone; after `--phases` or `--teacher`, `--from cam`.

| What the pictures show | Option |
|---|---|
| `pick.png`: the wrong thing is tinted (kimono, obi) | `--hue H1-H2` in OpenCV hue units (0–179, may wrap): red 170-8, vermilion 0-12, orange 5-20, purple 125-160 |
| the shaded side of the cloth is missing | `--sv 40,50` (lower saturation and value floors) |
| a cord of the same colour hangs on the mask (an obijime the cloth passes in front of) | `--cut-threads PX`, PX a little more than the cord's width in pixels of the 960-wide frame (15 for a cord 10 wide); something that never moves: `--static on` |
| left and right hands are swapped (a mirrored video) | `--handedness swap` |
| the window shows only part of the folding | `--phases pinch,triangle,sail,half,ichi,tsu,pad` (names in order; default `draw` … `pad`, add `wipe` for the wiping) |
| `phases.png` / `cmp/warp.png`: a phase boundary is clearly wrong | mark the times by hand in a `phases.json` (`{"phases": [{"name": "pinch", "start": 3.2, "end": 4.4}, …]}`) and pass `--theirs-phases FILE --from compare` |
| `cam/best.png`: our view does not match theirs | `--cam THETA,PHI,R,TX,TY,TZ --fov F --from render` (see `render_ours.js` below) |
| (to compare with Urone If's hands rather than Shizue's) | `--teacher ifu` |

Notes for the three clips (written before seeing them, from their titles: check against the contact sheets):
- **帛紗さばき (割稽古)**: the folding itself. If it is shown more than once, one run per occurrence
  (`--name sabaki1 --start … --end …`). If a window starts with the cloth already in the hands, drop `draw`.
- **帛紗のたたみ方 (懐中する / 腰につける)**: folding the cloth for carrying, not the さばき, so our lesson may have
  nothing to compare with. `--until key` gives the green-screen clip and the descriptors (how the real silk hangs and
  sways) without the comparison.
- **風炉・薄茶点前**: a whole temae; the さばき is a few short windows in it (in our lesson: before the natsume and
  again before the chashaku). One run per window, with `wipe` added to `--phases` when it goes on into the wiping.

### The same, step by step

```bash
P=/home/user/cv/venv312/bin/python; T=tools/cv; V=/home/user/cv/videos; W=/home/user/cv/work/sabaki
# 1. key theirs (hands from MediaPipe); --pick-only first shows the colour picked on 16 frames (theirs/pick.png)
$P $T/fukusa_key.py $V/sabaki.mp4 --out $W/theirs --start S --end E --auto-seconds 0 --pick-only
$P $T/fukusa_key.py $V/sabaki.mp4 --out $W/theirs --start S --end E --auto-seconds 0 --overlay --keep-hands
$P $T/sheet.py $W/theirs/overlay.mp4 $W/theirs/keyed.mp4 --out $W/theirs/sheet.png --n 12 --offset S --cols 2
# 2. phases (a first guess with the default templates; compare.py refits them on our clip from their viewpoint)
$P $T/fold_phases.py $W/theirs/descriptors.json --plot $W/theirs/phases.png
# 3. our camera, fitted to their view (prints the best --cam values; best.png shows theirs against ours)
$P $T/fit_camera.py $W/theirs/descriptors.json --out $W/cam --teacher shizue
# 4. ours from that camera at their frame rate and aspect, keyed the same way
node $T/render_ours.js --out $W/ours --teacher shizue --match $V/sabaki.mp4 --cam THETA,PHI,1.25,0,0.42,0.05 --fov 30 --passes keyed
$P $T/fukusa_key.py $W/ours/keyed.mp4 --out $W/ours_key --hands-json $W/ours/truth.json --keep-hands --time-offset 9.5
# 5. compare (summary.txt, summary.json, phases.csv, warp.png, sidebyside.mp4)
$P $T/compare.py $W/theirs/descriptors.json $W/ours_key/descriptors.json --out $W/cmp --ours-truth $W/ours/truth.json
```

## A film that does not go through our phases (the filmed sabaki)

The three clips of 24 December show a real host in vermilion silk, a pinkish kimono and warm light, filmed as screen
recordings with a slow drift; the folding has parts ours does not have (the level triangle, the falling tail, the left
hand going up and down the strip). `analyse.py` would force it into our nine phases. This is the way that worked:

```bash
P=/home/user/cv/venv312/bin/python; T=tools/cv; V=/home/user/cv/videos; W=/home/user/cv/work/sabaki
$P $T/filmclip.py $V/sabaki.mp4 --out $W/film --ref 18 --crop 480,60,680,900 --person ...     # --help lists the options
$P $T/film_camera.py --out $W/camera.json --crop 480,60,680,900 --mat 1.76,0.88 --corners "..." --knees "..."   # read off a frame
$P $T/filmkey.py $W/film/clip.mp4 --out $W/key --roi 0,250,680,560 --chroma-shift 1           # a first key helps the hands
$P $T/filmhands.py detect $W/film/clip.mp4 --out $W/hands --key $W/key --every 2
$P $T/filmhands.py join $W/film/clip.mp4 --out $W/hands --anchors $W/hands/anchors.json
$P $T/filmkey.py $W/film/clip.mp4 --out $W/key --roi 0,250,680,560 --chroma-shift 1 --hands $W/hands/hands.json --overlay
$P $T/film_measure.py --clip $W/film/clip.mp4 --key $W/key --hands $W/hands/hands.json --camera $W/camera.json --out $W/measure
node $T/render_ours.js --out $W/ours --cam-file $W/camera.json --start 8.5 --end 29
$P $T/film_measure.py --clip $W/ours/natural.mp4 --key $W/ours --truth $W/ours/truth.json --camera $W/camera.json --out $W/measure_ours
$P $T/film_compare.py --phases $T/sabaki_phases.json --theirs $W/measure/tracks.json --ours $W/measure_ours/tracks.json \
   --theirs-video $W/key/keyed_hands.mp4 --ours-video $W/ours/keyed.mp4 --ours-start 8.5 --out $W/cmp
```
After a change to our folding, only the last three commands are needed; correct the `ours` times in the phases file first.

How far to trust it (measured on `sabaki.mp4`):
- **Key**: against the cloth traced by hand on eight frames of all stages, IoU 0.84 on average (0.76 on the small pad, 0.93 on
  the open triangle); the outline is 2 px off in the middle, 5 px at the 90th percentile (1 px is about 1.4 mm). The cloth is a strip
  40 px wide for half the clip, so 2 px cost much IoU. Weak: motion blur, the pinched corner between the fingers, the
  brown sleeve lining beside the pad. Warm finger tips had to be cut out by hand (`--ignore`).
- **Hands**: the right hand is detected in 87% of the frames; the left only in 27%, because the cloth hides it: 66% are palm points
  read by eye, good to 8-10 px. The body model's right elbow is wrong while that arm is stretched out.
- **Phase times**: set by hand, good to about 0.1 s. `compare.py` still runs on the parts both foldings share
  (`film_measure.py --descriptors` writes its input): silhouette IoU 0.42–0.46, with our folding of 25 December.
- **Metres**: the scale assumes a mat of 1.76 × 0.88 m; depth is not measured, so heights are read on one upright plane.
  Trust differences of heights to about 0.1 diagonal (4 cm), not better.

## What the tools measure

**fukusa_key.py** (per frame). Colour: by default picked automatically from 16 frames of the first 10 s
(`--auto-seconds`; 0 = the whole window): saturated pixels near the hands are clustered (k-means in Lab on a
hue-equalised sample), and each cluster is scored by saturation, compactness (one blob), nearness to the hands, how
often it touches a hand, how much its blob changes size (the cloth opens and folds, clothes do not) and its share of
the hands' neighbourhood. A same-hue cluster touching the winner (the shaded side of the silk) joins it, and the hue
range is then widened a unit at a time (up to 6 each way), both only while the wider key, run as it will be run, stays
on the cloth: no pixels away from it, no thin line hanging on it (a cord on the obi), no skin. The key is an HSV range with soft edges, smoothed over time (`--smooth`), with a weaker second key kept
only where it touches the strong one (hysteresis, `--weak`), morphological clean-up, hole filling, component selection
(the previous mask, nearness to the hands; pieces split by a finger are kept), then GrabCut on a band round the edge
(`--no-grabcut` to skip). `--static` leaves out pixels that keep the key's colour through the whole window;
`--cut-threads PX` trims parts thinner than PX pixels that hang on the mask (with the hue forced wide enough to take in
Shizue's obi cord, `--cut-threads 15` brings the key's median IoU over the folding back from 0.86 to 0.95). Hands:
MediaPipe's hand landmarker (21 landmarks per hand, image pixels, the person's own left/right in an unmirrored video;
labels are carried along each hand's track), or a render's `truth.json` (`--hands-json`: MediaPipe does not reliably
find our avatars' stylised hands).
Descriptors (`descriptors.json`, scalar columns in `descriptors.csv`): area, centroid, orientation and axes (moments),
bounding box, convex hull, polygon corners (≤ 8), the longest diagonal and its angle to the image vertical (0 = vertical,
+ = top leaning right), minimum-area rectangle, aspect, rectangle fill, triangle fill (largest inscribed triangle /
hull), solidity, extent, Hu moments, a fold-state label (triangle, square, rectangle, concave, polygon), the hands, and
hand-to-cloth relations (signed distance of each wrist, thumb tip, index tip and palm to the cloth edge, + inside; palm
relative to the cloth centroid; the distance and height difference between the wrists).
Outputs: `keyed.mp4` (only the fukusa, plus the hands with `--keep-hands`, on pure green), `mask.mp4` (fukusa 255,
hands 128), `overlay.mp4` (`--overlay`). The kept hands are silhouettes drawn from the landmarks, so they are rough
(on a green-screen input they are exact: everything that is not green).

**fold_phases.py**. Phases in order: draw from the obi, pinch, lift to the vertical diagonal / hanging triangle, sail
fold, palm up + half fold, 一, つ, pad on the palms, wipes. The clip is cut into exactly that sequence by dynamic
programming over all boundary placements: each phase has three sub-states with templates of the normalised features
(cloth area / the clip's largest area, |diagonal angle|, log aspect, solidity, the wrists' distance and height
difference in cloth sizes, the cloth's height and speed), plus a small change-detection term (`--lam`) and a minimum
duration. What a phase looks like depends on the viewpoint: the default templates were fitted on our render from one
camera, and `compare.py` refits them on our clip rendered from the camera fitted to the reference. `--truth` (a
render's `truth.json` or a `phases.json`) prints boundary errors and the share of time labelled alike; `--learn` fits
new templates from labelled clips.

**compare.py**. Our phases come from the render's fold clock (`--ours-truth`, exact), and our clip is cut to the
phases compared (`--phases`; `--theirs-span S,E` cuts theirs). Theirs are found twice: mapped from ours through a
global DTW of the two feature sequences (z-scored together, with the rates of change of area and diagonal), and
detected independently with templates fitted on our clip; the table's `det` column is the difference between the two
starts, a measure of how sure a boundary is. The DTW first brings both clips to one length and then charges a little
for every step off an even tempo (`--slope`), so where the cloth is held still the alignment keeps an even tempo
instead of sliding about. Per phase: durations and the ratio ours / theirs, the tempo relative to the overall ratio
(flagged beyond ±15% and 0.3 s), silhouette IoU after a similarity alignment per frame pair (shape; rotation searched
within ±27°) and under one similarity transform for the whole clip (fixed view: where the cloth is), the mean
diagonal-angle error (after removing the clip's in-plane rotation), palm positions relative to the cloth (in cloth
sizes), which hand is higher, and the ratio of the wrists' distances.

**render_ours.js**. The orbit camera of the lesson: the camera sits at
`target + r·(sin φ sin θ, cos φ, sin φ cos θ)` and looks at `target` (metres, stage space). θ = 0 is the guest's side,
straight in front of the host; θ > 0 moves round to her left (the viewer's right); φ = 0 looks straight down. Default
`--cam -0.35,1.25,1.25,0,0.42,0.05 --fov 30` (in front of her, a little to her right). The keyed and mask passes keep the
rest of the scene in the depth buffer, so a sleeve in front of the cloth hides it as in the natural pass. The page's
own animation loop is paused while frames are taken, so every frame is computed at exactly `start + k / fps` (each
frame advances the rig by `1 / fps`, as when the lesson plays). `truth.json` holds the fold clock's sub-stage at each
frame (read from the built page's `FUK_CLOCK_OUT`) and the rig's hand points projected to the image in MediaPipe's
landmark order.

## Self-test (our render as the reference)

```bash
/home/user/cv/venv312/bin/python tools/cv/selftest.py --work /home/user/cv/work/selftest   # about 25 minutes
```
`--parts same,rehearsal,hands` chooses the parts; `--skip-render` reuses the renders already in the work folder. It
prints PASS or FAIL per check and writes `selftest.json`. There are 24 checks. The numbers below are from the last full
run. The two tolerances of the time-warp check (0.15 s for a boundary, 0.25 s for a phase's duration) were set after
that run, from what it measured (0.12 s and 0.18 s); every other check passed as written:

**Part 1, the same clip twice** (Shizue, the default camera, 9.5–33.5 s, 721 frames at 30 fps). "Theirs" is the
natural render keyed by its colour; "ours" is the green-screen render keyed the same way.

| Check | Result |
|---|---|
| Key against the render's ground-truth mask, IoU median (mean) | theirs 0.960 (0.916); ours 0.964 (0.918); theirs with MediaPipe's hands 0.958 (0.910). The low end is the draw and the wipes, where the cloth is mostly hidden in a hand |
| Theirs against ours | nine phases; every duration ratio within 0.3% of 1; boundaries within 0.02 s; nothing flagged; silhouette IoU 0.92 (shape), 0.91 (fixed view); 0.95–0.98 from the pinch to the pad |
| A copy warped in time (triangle played at 0.65×, sail at 1.4×, 一 and つ at 0.8×) against ours | every phase's ratio within 0.08 of the warp applied (its duration within 0.18 s); boundaries within 0.12 s, about four frames; exactly the triangle ("ours faster") and the sail ("ours slower") flagged |
| A part of the folding only (`--phases triangle,…,pad`, `--theirs-span`) | six phases; boundaries within 0.04 s |
| Phases detected with the default templates against our fold clock | 92% of the time labelled alike; boundary error 0.24 s on average, 0.5 s at most |

**Part 2, a rehearsal of a real video.** "Theirs" is Urone If (purple fukusa, talon hands) rendered from another
camera (θ −0.75, φ 1.10, r 1.35, fov 28°), then made to look filmed: 854 × 480, blurred, noisy, colour-shifted, with a
hand-held drift, compressed hard. The colour is picked automatically, our camera is fitted, and Shizue is rendered from
it and compared.

| Check | Result |
|---|---|
| Key of the degraded clip against its ground truth, IoU median (mean) | 0.932 (0.876) |
| Camera | fitted θ −0.8, φ 1.15: within one step of the search grid (0.2, 0.1) |
| Timing (both teachers follow one fold clock, so the truth is a ratio of 1) | nine phases; boundaries within 0.04 s; ratios within 4% of 1; nothing flagged |
| Silhouettes | IoU 0.885 (shape); 0.91–0.94 from the pinch to the pad; 0.70–0.88 under one fixed view, because the camera is only approximately the same |
| Phases detected with templates fitted on our clip against the fold clock | 93% (the default templates on the same clip, in an earlier run: 84%) |

**Part 3, real hands.** A vermilion and a purple cloth drawn between the hands of a real photograph that drifts slowly
(`handsclip.py`); hands from MediaPipe.

| Check | Result |
|---|---|
| Vermilion cloth (hue 4, next to skin) | both hands tracked in every frame; hue 177–6 picked (the range passes through 0); key IoU median 0.984 |
| Purple cloth (hue 150) | both hands tracked in every frame; hue 143–159 picked; key IoU median 0.976 |

What the self-test does not show: MediaPipe finds a hand of our avatars in 90% of frames and both in 23%, so real-hand
tracking through a whole folding is untested; and the default phase templates, fitted from one camera, agree with the
fold clock only 74–84% of the time on our renders from other cameras, which is why `compare.py` refits them.

## Limits

- **Real footage**: the numbers of the self-test come from our own renders. On the first real clip
  (`sabaki.mp4`, steadied, 13–26 s) the automatic colour of `fukusa_key.py` took the pinkish kimono and the straw mat for the
  cloth, and the folding does not follow our phases; the `film*` tools above were written for that, and they need more
  setting by hand.
- The key needs the fukusa to be the most distinctive held colour; a kimono or obi of the same hue next to the hands
  can win. Check `pick.png` and `overlay.mp4`, then pass `--hue`. Very dark shading and strong highlights fall outside
  the key. A vermilion fukusa is close to skin in hue: the key then leans on saturation, so check the fingers' edges.
- A camera that sees the hanging cloth edge on (from her front-left for our folding) gives thin slivers: the key and
  the phases degrade there. `fit_camera.py` and the comparison assume a roughly level camera on a tripod.
- Phase detection uses templates fitted on our own folding; a real teacher's timing, hand positions and cloth differ,
  so read the plots and correct the phase times by hand (`--theirs-phases`) when they look wrong.
- The silhouette measures compare outlines, not the cloth's surface: folds inside the outline, the drape and the sway
  of real silk show in the green-screen clips side by side, not in the IoU.
- MediaPipe finds real hands well but rarely our avatars' (stylised fingers, Ifu's talons): ours use the rig's exact
  hand points (`--hands-json`).
