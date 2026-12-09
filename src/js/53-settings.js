// Secondary lesson controls stay behind a single gear; questions stay in the footer.
const settingsPanel = document.getElementById('settingsPanel');
const settingsToggle = document.getElementById('settingsToggle');
function closeSettings(restoreFocus = true) {
  if (settingsPanel.hidden) return;
  settingsPanel.hidden = true;
  settingsToggle.setAttribute('aria-expanded','false');
  if (restoreFocus) settingsToggle.focus({preventScroll:true});
}
settingsToggle.addEventListener('click',()=>{
  if (!settingsPanel.hidden) return closeSettings();
  settingsPanel.hidden = false;
  settingsToggle.setAttribute('aria-expanded','true');
  document.getElementById('settingsClose').focus({preventScroll:true});
});
document.getElementById('settingsClose').addEventListener('click',()=>closeSettings());
document.addEventListener('keydown',e=>{
  if(e.key==='Escape' && !settingsPanel.hidden){e.preventDefault();closeSettings();}
});
document.addEventListener('pointerdown',e=>{
  if(!settingsPanel.hidden && !settingsPanel.contains(e.target) && !settingsToggle.contains(e.target)) closeSettings(false);
});
for(const id of ['teacherBtn','guestToggle']) document.getElementById(id).addEventListener('click',()=>closeSettings(false));
// Keep focus on the selected control while trying camera/audio settings.

// Voice volume: 06-tts keeps it (remembered in this browser) and applies it to recordings and engine audio, and to browser
// voices up to Normal. Clips are already levelled to the same loudness, and Normal is already standard speech loudness
// (about −15 dBFS RMS). Above it the limiter holds the peaks, so the steps are named by what they do rather than shown as
// percentages: measured on Shizue's recordings, Louder adds about 2–3 dB and Loudest about 3–4.5 dB.
const VOLUME_LEVELS = [
  [0.5, 'Quiet'],
  [1, 'Normal'],
  [1.5, 'Louder'],
  [2, 'Loudest'],
];
const voiceVolume = document.getElementById('voiceVolume'),
  voiceVolumeOut = document.getElementById('voiceVolumeOut');
const nearestLevel = (v) => VOLUME_LEVELS.reduce((a, b) => (Math.abs(b[0] - v) < Math.abs(a[0] - v) ? b : a));
function showVoiceVolume() {
  const [v, name] = nearestLevel(TTS.volume);
  if (v !== TTS.volume) TTS.setVolume(v); // a level saved by the older 50–200 % slider
  voiceVolume.value = String(Math.round(v * 100));
  voiceVolume.setAttribute('aria-valuetext', name);
  voiceVolumeOut.textContent = name;
}
voiceVolume.addEventListener('input', () => {
  TTS.setVolume(Number(voiceVolume.value) / 100);
  showVoiceVolume();
});
showVoiceVolume();
