# Simulated participants

A simulated participant goes through the whole tea-room lesson the way a learner does and writes down what was confusing
or broken. It is a **pre-test**: it finds problems early and cheaply, before real people are asked to give their time.

**It does not replace a study with real learners.** A simulated participant is not a person. It cannot hear, it does not
get bored, it does not feel whether the room is pleasant, and it does not misunderstand things the way people do.
Everything it reports is a recorded fact: a screenshot, a caption, a measured time, or a fact about the page. Treat its
findings as a list of things to look at, and its questionnaire answers as estimates from recorded events, never as
opinions of users. The same quiz and questionnaire are laid out for real participants in
[participant-questionnaire.md](participant-questionnaire.md), so that a small study with classmates can be run in exactly
the same way and compared.

## What it does

`tools/virtual-participant.js` opens a built lesson in a browser and plays one of five personas
(`tools/participant/personas.json`):

| Persona | Who |
|---|---|
| `first-timer` | An exchange student who has never seen a tea ceremony. Laptop, mouse, Shizue in English, voice on. Waits for each spoken line, opens a question in most steps, follows instructions literally. |
| `phone-hurry` | A student on a phone on the train. Touch, voice off (captions only), Urone If. Taps Next as soon as they think they understood; gives up on anything that takes more than about 10 seconds to work out. |
| `japanese-listener` | A Japanese first-year student. Laptop, mouse, Shizue with Japanese narration. Uses Repeat and the pose pictures in the fukusa step. |
| `keyboard-large-text` | A learner with low vision. Keyboard only, 150 % zoom, reduced motion. Needs a visible focus mark and keyboard access to everything, including whisking and drinking. |
| `tea-club` | A tea-club member with two years of Urasenke lessons. Desktop, every viewing aid, Urone If first, then step 3 again with Shizue. |

The rules it works under:

- **It perceives only what a learner can.** Text and controls that are visible and not covered (worked out from the
  page's layout: bounding boxes, visibility, what lies on top at a point), captions, on-screen hints, screenshots, and
  whether speech is playing.
- **It acts only through real input.** The mouse, a finger or the keyboard at a place on the screen. It never calls a
  function of the page. The keyboard persona reaches every control with the Tab key.
- **It finds its way by what the page says.** Button labels, captions and hints, not element names, so the same tool
  works on the live site, on a development build and on later builds. When nothing on screen says what to do next, that
  is a finding: the participant waits for as long as its persona is patient, writes down "stuck: nothing told me what
  to do", and only then starts trying controls, the most noticeable first, noting every click that changes nothing.
- **It runs in real time**, because a learner's pace matters. `--fast` shortens the waits and is for smoke tests only.
- **The page's debug hook is read only as ground truth.** Where the page has `window.__sado`, the positions of the
  instructor's hands and of the utensils are projected to the screen and logged beside the learner's view, to check
  whether a panel covers them. Those values are never used to decide or to act, and the tool works without the hook.

Three things are stand-ins, because the test machine lacks what a learner's device has. Each is written into the log:

- **A display that keeps up.** A headless browser draws the 3D room in software, a few frames a second, and the lesson
  moves forward at most 0.05 s per drawn frame, so it would run at a third of its speed. The tool therefore runs the
  page's own animation callback often enough for the lesson clock to keep wall-clock time, and lets the picture itself
  be drawn only a few times a second. `log.json` records the achieved clock rate; if it falls below 90 %, the findings
  say so. `--no-pacer` switches this off.
- **A browser voice.** A headless browser has no speech voices. For lines that the page gives to the browser's own
  voice (Urone If on the public site, the guest's phrases), a silent stand-in "speaks" for as long as a real voice would
  need at a nominal rate (170 words a minute in English, 7.5 morae a second in Japanese). Their timing is plausible;
  nothing is known about how they sound.
- **The 3D library and the fonts.** `three.min.js` is served from `vendor/` instead of the CDN, and web fonts are not
  loaded (the published site does not load them either), so text is in the fallback fonts.

Other limits worth knowing: it does not recognise 3D objects, so where the page says "tap the glowing item, or use the
button" it uses the button; it finds the bowl for whisking by the colour of the tea in a screenshot; it reads a caption
at a fixed speed and never re-reads; one run is one path through the lesson, not a sample of users.

## Running it

Build the lesson first (`npm run build`), then:

```bash
node tools/virtual-participant.js dist/sado-tea-room.html --persona first-timer --out /path/to/out/first-timer
```

or `npm run participant -- dist/sado-tea-room.html --persona phone-hurry --out /path/to/out/phone-hurry`.

| Option | Meaning |
|---|---|
| `<page.html or URL>` | A built page on disk, or an address such as the live site. |
| `--persona <id>` | One of the five ids above. |
| `--out <dir>` | Where the outputs go. Keep it outside the repository: reports, recordings and screenshots are not committed. |
| `--speed 1` | The participant's own pace: 2 reads and decides twice as fast. The lesson itself always runs in real time. |
| `--max-minutes 40` | Stop after this long (recorded as a finding). |
| `--fast` | Smoke test: no waiting to read or listen, Next after the first caption of a step. Takes about two minutes. Timing findings from such a run mean nothing. |
| `--no-pacer`, `--voices en-GB,ja-JP`, `--real-voices`, `--verbose` | See the header of the tool. |

A real-time run takes 8 to 20 minutes, depending on the persona.

## Reading the outputs

| File | What it is |
|---|---|
| `report.html` | Start here. One page for the run: the findings with their screenshots, the guest's tasks, the sound, every caption line with its times, the time line and all screenshots. |
| `findings.json` | The automatic findings. Each has a severity, the line that was used (`threshold`, set for this persona), the measured value, the time, the step and a screenshot. `summary` holds whether each step and the end card were reached, the total time and the tasks of "Your turn". |
| `packet.md` | The visit told in the first person, in order ("I saw…, speech started…, I tapped… because…"), with 40 to 70 of the screenshots and the sound described in plain words. It holds nothing a learner could not have seen or that was not measured, and nothing that says which version of the lesson it was. It is everything a persona reader is given (see below). |
| `log.json` | The full time line: what appeared (caption lines with their time on screen, hints, panels, step changes), what was played (each narration line: start, end, cut off or finished, delay from its caption), what the participant did and why, every screenshot, and the ground-truth samples. |
| `shots/NNN.png` | Screenshots, at most 1000 px wide: at every decision, at every new caption line and every 5 s while waiting. A red ring marks where the participant clicked or tapped; a red line shows a whisking stroke. |
| `audio/` | The recorded clips the page played and three samples of the signal that reached the audio output. |

What is measured, and against which line:

- **Stuck moments and dead clicks.** No cue for longer than the persona's patience; a click, tap or key press after which nothing visible changes within 1.8 s.
- **The guest's tasks.** For every stage of "Your turn": the time from the instruction appearing to the right action, how it was done, and attempts without effect.
- **Caption time.** How long each line stayed on screen (when the page took it away, not the participant) against the time this persona needs to read it.
- **Narration.** Lines cut off by the persona's normal behaviour, lines cut off by the page itself, caption lines that were never spoken, two voices at once, lines that carried no sound.
- **Sound.** For recorded clips: loudness in LUFS (measured with ffmpeg) of the signal the page actually played, against −16 LUFS, a common target for speech on the web; bitrate; and the delay from caption to first sound. In plain words, for example "about 11 dB quieter than the usual level for speech".
- **Text.** Text smaller than 12 CSS px; caption contrast below 4.5:1, measured between the text colour and the pixels really drawn behind it in the screenshot (the caption panel is see-through over the 3D room).
- **Touch.** Controls smaller than 44 × 44 px (touch personas), and which of them the participant had to use.
- **Keyboard.** Controls never reached with Tab, controls without a visible focus mark, controls without a name (keyboard persona).
- **Layout.** Visible controls covered by something else, controls that can be seen but not pressed, sideways scrolling, text cut off.
- **Hands and utensils.** How often the instructor's hands, or the item the guest is asked to use, lay under a caption or a panel (needs the page's debug hook; marked as ground truth).
- **The page itself.** Console errors, steps reached, end card reached, total time.

The machine this runs on is usually busy, and software drawing is slow. Prefer the measures that do not depend on frame
rate (counts, what was covered, what was reachable, sizes, contrast, loudness), and run once more before treating a time
as a problem.

## Checking the tool itself

```bash
node tools/virtual-participant-test.js dist/sado-tea-room.html
```

serves copies of the build with one seeded fault each (the Next button hidden, captions removed after 0.3 s, the
whisking instruction removed, a control shrunk to 20 px, pale captions, a box over the Drink button, silent narration
clips), sends the participant through them with `--fast`, and checks that each fault produces its finding and that the
unpatched build does not. It takes about ten minutes and is not part of `npm test`.

## Handing a packet to a persona reader

The automatic findings cover what can be measured. For the rest (was the fukusa fold followable? would this learner
know how to behave as a guest?) a packet can be given to a reader who answers the quiz and the questionnaire as that
persona: a classmate, or an AI assistant. The reader gets **only** `packet.md` and its pictures, the persona's
description, and the questions. They do not get the source code, the automatic findings, or the name of the build, so
that two builds can be compared blind.

Give the questions without their answer keys: from `tools/participant/quiz.json` only `id`, `question` and `options`;
from `tools/participant/questionnaire.json` the items and the scale, plus the `forSimulated` notes when the reader is an
AI assistant. Score the quiz yourself afterwards with the keys.

A ready-made prompt for an AI assistant (fill in the three places in angle brackets):

```text
You are going to answer as one participant of a usability pre-test of a browser lesson about the Japanese tea ceremony.

WHO YOU ARE
<paste the persona's "who" text from tools/participant/personas.json>

WHAT YOU KNOW
The folder <path to the run's output> contains packet.md and the pictures it refers to (shots/NNN.png). The packet is a
record of your one visit to the lesson: what was on your screen, what you did and why, what was played, and times that
were measured. Read all of packet.md and look at every picture it shows.

RULES
1. Use only the packet and its pictures. You have never seen this lesson's source code, other versions of it, or any
   other description of it. If you know something about the tea ceremony from elsewhere, do not use it: answer from
   what this visit showed you. (If your persona would know it anyway, say so in one clause and still mark what the
   lesson itself showed.)
2. You are a simulated participant, not a person. You cannot hear, and you have no feelings about the lesson. Where a
   question asks how something felt or sounded, follow the note given with that question: answer from the measured
   facts in the packet, or answer N/A.
3. Stay in character for pace and attention: if the packet shows that you pressed Next before a line was finished, or
   that a caption was gone before you could read it, then you did not take that line in, even though its words are
   printed in the packet. Mark such lines as missed and do not use them to answer.
4. For every answer, give the evidence: the time or the picture number in the packet. If the packet does not show it,
   say "not shown" (in the quiz: option e).
5. Do not guess which version of the lesson this is, and do not comment on how it could have been built.

TASKS
A. Quiz. For each question give one letter (for M1 the order), one sentence of evidence, and "missed" if rule 3 applies.
<paste id, question and options of every question from tools/participant/quiz.json; no keys>

B. Questionnaire. For each statement give a mark from 1 (strongly disagree) to 5 (strongly agree) or N/A, and one
   sentence of evidence from the packet. Then answer the three open questions in a sentence or two each.
<paste the scale, the ten SUS items, the ten project items with their forSimulated notes, and the open questions from
 tools/participant/questionnaire.json>

C. Observations. List up to eight things in this visit that were confusing, misleading or broken for you, most serious
   first. For each: what happened, where (time or picture), and why it matters to someone like you. If your persona
   knows the tea ceremony, add anything a tea teacher would call wrong or misleading, and say what in the packet shows
   it. Do not list anything you cannot point to.

Answer as JSON: { "quiz": [{ "id", "answer", "evidence", "missed" }], "sus": [{ "id", "mark", "evidence" }],
"project": [{ "id", "mark", "evidence" }], "open": [{ "id", "answer" }], "observations": [{ "what", "where", "why" }] }
```

How to use the answers:

- **Quiz.** Score with the keys (`key`, or `keys` for the build that was used). Report making out of 10, drinking out of
  8, and the number of "not shown" and "missed" answers. A low score with many "missed" points at pace; a low score with
  many "not shown" points at content the lesson did not get across.
- **SUS and the ten statements.** Report them as *estimates from recorded events*, per persona, with their evidence
  sentences. Do not average them with answers from real participants, and do not present them as user ratings.
- **Observations.** Check each one against the picture or time it names before repeating it. An observation that
  cannot be traced to the packet is dropped.
- **Comparing two builds.** Run the same persona on both, give each packet to a separate reader who does not know
  which is which, and compare the quiz scores, the automatic findings and the traced observations.
