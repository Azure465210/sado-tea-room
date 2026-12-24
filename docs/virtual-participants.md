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

Every number a persona is run with (reading speed, patience) and every line a finding is judged against has a note in
`tools/participant/personas.json` under `sources`: either the published source, or the plain statement that it is this
tool's own assumption.

The rules it works under:

- **It perceives only what a learner can.** Text and controls that are visible and not covered (worked out from the
  page's layout: bounding boxes, visibility, what lies on top at a point), captions, on-screen hints, screenshots, and
  whether speech is playing.
- **It acts only through real input.** The mouse, a finger or the keyboard at a place on the screen. To act, it never
  calls a function of the page. (To observe, it does: see the debug hook below.) The keyboard persona reaches every
  control with the Tab key.
- **It finds its way by what the page says.** Button labels, captions and hints, not element names, so the same tool
  works on the live site, on a development build and on later builds. A button is pressed because its words fit what
  the page asks for, never because it is the only one in sight; switches that open or close something (a list of
  gestures, a settings panel) are not taken for the button of a task. In "Your turn" the participant first does what
  the instruction names (whisking, when the page speaks of the pointer or the arrow keys), and gives a button up after
  two presses that did not move the task on. When nothing on screen says what to do next, that is a finding: the
  participant waits for as long as its persona is patient, writes down "stuck: nothing told me what to do", and only
  then starts trying controls, the most noticeable first, noting every press that changes nothing.
- **It stays in the lesson.** A link that goes to another site or opens a new tab is seen, measured and written down as
  "a link that leaves the lesson (not followed)", and it is never among the controls the participant tries. Behind that
  rule is a second lock: every request to another host is refused and logged, and a new tab is closed at once. A window
  that the participant opened is left by the control whose words say so ("Back to …", "Close", "Done"); that is not
  counted as being stuck.
- **It tries the demonstration buttons by what they say.** Where the page offers to show a gesture another way ("Watch
  avatar", "Watch video"), the personas with the `demonstration` aid press the button and record what it gave: whether
  the picture and the caption changed, or, for a window, whether it holds a video (its length, whether it plays), only
  a link that leaves the lesson, or nothing. A window whose button says "video" and that shows none is a finding.
- **It runs in real time**, because a learner's pace matters. `--fast` shortens the waits and is for smoke tests only.
- **The page's debug hook is read only as ground truth.** Where the page has `window.__sado`, the tool calls its
  read-only functions about once a second, and the positions of the instructor's hands and of the utensils are projected
  to the screen and logged beside the learner's view, to check whether a panel covers them. Those values are never used
  to decide or to act, and the tool works without the hook. Samples taken while a window or panel that the participant
  itself had opened was in front are left out.

Three things are stand-ins, because the test machine lacks what a learner's device has. Each is written into the log:

- **A display that keeps up.** A headless browser draws the 3D room in software, and the lesson moves forward at most
  0.05 s per drawn frame, so it would run at a third of its speed. The tool therefore runs the page's own animation
  callback 24 times a second, so that the lesson clock keeps wall-clock time, and lets the picture itself be drawn
  about once a second (0.6 to 1.5 times a second were measured on the four-core test machine). To do that, the tool
  **replaces the page's clock** (`performance.now` and the time given to animation callbacks) by its own; any time the
  page itself prints or logs is therefore in seconds of that lesson clock, which equal real seconds only while the
  machine keeps pace. `log.json` records the achieved clock rate and the longest standstill for every five seconds
  (`frames`), and the load of the machine every ten seconds (`machine`). `--no-pacer` switches this off.
- **A browser voice.** A headless browser has no speech voices. For lines that the page gives to the browser's own
  voice (Urone If on the public site, the guest's phrases), a silent stand-in "speaks" for as long as a real voice would
  need at a nominal rate (170 words a minute in English, 7.5 morae a second in Japanese). Their timing is plausible;
  nothing is known about how they sound.
- **The 3D library and the fonts.** `three.min.js` is served from `vendor/` instead of the CDN, and web fonts are not
  loaded (the published site does not load them either), so text is in the fallback fonts.

Other limits worth knowing: it does not recognise 3D objects, so where the page says "tap the glowing item, or use the
button" it uses the button; it finds the bowl for whisking by the colour of the tea in a screenshot (looking only where
nothing lies over the 3D picture, aiming at the part of the tea that a press really reaches, then just above the bowl,
then elsewhere on the picture, before it records the task as blocked); it takes about a second to make a screenshot
before each press, so it measures the control again just before pressing and aims again if it has moved; it reads a
caption at a fixed speed and never re-reads; one run is one path through the lesson, not a sample of users.

## Running it

Build the lesson first (`npm run build`). For anything that is to stand for learners, serve the page over http as the
site does, and give the tool the address:

```bash
python3 -m http.server 8480 --bind 127.0.0.1 --directory dist/online &
node tools/virtual-participant.js http://127.0.0.1:8480/ --persona first-timer --out /path/to/out/first-timer
```

A page on disk works too, for a quick look (`node tools/virtual-participant.js dist/sado-tea-room.html --persona
phone-hurry --out /path/to/out/phone-hurry --fast`); some things differ there (the page offers its local video clips
only when opened from disk). `npm run participant -- <page or address> --persona <id> --out <dir>` is the same command.

| Option | Meaning |
|---|---|
| `<page.html or URL>` | A built page on disk, or an address such as the live site. |
| `--persona <id>` | One of the five ids above. |
| `--out <dir>` | Where the outputs go. Keep it outside the repository: reports, recordings and screenshots are not committed. |
| `--handout <dir>` | Where the hand-out for a persona reader goes (default: `<out>/handout/`). For a blind comparison give a folder whose name says nothing about the build, for example `/path/to/readers/visit-1`. |
| `--speed 1` | The participant's own pace: 2 reads and decides twice as fast. The lesson itself always runs in real time. |
| `--max-minutes 40` | Stop after this long. Such a run is "cut short": it allows no conclusion and ends with exit code 3. |
| `--fast` | Smoke test: no waiting to read or listen, Next after the first caption of a step. Takes about two minutes. Timing findings from such a run mean nothing. |
| `--no-pacer`, `--voices en-GB,ja-JP`, `--real-voices`, `--verbose` | See the header of the tool. |

A real-time run takes 8 to 20 minutes, depending on the persona.

**How a run ended** is one word in `findings.json` (`summary.outcome`), the first line the tool prints, and the exit
code, so that a script cannot take a broken run for a clean one:

| Outcome | Exit code | Meaning |
|---|---|---|
| `finished` | 0 | The participant went through to the end card (and did what its persona does after it). |
| `gave-up` | 2 | The participant abandoned the lesson: nothing told it what to do and trying did not help, or a task could not be done by any way the page names. This is a finding about the page. |
| `time-limit` | 3 | The run was cut short by `--max-minutes`. No conclusion: read the last entries of the time line, and run again with a longer limit. |
| `tool-error` | 4 | The tool failed, or the page did not load in two tries. No conclusion. |
| `machine-too-slow` | 5 | The lesson clock ran below 75 % of real time over the whole run, or the page stood still for more than 5 s at one time. No conclusion. |

(64 is a wrong command line.) Only `finished` and `gave-up` say something about the page.

## Reading the outputs

| File | What it is |
|---|---|
| `report.html` | Start here. One page for the run: the findings with their screenshots, the guest's tasks, the sound, every caption line with its times, the time line and all screenshots. |
| `findings.json` | The automatic findings. Each has a severity, the line that was used (`threshold`, set for this persona), the measured value, the time, the step and a screenshot. A finding that rests on a measured time has `timeBased`, the pace of the machine around it (`timing`), and `unreliable` when that pace was off. `summary` holds the outcome, the machine (`machine`, `machineSentence`), whether each step and the end card were reached, the total time, the tasks of "Your turn" and the demonstration buttons tried. |
| `handout/packet.md`, `handout/shots/` | The hand-out for a persona reader, in a folder of its own: the visit told in the first person, in order ("I saw…, speech started…, I tapped… because…"), with 40 to 70 of the screenshots (only those, each shown once) and the sound described in plain words. It holds nothing a learner could not have seen or that was not measured, nothing that says which version of the lesson it was, and no verdicts: its last part lists measured facts (times, sizes, contrasts) without the lines they are judged against. |
| `after-answers.md` | The automatic findings with their lines, as a sheet for a persona reader who has already answered. |
| `log.json` | The full time line: what appeared (caption lines with their time on screen, hints, panels, step changes), what was played (each narration line: start, end, cut off or finished, delay from its caption), what the participant did and why (for each press: what it was aimed at, whether it had to be aimed again, how long an effect was looked for, and which effect was tied to it), every screenshot, the ground-truth samples, the pace of the machine (`frames`, `machine`) and anything that tried to leave the lesson (`outsideLinks`, `guard`). |
| `shots/NNN.png` | All screenshots, at most 1000 px wide: at every decision, at every new caption line and every 5 s while waiting. A red ring marks where the participant clicked or tapped; a red line shows a whisking stroke. |
| `audio/` | The recorded clips the page played and three samples of the signal that reached the audio output. |

What is measured, and against which line:

- **Stuck moments and dead clicks.** No cue for longer than the persona's patience; a click, tap or key press after which nothing happens that can be tied to it: a change of the pressed control, of its panel, of a window, of the step or of the task, or speech that begins or stops. Caption lines and progress bars that were running anyway do not count (a bar counts only when it goes back, or forward by clearly more than it was filling by itself). Something that changed elsewhere on the page in the same half second is taken as a weak tie (marked `weak` in the log); for a question it does not count at all, because a question is pressed for an answer. A pose picture ("jump to this moment") that changes nothing is called dead only when the pose picture furthest from it changes nothing either, because a jump to the moment the lesson is at already shows nothing. The effect is looked for during 1.8 s (1.2 s in a quick run, and up to 5 s when the machine holds the page up); each finding prints the wait that was really used.
- **The guest's tasks.** For every stage of "Your turn": the time from the instruction appearing to the right action, how it was done, and attempts without effect (presses without effect, and strokes on the place the instruction pointed to that did nothing; strokes beside the bowl made while searching are counted separately). A task that cannot be done by any way the page names is recorded as blocked; the participant does not press an unrelated control to get out of it.
- **Caption time.** How long each line stayed on screen (when the page took it away, not the participant) against the time this persona needs to read it. Lines that stayed until their speech had ended are reported once for a persona who listens, as "captions follow the voice and are too quick to read alone" (low); lines that left before their speech ended, and all short lines for a persona with the voice off, are reported per step (medium or high).
- **Demonstration buttons.** What "Watch avatar", "Watch video" and the like gave (see above), and whether the way back worked.
- **Text cut off by its box.** Only the lines of a text that are inside every clipping or scrolling box around it are read. An answer that is cut off is reported with the number of hidden lines and the height of the box; the participant then scrolls inside the box (wheel or finger) and reads the rest. Text that stands under an answer in the same box and lies wholly below the edge (a translation, for example) is counted in lines without being read, and reported in the same way.
- **Narration.** Lines cut off by the persona's normal behaviour, lines cut off by the page itself, caption lines that were never spoken (a caption that only came back when a window over it was closed is the same line, not a new one), two voices at once, lines that carried no sound.
- **Sound.** For recorded clips: loudness in LUFS (measured with ffmpeg) of the signal the page actually played, against −16 LUFS, a common target for speech on the web; bitrate; and the delay from caption to first sound. In plain words, for example "about 11 dB quieter than the usual level for speech".
- **Text.** Text smaller than 12 CSS px; caption contrast below 4.5:1, measured between the text colour and the pixels really drawn behind it in the screenshot (the caption panel is see-through over the 3D room).
- **Touch.** The size a finger can use (a tick box counts together with its label), for touch personas, in two findings: smaller than 24 × 24 px (the minimum of WCAG 2.2, 2.5.8, level AA), and between 24 and 44 px (below the recommended 44 px of WCAG 2.2, 2.5.5, level AAA, and of Apple's guidelines). The controls the participant needed come first.
- **Control names.** A control is called by the words a learner sees on it; a button that shows only a picture is called "a picture button", with its name for screen readers given beside it.
- **Keyboard.** Controls never reached with Tab, controls without a visible focus mark, controls without a name (keyboard persona).
- **Layout.** Visible controls covered by something else, controls that can be seen but not pressed, sideways scrolling, text cut off.
- **Hands and utensils.** How often the instructor's hands, or the item the guest is asked to use, lay under a caption or a panel (needs the page's debug hook; marked as ground truth).
- **The page itself.** Console errors, steps reached, end card reached, total time.

**The machine.** The machine this runs on is usually busy, and software drawing is slow. Every run therefore records how
loaded the machine was (processor cores, the load average every ten seconds) and, for every five seconds, how fast the
lesson clock ran against the wall clock and how long the page stood still. One plain sentence at the top of
`report.html` and of the packet says so. A finding that rests on a measured time is marked **"not reliable on this
machine"** when, in the windows around its measurement, the clock ran outside 90 to 110 % or the page stood still for
more than half a second. Prefer the measures that do not depend on the pace (counts, what was covered, what was
reachable, sizes, contrast, loudness), and run once more on a quieter machine before treating a marked time as a
problem.

## Checking the tool itself

```bash
node tools/virtual-participant-test.js dist/sado-tea-room.html [another-build/dist/online/index.html ...]
```

has two halves, both with `--fast` runs served over http:

- **Clean runs.** Every persona goes through each build given and must come out with the outcome `finished`: end card
  reached, every task of "Your turn" done, no stuck moment, no giving up, no blocked task, no tool error, no run cut
  short, nothing that tried to leave the lesson. The hand-out must hold only the packet and its pictures and must not
  name a file, an address, an element or a verdict. Give the builds under study as further arguments (for example the
  live site's build and the newest update) so that the tool is checked against each of them; `--clean-only` leaves the
  seeded faults out.
- **Seeded faults.** Copies of the first build with one fault each: the Next button hidden, captions removed after
  0.3 s, the whisking instruction removed, a control shrunk to 20 px, pale captions, a box over the Drink button, silent
  narration clips, questions that swallow their clicks (a dead button), Next taken out of the Tab order, the box of the
  answers made too low for its text, and a window whose only button is "Back to the lesson". Each fault must produce
  its finding (the last one: the window is left by that button, without a stuck moment), the unpatched build must not,
  and a case fails when its run did not get as far as the fault.

One build takes about a quarter of an hour (fifteen runs, two at a time), each further build about five minutes more.
It is not part of `npm test`. `--dir <folder>` keeps the outputs, `--only name,name` picks runs.

## Handing a packet to a persona reader

The automatic findings cover what can be measured. For the rest (was the fukusa fold followable? would this learner
know how to behave as a guest?) a packet can be given to a reader who answers the quiz and the questionnaire as that
persona: a classmate, or an AI assistant. The reader gets **only** the hand-out folder (`packet.md` and its pictures),
the persona's description, and the questions. They do not get the source code, `report.html`, `findings.json`,
`log.json`, the other screenshots, or the name of the build, so that two builds can be compared blind. To keep it
blind:

- Write the hand-out to a folder with a neutral name (`--handout /path/to/readers/visit-1`), or copy `<out>/handout/`
  to one; the run's own folder usually names the build and holds the tool's verdicts.
- The packet gives measured facts without the lines they are judged against. `after-answers.md` (the automatic findings
  with their lines) may be given **after** the reader has answered, to ask which of them the reader had noticed.
- **A reader's marks and the automatic findings are not independent.** Both come from the same recorded visit, and the
  packet's last part states the measured facts in the tool's words. Agreement between them is therefore not a second
  confirmation; only a reader's observation that the tool did not make adds something. Report the two side by side,
  never as two votes.

Give the questions without their answer keys: from `tools/participant/quiz.json` only `id`, `question` and `options`;
from `tools/participant/questionnaire.json` the items and the scale, plus the `forSimulated` notes when the reader is an
AI assistant. Score the quiz yourself afterwards with the keys.

A ready-made prompt for an AI assistant (fill in the three places in angle brackets):

```text
You are going to answer as one participant of a usability pre-test of a browser lesson about the Japanese tea ceremony.

WHO YOU ARE
<paste the persona's "who" text from tools/participant/personas.json>

WHAT YOU KNOW
The folder <path to the hand-out folder> contains packet.md and the pictures it refers to (shots/NNN.png). The packet is a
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

B. Questionnaire. For each of the ten SUS statements give a mark from 1 (strongly disagree) to 5 (strongly agree);
   every one of them needs a number, so give 3 when the packet does not let you decide, and say so in the evidence.
   For each of the other ten statements give a mark from 1 to 5, or N/A where its note says so. Give one sentence of
   evidence from the packet for every mark. Then answer the three open questions in a sentence or two each.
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
  sentences. Do not average them with answers from real participants, and do not present them as user ratings. A SUS
  score needs all ten marks; count how many were the "3, cannot decide" kind and report that number with the score.
- **Observations.** Check each one against the picture or time it names before repeating it. An observation that
  cannot be traced to the packet is dropped.
- **Comparing two builds.** Run the same persona on both, write each hand-out to a neutrally named folder, give each
  to a separate reader who does not know which is which, and compare the quiz scores, the automatic findings and the
  traced observations. Compare times only between runs whose machine sentence shows a comparable pace, and leave out
  findings marked "not reliable on this machine".
