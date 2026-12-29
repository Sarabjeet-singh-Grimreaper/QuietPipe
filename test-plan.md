# Taskora Noise Suppression Black-Box Test Plan

## Status & Prerequisites
- **Taskora repo**: Not yet located in this workspace (`C:\Sarab\Github profile for myself\krisp ai rea`). Once you provide the Taskora repository path, we will inspect its exact microphone capture and STT pipeline rather than assuming where STT runs.
- **Architectural reality check**: If Taskora uses the browser **Web Speech API** (`SpeechRecognition`), note that it reads directly from the OS default microphone and **cannot** accept a custom `MediaStream` or processed `Float32Array`. Running in-browser noise suppression before STT requires either:
  1. Switching STT to a buffer/stream-capable engine (e.g., `faster-whisper`, Whisper, Deepgram, or Gemini audio input), **or**
  2. Routing processed audio through a **virtual microphone** (viable for desktop black-box benchmarking, not general web users).

---

## Test Matrix (120 Target Conditions)

| Dimension | Values | Count |
|-----------|--------|------:|
| **Conditions** | `unprocessed`, `krisp` (virtual mic, when active), `browser-nse` (Chrome WebRTC), `rnnoise` (BSD-2-Clause, **48 kHz**), `deepfilternet` (Apache-2.0, **48 kHz**), plus optional `ffmpeg-afftdn` / `basic-dsp` baselines | 5 primary |
| **Languages** | `en-US`, `hi-IN`, `pa-IN`, `hinglish` | 4 |
| **Acoustic types** | quiet/clean speech, keyboard typing, fan noise, traffic noise, background conversation (2–3 voices), silence/ambient baseline | 6 |

Total primary matrix: `5 × 4 × 6 = 120` clip evaluations.

### Suggested Prompts (5–10 s each, consistent mic gain)
- **English (`en-US`)**: "Set a high-priority reminder to call John tomorrow at 3 PM." / "Add task buy groceries by Friday."
- **Hindi (`hi-IN`)**: "कल दोपहर 3 बजे जॉन को कॉल करने का हाई प्रायोरिटी रिमाइंडर सेट करो।"
- **Punjabi (`pa-IN`)**: "ਕੱਲ੍ਹ ਦੁਪਹਿਰ 3 ਵਜੇ ਜੌਨ ਨੂੰ ਕਾਲ ਕਰਨ ਦਾ ਰਿਮਾਈਂਡਰ ਸੈੱਟ ਕਰੋ।"
- **Hinglish**: "Kal 3 baje John ko call karne ka high priority reminder set karo."

---

## Measurement Method

| Metric | Method | Tool | Target |
|--------|--------|------|--------|
| **WER** | Word Error Rate against human ground-truth transcript (reference Whisper large-v3 when needed) | Python `jiwer` or `whisper.cpp` (FFmpeg 9.0.1 includes `--enable-whisper`) | Clean < 5%, Noisy < 15% |
| **Task extraction accuracy** | Exact match on `{task, dueDate, priority}` parsed by Taskora's actual LLM/parser pipeline | Taskora backend parser | > 90% |
| **Speech quality (MOS / SNR)** | Subjective MOS or DNSMOS/UTMOS + segmental SNR delta | Human panel or DNSMOS + FFmpeg `astats` | MOS > 4.0/5.0 |
| **Latency / RTF** | Processing wall time (`performance.now()`) & Real-Time Factor (`wallTime / audioDuration`) | `benchmark-harness.mjs` | Total < 500 ms; RTF < 0.2 |
| **CPU use** | Active process CPU % (`process.cpuUsage()` / OS counters) during active speech capture | Node/Python/REA `sample-windows-process` | < 20% desktop |

---

## Repeatable Harness (`benchmark-harness.mjs`)

Run immediately on synthetic fixture (harness validation only):
```powershell
node benchmark-harness.mjs --smoke-test
```

Run on real recordings:
```powershell
node benchmark-harness.mjs --input .\test-recordings --out .\test-results
# Optional: enable FFmpeg RNNoise filter once you supply a .rnnn model file (48 kHz)
node benchmark-harness.mjs --input .\test-recordings --rnnoise-model .\models\sh.rnnn
```

Outputs are written to `test-results/benchmark-results.json` and `test-results/comparison-table.md`.

---

## Actual Results Recorded So Far

> **Important**: Only tests actually executed are reported below. **No human speech recordings have been provided yet**, so **WER, task extraction accuracy, and MOS are all `pending`**.

### Synthetic Smoke Test (pink noise + 440/880 Hz dual tone, 5.0 s, 48 kHz mono → 16 kHz output)
Executed `node benchmark-harness.mjs --smoke-test` on 2026-12-29:

| Condition | Wall Time (ms) | RTF | Noise Floor (dBFS) | Tone+Noise (dBFS) | SNR Est. (dB) | WER | Task Acc | MOS |
|-----------|---------------:|----:|-------------------:|------------------:|--------------:|----:|---------:|----:|
| `unprocessed` | 112.79 | 0.0226 | -36.88 | -30.96 | 5.93 | pending | pending | pending |
| `ffmpeg-hpf` (80 Hz) | 102.91 | 0.0206 | -39.33 | -31.51 | 7.82 | pending | pending | pending |
| `ffmpeg-afftdn` | 125.94 | 0.0252 | -50.45 | -32.81 | 17.64 | pending | pending | pending |
| `ffmpeg-anlmdn` (16 kHz) | 144.22 | 0.0288 | -39.32 | -31.51 | 7.80 | pending | pending | pending |

*Note*: `ffmpeg-anlmdn` failed on 48 kHz input in FFmpeg 9.0.1 and succeeded cleanly after prepending `aresample=16000`.

### Pending Conditions
- `ffmpeg-arnndn` (RNNoise): requires a `.rnnn` model file passed via `--rnnoise-model`.
- `krisp`: `Krisp Microphone` is currently `DeviceState = 8` (Unplugged/Inactive) on this machine; requires activating Krisp Microphone and capturing clips.
- `browser-nse`: requires Chrome WebRTC capture (`noiseSuppression: true`).
- `deepfilternet`: requires DeepFilterNet CLI or ONNX runtime + weights.

---

## Licensing Compliance
- **RNNoise** (`BSD-2-Clause`): commercial use permitted; **must retain copyright notice and license text** when redistributing.
- **DeepFilterNet** (`Apache-2.0`): commercial use permitted; **must retain copyright/license notice** (and NOTICE file if present) and document modifications when redistributing.
- **Krisp**: proprietary; **not** reverse-engineered, copied, or redistributed.
