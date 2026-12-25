// The fukusa step can pause on the avatar or replay its folding motion in close-up.
const fukusaChoices = document.getElementById('fukusaChoices');
const fukusaReference = document.getElementById('fukusaReference');
const fukusaClips = document.getElementById('fukusaLocalClips');
const fukusaClip = document.getElementById('fukusaClip');
const fukusaVideo = document.getElementById('fukusaVideo');
const fukusaVideoError = document.getElementById('fukusaVideoError');
const canUseLocalClips = location.protocol === 'file:' ||
  document.documentElement.dataset.localFukusa === 'true';
let fukusaAvatarPaused = false;
let fukusaNarrationInterrupted = false;

function selectFukusaClip() {
  fukusaVideoError.hidden = true;
  const base = location.protocol === 'file:' ? './fukusa/' : '/fukusa/';
  fukusaVideo.src = base + 'video-' + fukusaClip.value + '.mp4';
}

document.getElementById('watchFukusaAvatar').addEventListener('click', () => {
  const lesson = STEPS[step];
  if (lesson.fukusaStart == null) return;
  loadStep(step); // ends a slow replay, fades out the line being said and clears the caption (50-player)
  t = lesson.fukusaStart;
  lineIdx = lesson.lines.filter(([time]) => time < t).length;
  warmNext(); // the line about the fukusa is due half a second later: it is decoded by then
  paused = false;
  // after t is set: no gesture is on yet at fukusaStart, so Close-up is the folding camera (the hanging cloth face-on) and
  // stays on it for the whole fold, while the inset shows each gesture from its own camera. It also leaves Master's view.
  // The next step has the learner's own view again.
  goCamFor('close');
});
document.getElementById('watchFukusaVideo').addEventListener('click', () => {
  // a slow replay goes back to the lesson first, without saying the line it had cut off: that line is said when the video
  // closes. Only a caption line is said again, not an answer from the questions.
  const replay = closeupReplayActive() ? closeupReplay.state() : null;
  if (replay) closeupReplay.stop(true);
  closeSettings(false);
  fukusaAvatarPaused = paused;
  fukusaNarrationInterrupted = replay ? replay.saved.busy : TTS.busy && spokenLast === displayedLine;
  paused = true;
  TTS.cancel(); // the engine fades the line out (06-tts)
  fukusaClips.hidden = !canUseLocalClips;
  fukusaReference.showModal();
  if (canUseLocalClips && !fukusaVideo.hasAttribute('src')) selectFukusaClip();
});
document.getElementById('returnToAvatar').addEventListener('click', () => fukusaReference.close());
fukusaReference.addEventListener('close', () => {
  fukusaVideo.pause();
  paused = fukusaAvatarPaused;
  if (!paused && playing && fukusaNarrationInterrupted && displayedLine) speak(displayedLine);
});
fukusaClip.addEventListener('change', selectFukusaClip);
fukusaVideo.addEventListener('error', () => {
  fukusaVideoError.hidden = false;
});
