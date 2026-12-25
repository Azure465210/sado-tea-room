// Pause the avatar during reference playback or replay the fold in close-up.
const fukusaChoices = document.getElementById('fukusaChoices');
const fukusaReference = document.getElementById('fukusaReference');
const fukusaClip = document.getElementById('fukusaClip');
const fukusaVideo = document.getElementById('fukusaVideo');
const fukusaVideoError = document.getElementById('fukusaVideoError');
const fukusaClipPath = document.documentElement.dataset.localFukusa === 'true' ? '/fukusa/' : './fukusa/';
let fukusaAvatarPaused = false;
let fukusaNarrationInterrupted = false;

function selectFukusaClip() {
  fukusaVideoError.hidden = true;
  fukusaVideo.src = fukusaClipPath + 'video-' + fukusaClip.value + '.mp4';
}

function playFukusaClip() {
  // Native controls remain available if the browser requires a separate play gesture.
  fukusaVideo.play().catch(() => {});
}

document.getElementById('watchFukusaAvatar').addEventListener('click', () => {
  const lesson = STEPS[step];
  if (lesson.fukusaStart == null) return;
  loadStep(step);
  t = lesson.fukusaStart;
  lineIdx = lesson.lines.filter(([time]) => time < t).length;
  paused = false;
  goCam('close');
});
document.getElementById('watchFukusaVideo').addEventListener('click', () => {
  fukusaAvatarPaused = paused;
  fukusaNarrationInterrupted = TTS.busy;
  paused = true;
  TTS.cancel();
  fukusaReference.showModal();
  if (!fukusaVideo.hasAttribute('src') || fukusaVideo.error) selectFukusaClip();
  playFukusaClip();
});
document.getElementById('returnToAvatar').addEventListener('click', () => fukusaReference.close());
fukusaReference.addEventListener('close', () => {
  fukusaVideo.pause();
  paused = fukusaAvatarPaused;
  if (!paused && playing && fukusaNarrationInterrupted && displayedLine) speak(displayedLine);
});
fukusaClip.addEventListener('change', () => {
  selectFukusaClip();
  playFukusaClip();
});
fukusaVideo.addEventListener('error', () => {
  fukusaVideoError.hidden = false;
});
