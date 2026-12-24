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
