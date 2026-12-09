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
// voices up to 100 %. Clips are already levelled to the same loudness; this is the overall level for the room's speakers.
const voiceVolume = document.getElementById('voiceVolume'),
  voiceVolumeOut = document.getElementById('voiceVolumeOut');
function showVoiceVolume() {
  const pc = Math.round(TTS.volume * 100);
  voiceVolume.value = String(pc);
  voiceVolumeOut.textContent = pc + '%';
}
voiceVolume.addEventListener('input', () => {
  TTS.setVolume(Number(voiceVolume.value) / 100);
  showVoiceVolume();
});
showVoiceVolume();
