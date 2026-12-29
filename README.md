# Clear Mic Lab

An independent, local microphone test prototype informed by the REA observations in `krisp-investigation-summary.md`. It provides local RNNoise neural noise suppression, browser suppression, and an off mode. It displays the processed input level and can monitor or record the resulting stream. It does not contain Krisp's code or models.

## Run

Install Node.js 22 or newer, run `npm install`, then run `node server.mjs` in this folder and open <http://localhost:4173> in a current Chromium-based browser. Restart an already running server after updating. Allow microphone access. Use headphones if monitoring. Select the microphone and noise suppression mode; changing either reconnects the stream. Record a sample in each mode to compare them. RNNoise requires AudioWorklet and a 48 kHz audio context. Browser capture constraints are requests and the app reports the browser's setting when available.

Recordings remain separately labeled by mode while the page is open. Download any samples you want to keep before reloading or closing the page. For a useful comparison, maintain the same microphone position and background noise, and include a few seconds of noise without speech in each sample.

Audio is handled locally and the server only serves the app. Browser capture settings and recording format depend on browser and device support. RNNoise is an open-source neural model, not Krisp's model; its quality and latency have not been compared with Krisp. The app does not create a system-wide virtual microphone, speaker processing, meeting transcription, or other Krisp features.

## Route audio to a calling app

If you already have a virtual audio cable installed, connect the microphone, select the cable's playback/output device under **Output device**, and click **Start audio output**. In your calling app, select the corresponding cable recording/input device as its microphone. Keep this page open and connected. Stop audio output to stop sending audio. Avoid choosing a device that routes back into the selected microphone, which can cause feedback. This route requires a browser that supports `AudioContext.setSinkId`, exposes the cable output, and permits its selection; otherwise the output selector is disabled or selection can fail. It has not been tested with a physical cable driver in this environment.

The existing TypeScript core and tests are separate prototypes; the browser app uses its own Web Audio pipeline. Run the core tests with `node --test audio-processor-core.test.ts`. The RNNoise and DeepFilterNet options in that separate core require separately supplied backends.
