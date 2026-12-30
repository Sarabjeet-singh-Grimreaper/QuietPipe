const $ = id => document.getElementById(id);
const device = $('device'), output = $('output'), mode = $('mode'), connect = $('connect'), monitor = $('monitor'), record = $('record');
let stream, processedStream, context, source, denoiser, analyser, monitorGain, recorder, animation, connecting = false;
const recordingUrls = [];

async function devices() {
  const list = await navigator.mediaDevices.enumerateDevices();
  for (const [select, kind, fallback] of [[device, 'audioinput', 'microphone'], [output, 'audiooutput', 'output']]) {
    const selected = select.value;
    select.replaceChildren(new Option(`Default ${fallback}`, ''));
    for (const item of list.filter(d => d.kind === kind && d.deviceId && d.deviceId !== 'default')) select.add(new Option(item.label || `${fallback} ${select.length}`, item.deviceId));
    if ([...select.options].some(option => option.value === selected)) select.value = selected;
  }
}
function stop() {
  cancelAnimationFrame(animation);
  document.getElementById('details').textContent = 'Connect your microphone to see its settings.';
  if (recorder && recorder.state !== 'inactive') recorder.stop();
  stream?.getTracks().forEach(track => track.stop());
  processedStream?.getTracks().forEach(track => track.stop());
  denoiser?.destroy(); context?.close(); stream = processedStream = context = source = denoiser = analyser = monitorGain = undefined;
  monitor.textContent = 'Start audio output'; monitor.disabled = record.disabled = output.disabled = true;
  record.textContent = 'Start recording'; $('status').textContent = 'Not connected'; $('status').classList.remove('live');
  $('level').style.width = '0%'; $('levelText').textContent = '—';
}
function meter() {
  if (!analyser) return;
  const data = new Float32Array(analyser.fftSize); analyser.getFloatTimeDomainData(data);
  const rms = Math.sqrt(data.reduce((sum, n) => sum + n * n, 0) / data.length);
  $('level').style.width = `${Math.min(100, rms * 350)}%`;
  $('levelText').textContent = rms < 0.001 ? 'Quiet' : `${Math.round(20 * Math.log10(rms))} dBFS`;
  animation = requestAnimationFrame(meter);
}
async function start() {
  if (connecting) return;
  connecting = true; connect.disabled = device.disabled = mode.disabled = true; $('error').textContent = ''; stop();
  try {
    const selectedMode = mode.value;
    stream = await navigator.mediaDevices.getUserMedia({audio: { ...(device.value ? {deviceId: {exact: device.value}} : {}), noiseSuppression: selectedMode === 'browser', echoCancellation: false, autoGainControl: false, channelCount: 1 }});
    context = new AudioContext(selectedMode === 'rnnoise' ? {sampleRate: 48000} : undefined); await context.resume(); source = context.createMediaStreamSource(stream);
    let signal = source;
    if (selectedMode === 'rnnoise') {
      if (context.sampleRate !== 48000 || !context.audioWorklet) throw new Error('RNNoise requires AudioWorklet and a 48 kHz audio context. Try browser suppression instead.');
      const { RnnoiseWorkletNode, loadRnnoise } = await import('/rnnoise/index.js');
      const wasmBinary = await loadRnnoise({url:'/rnnoise/rnnoise.wasm', simdUrl:'/rnnoise/rnnoise_simd.wasm'});
      if (!WebAssembly.validate(wasmBinary)) throw new Error('The RNNoise model could not be loaded. Run npm install and restart the server.');
      await context.audioWorklet.addModule('/rnnoise/worklet.js');
      denoiser = new RnnoiseWorkletNode(context, {wasmBinary, maxChannels:1});
      denoiser.channelCount = 1; denoiser.channelCountMode = 'explicit';
      denoiser.addEventListener('processorerror', () => { $('error').textContent = 'The AI audio processor stopped unexpectedly. Reconnect or switch to browser suppression.'; });
      source.connect(denoiser); signal = denoiser;
    }
    analyser = context.createAnalyser(); analyser.fftSize = 1024; signal.connect(analyser);
    const destination = context.createMediaStreamDestination(); signal.connect(destination); processedStream = destination.stream;
    monitorGain = context.createGain(); monitorGain.gain.value = 0; signal.connect(monitorGain).connect(context.destination);
    const track = stream.getAudioTracks()[0], settings = track.getSettings();
    track.addEventListener('ended', () => { if (stream?.getAudioTracks().includes(track)) { stop(); connect.textContent = 'Connect microphone'; $('error').textContent = 'Microphone disconnected.'; } });
    const browserState = settings.noiseSuppression === undefined ? 'not reported' : settings.noiseSuppression ? 'on' : 'off';
    $('details').textContent = `${selectedMode === 'rnnoise' ? 'AI: RNNoise' : selectedMode === 'browser' ? 'Browser suppression' : 'Suppression off'} · browser suppression ${browserState} · processing ${context.sampleRate} Hz`;
    $('status').textContent = 'Connected'; $('status').classList.add('live'); connect.textContent = 'Disconnect';
    monitor.disabled = false; record.disabled = typeof MediaRecorder === 'undefined';
    output.disabled = typeof context.setSinkId !== 'function';
    if (record.disabled) $('error').textContent = 'Recording is not supported by this browser.';
    try { await devices(); } catch { $('error').textContent = 'Device list unavailable; using the selected microphone.'; }
    if (context && !output.disabled && output.value) {
      try { await context.setSinkId(output.value); } catch { output.value = ''; $('error').textContent = 'Could not select the output device; using the default output.'; }
    }
    meter();
  } catch (error) { stop(); connect.textContent = 'Connect microphone'; $('error').textContent = `Could not start microphone: ${error.message}`; }
  finally { connecting = false; connect.disabled = device.disabled = mode.disabled = false; }
}
connect.addEventListener('click', () => { if (stream) { stop(); connect.textContent = 'Connect microphone'; $('details').textContent = 'Connect your microphone to see its settings.'; } else start(); });
monitor.addEventListener('click', () => { const active = monitorGain.gain.value === 0; monitorGain.gain.value = active ? 1 : 0; monitor.textContent = active ? 'Stop audio output' : 'Start audio output'; });
output.addEventListener('change', async () => {
  if (!context?.setSinkId) return;
  output.disabled = true;
  try { await context.setSinkId(output.value); $('error').textContent = ''; }
  catch (error) { $('error').textContent = `Could not change output: ${error.message}`; output.value = context.sinkId || ''; }
  finally { if (context) output.disabled = false; }
});
record.addEventListener('click', () => {
  if (recorder?.state === 'recording') { record.disabled = true; recorder.stop(); record.textContent = 'Start recording'; return; }
  try {
    const chunks = []; const current = new MediaRecorder(processedStream); const recordedMode = mode.value; recorder = current;
    current.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    current.onstop = () => {
      if (recorder === current) { recorder = undefined; record.disabled = !stream || typeof MediaRecorder === 'undefined'; if (!connecting) device.disabled = mode.disabled = false; }
      if (!chunks.length) return;
      const blob = new Blob(chunks, {type: current.mimeType || 'audio/webm'});
      const url = URL.createObjectURL(blob); recordingUrls.push(url);
      const extension = blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm';
      const labels = {rnnoise:'AI (RNNoise)', browser:'Browser suppression', off:'Suppression off'};
      const item = document.createElement('div'); item.className = 'recording-item';
      const title = document.createElement('strong'); title.textContent = `${labels[recordedMode]} · Sample ${recordingUrls.length}`;
      const player = document.createElement('audio'); player.controls = true; player.src = url;
      const link = document.createElement('a'); link.href = url; link.download = `clear-mic-${recordedMode}-${recordingUrls.length}.${extension}`; link.textContent = 'Download recording';
      item.append(title, player, link); $('recordings').append(item); $('playback').hidden = false;
    };
    current.onerror = () => { $('error').textContent = 'Recording failed.'; record.textContent = 'Start recording'; };
    current.start(); device.disabled = mode.disabled = true; record.textContent = 'Stop recording';
  } catch (error) { $('error').textContent = `Could not record: ${error.message}`; }
});
for (const control of [device, mode]) control.addEventListener('change', () => { if (stream) start(); });
if (!navigator.mediaDevices?.getUserMedia) { connect.disabled = true; $('error').textContent = 'Microphone capture requires a supported browser and localhost or HTTPS.'; }
else devices().catch(() => {});
navigator.mediaDevices?.addEventListener('devicechange', () => { devices().catch(() => {}); });
window.addEventListener('beforeunload', () => { stop(); for (const url of recordingUrls) URL.revokeObjectURL(url); });
