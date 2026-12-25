# Sado Tea Room — project overview (start here)

This is a browser tea-ceremony (sado, Urasenke-style usucha) lesson made for an English Project Lab. It is the browser
version of a VR "AI tea-master avatar" project, for people without a headset. The page UI is English (British spelling).
Choose **Shizue-sensei** or **Urone If** and press **Next** to open the introduction. Pick **English** or **Japanese** under **Narration language** and use **Hear the greeting** to preview the voice. Press **Enter the tea room** to start. The default is English for Shizue and Japanese for Ifu, with English subtitles when listening in Japanese.

Shizue's scripted speech comes with Kokoro Emma recordings in English and VOICEVOX:冥鳴ひまり recordings in Japanese. Choose **Automatic** to hear them. Browser voices are also available from the Voice menu.

Recordings play through a single Web Audio output. It stays awake while the voice is on, so Bluetooth, HDMI and projector speakers do not cut off the start of each line. Every clip is played at the same speech loudness, and a line that is cut off (Next, Back, Repeat, a new line) fades out over 30 ms instead of clicking. **Voice volume** in Settings has four steps: **Quiet**, **Normal**, **Louder** and **Loudest**. Normal is already standard speech loudness (about −15 dBFS RMS). Above it the limiter keeps the voice clean, so Louder adds only about 2–3 dB and Loudest about 3–4.5 dB; for more, turn up the computer or the speakers. Browser voices do not go above Normal.

On iPhone and iPad, iOS 16.4 and later play the narration in silent mode. Older versions mute Web Audio in silent mode, so there the page plays a silent sound alongside the narration, which lifts the mute (this has not been tested on a device). If the narration is still silent on an older iPhone or iPad, turn silent mode off.

- **Finished page:** `dist/sado-tea-room.html` is a single HTML file. Open it in Chrome or Edge.
- **Instructor choice:** **Shizue-sensei**, the tea room's original host, or **Urone If (虚音イフ)**. The selected instructor performs the ceremony as a full-body 3D avatar and narrates the lesson.
- **The lesson:** 9 steps (greet → purify → … → serve), pose pictures, a Q&A drawer, tap-a-utensil names, and a guest part
  where the user whisks and drinks.

## Folder map

| Path | What it is |
|---|---|
| `src/shell.html` | HTML and CSS shell of the page (header, intro/selector host, captions, drawers, engine panel). |
| `src/js/NN-*.js` | Page logic, concatenated in filename order inside one IIFE by the build. Main files below. |
| `src/data/<id>-script.json` | One English or bilingual lesson script per instructor. Schema below. |
| `src/data/shizue-{en,ja}-audio.json` | Shizue's rendered MP3 clips keyed by the exact text sent to each speech model. |
| `art/final/`, `art/ifu/` | Drawn SVG portrait and `spec.json` (palette, face metrics, style) for Shizue and for Urone If. `art/SPEC.md` is the drawing contract. |
| `vendor/three.min.js` | Three.js r128, used by the tea room. |
| `selector/` | React 18 + TypeScript + Tailwind 3 + React Three Fiber instructor selector. It builds to `selector/dist/selector.iife.js` and `selector.css`, which are inlined into the page. |
| `tools/` | Node build and test tools (Playwright). |
| `docs/roster-contract.md` | Instructor roster, speech behavior and integration notes. |
| `docs/teachers-contract.md` | The earlier spec (two teachers, Urone If's voice rules, script schema, TTS behaviour). |
| `ref/` | `uroneif-official.png` (official Urone If art, used as the look reference), `uploaded.html` and `current.html` (the two original versions this project was built from). |
| `EVALUATION.md`, `NOTES.md`, `shots/` | Local evaluation, working notes and screenshots, excluded from the repository. |

### Main page modules (`src/js/`)
- **`00-setup.js`:** renderer, scene, lights, cameras. The stage is mirrored (`MIRROR`) so the kettle is on the host's left.
- **`05-teachers.js`:** `TEACHERS`, `TEACHER`, and the helpers `teacherLines(i)`,
  `teacherQs(i)`, `teacherSays(key, k, fallback)`. The choice comes from `#teacher=<id>`, then localStorage `sado.teacher`.
- **`06-tts.js`:** Shizue's bilingual recordings, browser Web Speech, and optional local voice engines. Includes voice profiles, the sentence queue, `yomi` text, and engine status. It also runs the narration output: one AudioContext, a keep-alive while the voice is on, clips decoded ahead and levelled, and the Voice volume.
- **`20-rig.js`, `21-host.js`, `23-avatar.js`:**
  - **20-rig:** a human skeleton (158 cm, fixed bone lengths, 2-bone IK, automatic leaning, collision with the body, lap and utensils).
  - **21-host:** grip points on the utensils.
  - **23-avatar:** `makeAvatar(teacher)` builds the 3D body, with the drawn face projected onto the head. Urone If's official look is
    built here: beak mask, fur, cape, wing sleeves, talon hands, bird leg and lion leg, tail, and the hat set down on the tatami.
- **`30-utensils.js`, `40-choreography.js`:** the utensils, and the 9 `STEPS` (timed holds, poses, lines and questions).
- **`41-fukusa.js`, `42-cloth.js`:** the fukusa. 41 is the fold chain, the hand plans and the settle against the hands; 42 plays back the
  baked cloth physics (`src/data/fukusa-cloth.json`, made by `tools/cloth/`) on top of the fold chain. See "Fukusa" below.
- **`50-player.js`:** UI, the selector mount (`SadoSelector.mountSelector`), teacher switching, voice controls.
- **`55-poses.js`, `60-pointer.js`, `70-guest.js`, `90-main.js`:** pose strip, pointer/whisk game, guest part, main loop.

## Build and test
Use Node.js 24 and npm from the project folder.

```bash
npm run setup
npm run typecheck
npm test
npm run build
npm run preview
```

The preview listens at `http://127.0.0.1:8777/`. The build writes the local lesson to `dist/sado-tea-room.html` and the static site to `dist/online/`. Both include Shizue's recordings. Ifu uses a browser voice on the public site and can use COEIROINK v2 with the Urone If model installed on the same PC in the local lesson.

For GitHub Pages, push the project source, select **GitHub Actions** under **Settings → Pages**, and manually run **Deploy Sado Tea Room to GitHub Pages** from the default branch. The workflow publishes `dist/online/`. See [GitHub's publishing guide](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site).
- `/*@TEXT:path@*/` tokens in the JS are replaced by the file's text as a JSON string. A missing file stops the build unless
  you pass `--allow-missing`.
- The build also inlines `selector/dist/*`, which is already built and included. After editing `selector/src`:
```bash
cd selector && npm install && npm run typecheck && npm run build && cd .. && node tools/build.js
```
Tests (they need `npm i playwright` or a global Playwright with Chromium):
```bash
node tools/flow-test.js dist/sado-tea-room.html --teacher shizue      # full click-through; must end with ERRORS []
```
```bash
node tools/flow-test.js dist/sado-tea-room.html --teacher ifu
```
```bash
node tools/audio-probe.js dist/sado-tea-room.html --lang en,ja      # narration output with the voice on: one AudioContext, keep-alive, one source per line, a cut line fades out (measured on the real output)
```
```bash
node tools/audio-probe.js dist/sado-tea-room.html --steps            # every step's first line, the line after a pose-picture jump and the guest-part lines were decoded before they were due
```
```bash
node tools/audit.js dist/sado-tea-room.html --teacher ifu            # bone lengths constant, reach shortfall 0.0 cm
```
```bash
node tools/check-script.js src/data/ifu-script.json                  # script schema and timing check
```
```bash
node tools/shot.js ...                                               # screenshots (see header comment)
```
Each flow test takes about 4–5 minutes on a slow CPU. Debug hooks: `window.__sado` (e.g. `__sado.go(step, t)`,
`__sado.setTeacher(id)`).

Shizue's recordings are made with `tools/render-shizue-en.py` (Kokoro) and `tools/render-shizue-ja.mjs` (a local VOICEVOX engine). The header of each file lists its commands. Both set every clip to −16 LUFS and encode it as MP3, 48 kbps, 24 kHz; `--only-missing` renders only the lines that have no clip yet. The Japanese clips were made with VOICEVOX 0.26.2, style 14.

## Characters (see `selector/src/data/characters.ts` and `docs/roster-contract.md`)
| id | Name | Engine | Gender | Role |
|---|---|---|---|---|
| shizue | Shizue-sensei 静江先生 (Tea Room original) | Browser | female | performer, English lines |
| ifu | 虚音イフ Urone If | COEIROINK | male + `neutralPresentation` | performer, Japanese lines |

- Gender and presentation metadata stay internal for instructor ordering and voice selection. The selector hides the labels and shows the whole roster.
- **3D:** each character has `model3dUrl` (.vrm/.glb, currently all `null`, since no licensed files are available) →
  procedural bust (`selector/src/models/<Name>Bust.tsx`, shared kit `kit.ts`) → 2D fallback.

## Script schema (`src/data/<id>-script.json`)
- **Spoken unit:** Shizue uses `{en}`. Ifu uses `{ja, en, yomi}`. `yomi` is the Japanese the TTS reads, with words a TTS might misread
  rewritten in kana.
- **Fields:**
  - `steps[9].lines`: `[[t, unit], ...]`, with the same count and the same times `t` as `STEPS` in `40-choreography.js`;
  - `steps[i].qs`: `[[{ja,en} question, unit answer], ...]`;
  - `guestIntro[3]`, `guestDrink[9]`, `whiskDone`, `greeting`;
  - `card {role, personality, traits[]}`.
- **Timing rule:** a line's kana count must be at most (gap to the next line) × 6.5.
- **Tea facts must not change between characters.** They follow the lesson choreography. Examples: 1.5 scoops ≈ 2 g matcha, ≈ 60 ml water at ≈ 80 °C, whisk in an "M" shape, and the bowl
  turned clockwise before serving.

## Character-voice rules (do not go out of character)
- **Urone If:**
  - A polite but shady gentleman who jokes and then takes it back (「取り込んでしまいますぜ。…なんて、冗談で御座います」).
  - Calls himself a monster made of data (griffin and nue motifs). Loves imitating human jobs; today he plays the tea teacher.
  - First person あたくし; calls the user あんた様. Endings 〜で御座います / 〜ですかい. Avoids loanwords.
  - At most 3–4 jokes in the lesson, never during the bows, and never mocking the ceremony.
  - In the tea room he takes his hat off and keeps the mask on.
- **Shizue-sensei:** calm, warm and precise. Explains each step in plain English.
- Any character or script change should be re-checked for voice and tea facts. EVALUATION.md records the checks done so far.

## Known limits and things not verified
- Narration waits for complete synthesis and speech before the next cue, including the final line of a section.
- Guest drinking restores visible tea, lowers its level over three sips, and automatically enables **Look into bowl**. Other camera buttons or dragging return to free viewing.
- Tests: `node tools/teachers-test.js`, `node tools/narration-test.js`, and `node tools/drink-view-test.js`.
- **Fukusa.**
  - **At the obi.** The 27 × 30 cm silk is worn at the left hip as a diagonal triangle folded in two: over the top of the obi for Shizue, under the lower edge for Urone If.
  - **Opening it.** The left index and middle fingers draw it out near the near-left corner, leaving a short tail. The right hand comes over the left with the back of the hand up and the forearm level, and pinches 3 cm inside the far-right corner between the thumb and the side of the index finger. It lifts while the left wrist turns over. The packet opens until the diagonal stands vertical, right hand above and left hand below, with the cloth hanging from it as a triangle. The hanging cloth is turned 15° to her left of straight ahead, so the right forearm, coming across from her right elbow, can hold the corner without bending the wrist.
  - **Folding.** The left hand takes the middle of the right edge and folds the loose sail over, then puts its thumb on the exact centre and turns the palm up. The right hand folds the far corner down onto the near corner over the thumb, draws the stroke 一 with the index finger and curls the tail under (つ). The result is a 10 × 10 cm pad held on both palms.
  - **Wiping.** The left hand goes to the knee and the right hand wipes the natsume lid in a こ shape. For the purification the natsume stands just in front of her right knee; it is moved to its usual place at the end of the step. The cloth is folded again onto the left palm for the three chashaku wipes (the scoop lies on the bowl with its node end toward her right hand), then returned to the obi. No snap (塵打ち) is made.
  - **How it is modelled.** The silk is a target-guided soft cloth: exact rounded folds plus a deterministic settle against the hands, lap and sleeves. Each hand follows a plan made of sub-steps that blend into one another, so no hand or cloth jumps; the rig moves the wrist so the planned fingertip, pinch or clamp lands on the cloth even where the wrist cannot turn the hand as far as planned. While the cloth is handled the hands follow the plan without lag, so seeking, pose pictures and Master's view show the same shape as playing.
  - **Cloth physics.** Between the lift and the finished pad of the first folding (12.9–26.55 s of the step) the page adds baked cloth physics to the fold chain. Settings → **Cloth physics: on/off** switches it (remembered in `sado.clothPhysics`); `#cloth=off` in the address and `__sado.cloth(false)` switch it off too, and `__sado.cloth.stats()` reports its state and cost.
    - **What it is.** An offline simulation (`tools/cloth/solver.js`: XPBD, a 1 cm mesh of 1172 points, 24 substeps per 1/60 s, 25 g, threads that hardly stretch, a soft bias, weak bending, layers that collide with each other, the lap, the trunk and the floor) is run on the hand movements recorded from the built page (`tools/cloth/record.js`). The cloth is guided to the fold chain: weakly (2.5 Hz) where it hangs free, strongly near any part of a hand and where layers are stacked at the end of a sub-step. (The right hand counts for nothing while it only passes above the hanging end: it does not lift the cloth.) `tools/cloth/bake.js` turns what the simulation adds into a smooth displacement of the space around the cloth (a lattice of 18 × 10 × 5 nodes, 56 modes, 60 values a second, about 240 KB), so layers that lie on each other move as one and cannot pass through each other.
    - **What it shows.** The part of the folded cloth that reaches beyond the left palm droops, by about 3 cm at its corner: from 20.4 s until the far corner is brought down (21.9–23.0 s), and again while the right index draws 一, until it curls the end under (23.7–25.2 s). The second time it comes up slowly by about 1 cm before the index hooks it, because the index's movement is authored for a level end. The corner is level when the far corner is laid on it; the palm sinks to it meanwhile, so in the room it stays where it is. The hanging triangle moves by less than 1 cm: it is held taut and upright, so its own weight acts in its plane. Part of that small movement is also held back, down to about a quarter (a seventh for a moment at 17.4 s, as the left hand takes the edge), because the triangle's layers would otherwise cut into each other or into the hand. The mean displacement over the window is 1.3 mm.
    - **What it does not do.** It does not make the folding better: the order, the timing, the hand poses and the places of the creases are authored, as before. There is no free sway. Near a hand the cloth is the fold chain (the hand plans were authored against it), and the settle's push-out is still the only hand collision. The draw from the obi, the pad, the wiping, the obi packets and the whole second folding are the plain fold chain. Nothing is simulated in the page and the cloth is not interactive. A real fukusa held by two corners would not keep the wide triangle of the lesson at all: at realistic stiffness the simulation lets it fall into a narrow curtain, so that shape stays guided. The cloth is one sheet with averaged properties (no lining, no わ edge, no slipping in the grips), and its material values are estimates.
    - **Seeking.** The layer itself is a pure function of the step time. In Motion: pictures (the default) the whole cloth is identical however a moment is reached: playing, seeking, pose pictures, Master's view. In Motion: smooth the arms lag a little, which can move the cloth near the hands by up to about 2 cm after a seek, with or without the layer. Outside the window, or switched off, the page draws exactly the cloth it drew before. Switching it draws the open step's pose pictures again.
    - **Re-baking.** The track only fits the choreography it was made from. After any change to the first folding (its timing, the cloth's place, the hand plans), the rig's arms and hands or the cloth mesh, build the page, then run `node tools/cloth/record.js shizue`, `node tools/cloth/record.js ifu` and `node tools/cloth/bake.js` (about 6 minutes). If the folding's timing has changed, first move the step times the bake holds with it: `CFG` at the top of `bake.js` and the few times written out below it (12.45, 16.35, 20.5, 21.6, 23.05, 24.05, 26.3 and their neighbours), `HANGS` in `lib.js`, and the loose end's moments in `tools/fukusa-test.js` (21.6, 24.2 and 24.95 s). The bake refuses to write a track that fails its gates for either teacher: no layer order changed on any test ray, no more triangle pairs cutting through each other than the fold chain has, no deeper into a hand than the fold chain plus 0.5 mm, held points within 1.5 mm of their fingers, no edge strained by more than 3 %, at most 1.5 cm of movement and 6 mm of change in the displacement per 1/60 s, a 4 cm cap, a hanging end that neither bobs (2 mm) nor lifts itself (5 mm in 0.1 s; 7 mm in all the first time it hangs, 12 mm the second), the end no more than 2.5 mm further from the index that hooks it than in the fold chain, and nothing outside the window. Where a gate fails the displacement is reduced: locally, or over the whole time the end hangs, so that the correction does not show as a movement. A stale track is caught when the page loads, by a fingerprint of the cloth's shape and place and of both hand plans at 24 moments; the page then says so in the console and draws the plain fold chain. A missing or damaged track does the same. The fingerprint does not see the rig itself (arm and finger lengths), nor the second folding, which the track does not reach.
    - **Not compared with real footage.** The reference videos could not be reached when this was built, so the cloth's motion has not been compared with a real teacher's.
  - **Sources.** The sequence follows Urasenke practice notes (warigeiko pages and videos, read only as search summaries). Hand angles, heights and timing are modelled. [Video reference](https://www.youtube.com/watch?v=kmw29BVt_bs).
  - **Checks.** Run `node tools/fukusa-test.js` to check folds, pinches, layer order and seeking, and the cloth layer (the track loads and fits the folding, a stale or damaged one is refused, the same moment gives the same bits after any seek, the loose end hangs lower by the right amount and never lifts itself, the drawn cloth and its shading are the layer's, nothing outside the window, cap, continuity, layer order, cost). Running times are printed and only fail on a gross excess; `--timing` holds them to their budgets on a quiet machine. `--browser dist/sado-tea-room.html` also checks, for both teachers and with the cloth physics on and off, the real fingers on the cloth, every finger capsule against the cloth, and the drawn cloth's and wrists' continuity at 60 fps (including the hand-overs to the tracks), and a jump back to 8 s followed by play.
- Lesson controls and key poses are under the Settings gear; questions remain at the bottom. Folding pose replays open a camera framing the hands and silk.
- The instructor list shows all characters without gender labels. The metadata still guides its order and browser voice matching.
- For static hosting, build the selector and run `node tools/build.js --public`. Upload the contents of `dist/online` together, with `index.html` at the site root. That copy ships its own Three.js file and credits.
- Settings provides **Master's view** (her own eyes, a 60° lens) for inspecting the folding sequence. The fingers are placed on the cloth by the same finger kinematics the avatar draws; arm heights are modelled.

- The official Urone If profile page (hasewoalice.wixsite.com/uroneif/profile) could not be read from the build environment.
  His personality comes from the owner's description and his look from `ref/uroneif-official.png`.
- Ifu's COEIROINK voice requires the engine and model on the same PC.
- Not tested on real GPUs or real phones (headless Chromium only).
- `node tools/collision-audit.js 0.4` samples both performers throughout the eight demonstrations. The audit estimates intersections and excludes planned contacts. Some brief sleeve catches and right-arm overlap during ladling remain.
- The local lesson shows the COEIROINK credit when used. See [Urone If's terms](https://hasewoalice.wixsite.com/uroneif/terms-of-use) for the fan interpretation.
