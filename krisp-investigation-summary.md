# Krisp AI Local Investigation Summary (Evidence-Backed)

> **Compliance note**: All inspection below was strictly read-only, using documented Windows APIs, public driver INF metadata, shipped license lists, plain JSON manifest metadata (`models.json`), and REA (`rea-agents@7.2.0`). No proprietary `.kef` model weights or code were decrypted, decompiled, extracted, or copied. No access controls, licensing, or authentication were bypassed.

---

## 1. REA Setup & Available Analysis Tools

From REA (`morluto/rea`) README and local `rea doctor --json` / `rea capabilities --json` checks:

- **REA CLI**: `rea-agents@7.2.0` installed globally at `C:\Users\priya\AppData\Roaming\npm\rea` (`rea`, `rea.cmd`, `rea.ps1`).
- **Runtime**: Node.js `v24.22.3` (meets REA requirement `>=22.19`) on `win32 x64`.
- **Available local tools**: `ffmpeg 9.0.1` (includes `arnndn`, `afftdn`, `anlmdn`, `highpass`, `lowpass`, `speechnorm`, `dynaudnorm`, and `whisper`), `ffprobe`, `git`, `objdump`, `strings`.
- **Python**: Windows Store stub only on PATH (`python.exe` failed to execute).
- **Available REA providers/operations**:
  - `native-ui` (`observe_native_ui`, `capture_native_ui_scenario`)
  - `native-windows` (`sample_windows_process`)
  - `rea-artifact-graph` (`inspect_artifact`, `extract_artifact`)
  - `rea-dotnet-static` (managed PE/CLI static inspection)
  - `sqlite` (`inspect_sqlite_database`)
  - Built-in static readers (`inspect-desktop-application`, `inspect-electron-fuses`, `inspect-pe-*`, `inspect-file-strings`, etc.)
- **Not configured / unavailable**:
  - `ghidra` (`GHIDRA_INSTALL_DIR` not set), `ida` (not configured), `jadx` (`REA_JADX_MCP_JAR` not set)
  - `hopper` and `kuna` (unsupported on native Windows)
  - `rea` skill file (`reverse-engineer-anything`) is not installed; MCP client config files returned `EPERM` inside the standard sandbox.
- **What we can / cannot inspect**:
  - **Can inspect**: Desktop runtime layout, Electron fuses, running process metrics/threads/modules, Windows audio driver INF & PnP/MMDevice state, shipped license inventory, plain manifest JSON (`models.json`), and black-box audio outputs.
  - **Cannot inspect** (and will not attempt): Proprietary `.kef` model weights, encrypted/obfuscated DSP internals, Krisp backend/cloud logic, or native decompilation (no Ghidra/IDA configured).

---

## 2. Installed Krisp Findings (Observed Facts)

> **Correction to earlier summary**: Krisp is **NOT** a Microsoft Store MSIX/Appx package (`Get-AppxPackage *krisp*` returned empty). It is a standard Win32/Electron desktop installation with kernel-mode virtual audio drivers.

### Installation Locations & Versions
| Component | Observed Path / Name | Version / Size | Source |
|-----------|----------------------|----------------|--------|
| Main app | `C:\Users\priya\AppData\Local\Programs\Krisp\app-3.20.5\krisp.exe` | `3.20.5` (`250,290,632` B) | Uninstall registry, `Get-Process` |
| Audio drivers | `C:\Program Files\Krisp\Drivers\audio\x64\` (`KrispAudio.sys`, `KrispVUSB.sys`, `.inf`, `.cat`) | MSI `3.0.8.4` (`INF DriverVer 11/02/2026,5.3.3.2`) | Registry, `KrispAudio.inf` |
| Helper service | `C:\Program Files\Krisp\Services\KrispHelperService.exe` | `15,624,184` B; service `KrispHelperService` (`Running`, `Automatic`) | `Get-Service`, directory listing |
| Local data | `C:\Users\priya\AppData\Local\Krisp\` | Includes `models\asr_eng_6.3.0_1.0.kef` (`616,329,903` B), logs, caches | Directory listing |

### REA Evidence Records
1. **`inspect-desktop-application`** (`ev_d0ad2b2a0d020f08d7a653221e126eddb5f161c671f9a54a1a30e8295b3c632c`, summary `ev_6662c8213ae5a684e03236f206254ea268e55932a63d23648fe9c66a51d61fd9`):
   - Identified `electron` runtime candidate from `resources/app.asar` (238 files examined).
2. **`inspect-electron-fuses`** (`ev_b46e33fe53dce6bbb350a03cbab52a80a5a55b5f3678e10cf2a0b6e93e363c1f`):
   - `RunAsNode`: `disabled`
   - `EnableNodeOptionsEnvironmentVariable`: `disabled`
   - `EnableNodeCliInspectArguments`: `disabled`
   - `EnableEmbeddedAsarIntegrityValidation`: `enabled`
   - `OnlyLoadAppFromAsar`: `enabled`
   - `WasmTrapHandlers`: `enabled`
3. **`sample-windows-process`** (`ev_067030aa96b4ce55bd2ccbad854b8fb27b92d193bac8483adde03fead34e439b`, PID `26888`, `krisp.exe` main browser process, `1,574 ms` window):
   - **Private memory**: `135.6 MB` (`135,598,080` B)
   - **Working set**: `197.1 MB` (`292.0 MB` peak)
   - **Handles / GDI / USER / Threads**: `1,418` handles, `89` GDI, `102` USER, `61` threads (`CrBrowserMain`, `libuv-worker`, `V8Worker`, `Chrome_IOThread`, etc.)
   - **Idle CPU delta**: `0%` over the 1.57 s idle sample window (cumulative CPU since launch: `38.28 s` = `15.58 s` kernel + `22.70 s` user)
   - *Important limitation*: This was an **idle** sample with no active audio stream through Krisp Microphone. Active denoising CPU and latency must be measured during active capture.

---

## 3. Observable Audio Workflow & Formats

### Devices & Endpoints (Observed)
| Layer | Device / Interface | Status / State | Evidence |
|-------|--------------------|----------------|----------|
| Host mic | `Microphone Array (AMD Audio Device)` (`{2da3aeaf-961d-4531-9f69-882aff5a81f2}`) | `DeviceState = 1` (**Active**); `48,000 Hz`, `2 ch`, `16-bit PCM` (`0xFFFE`) | `MMDevices`, `ffmpeg -f dshow` |
| Krisp bus | `Krisp Family Devices` (`ROOT\KRISPVUSB\0000`) | PnP `OK` | `Get-PnpDevice` |
| Krisp virtual audio | `Krisp Audio` (`KRISPVUSB\KRISPVAD\1&2053058A&0&01`, KMDF 1.15 SYSVAD-based) | PnP `OK` | `Get-PnpDevice`, `KrispAudio.inf` |
| Virtual capture | `Krisp Microphone` (`{a9277190-74f6-48dd-9fdd-eec2e1c92306}`) | `DeviceState = 8` (**Unplugged/Inactive**); no `PKEY_AudioEngine_DeviceFormat` stored | `MMDevices` |
| Virtual render | `Krisp Speaker` (`{b4c9920e-a2d9-4c4a-be5c-b3db0fa9f2f3}`) | `DeviceState = 8` (**Unplugged/Inactive**); no `PKEY_AudioEngine_DeviceFormat` stored | `MMDevices` |

- `KrispAudio.inf` configures 3-second idle power-down (`D3`) on both battery and AC (`ConservationIdleTime`/`PerformanceIdleTime = 3 s`), and declares `KSCATEGORY_REALTIME` interfaces for `WaveSpeaker` and `WaveMicIn`.
- This explains why `ffmpeg -list_devices true -f dshow` currently exposes only `Microphone Array (AMD Audio Device)` and not `Krisp Microphone`.

### Model Pipeline Tiers (Observed from `resources\resources\models\audio\models.json`)
> **Correction to earlier summary**: Krisp 3.20.5 does **not** use a single 16 kHz model for everything. It routes by direction, sample-rate band, and compute tier (`performance`):

| Group | Model Name | `minRate–maxRate` (Hz) | `workRate` (Hz) | `performance` | File Size |
|-------|------------|------------------------|-----------------|---------------|-----------|
| Inbound NC | `nc-inbound-mwb` | `0–192000` | **16,000** | 50 | `13.3 MB` |
| Outbound NC | `nc-outbound-mfb` | `8001–192000` | **32,000** | 50 | `21.5 MB` |
| Outbound NC | `nc-outbound-sfb` | `8001–192000` | **32,000** | 15 | `6.4 MB` |
| Outbound NC | `nc-outbound-snb` | `0–8000` | **8,000** | 10 | `2.8 MB` |
| Outbound HVC | `hvc-outbound-lfb` | `8001–192000` | **32,000** | 75 | `29.4 MB` |
| Outbound HVC | `hvc-outbound-sfb` | `8001–192000` | **32,000** | 15 | `15.1 MB` |
| Other | `rd-inbound-wb` | `0–192000` | **16,000** | 0 | `0.9 MB` |
| ASR (local data) | `asr` | n/a | n/a | n/a | `616.3 MB` (in `AppData\Local\Krisp\models\`) |
| Diarization | `diar` | n/a | n/a | n/a | `32.6 MB` |

### Native Modules & Shipped Third-Party Stack (Observed)
- **Unpacked native binaries** (`app.asar.unpacked\.vite\build\native_modules\`): `aec-sdk.dll` (`522,696` B), `daily-core-sdk-wrapper.dll` (`28,415,944` B), `libmp3lame.dll` (`480,200` B).
- **Relevant licenses in `resources\licenses\`**: `miniaudio`, `WebRTC`, `fftw`, `libsamplerate`, `libresample`, `onnx-runtime`, `MKL`, `xnnpack`, `lame`, `sentencepiece`, `ctc-decoder`, `grpc-grpc-js`, `socket.io`, `spdlog`, `sentry-electron`.

### Observable Data Flow (Observations vs. Hypotheses)
```
[Observed] Host Mic (AMD, 48 kHz stereo 16-bit PCM)
    ↓
[Inferred] Resampler (libsamplerate / libresample) + miniaudio/WebRTC capture
    ↓
[Observed config / Inferred execution] Selected NC/HVC model tier (8 / 16 / 32 kHz)
    + separate AEC module (aec-sdk.dll) via ONNX Runtime / MKL / XNNPACK
    ↓
[Observed] KrispAudio.sys SYSVAD virtual endpoint ("Krisp Microphone", when active)
    ↓
[Observed] Consumer app (browser, meeting app, or FFmpeg DirectShow capture)
```
*Hypothesis (unverified without active capture)*: End-to-end algorithmic latency and active denoising CPU depend on which tier (`performance: 10/15/50/75`) is selected and whether HVC (background-voice cancellation) is enabled.

---

## 4. Design Lessons Applied to Taskora (Independently Implemented)
1. **Capture rate vs. model rate vs. STT rate**: Host mics typically deliver **48 kHz**. Both **RNNoise** (BSD-2-Clause) and **DeepFilterNet** (Apache-2.0) operate natively at **48 kHz mono (480-sample / 10 ms frames)**, whereas Whisper / Gemini audio typically expect **16 kHz mono**. Always resample cleanly at boundaries.
2. **Tiered compute**: Follow the same architectural principle—support instant bypass, lightweight DSP (`basic-dsp`: 80 Hz HPF + hangover VAD gate), fast neural (`rnnoise`), and heavier neural (`deepfilternet`).
3. **Separate ambient NC from background-voice cancellation**: Steady fan/keyboard noise and competing speakers require different tradeoffs; validate with recordings of both.

---

## 5. Missing Inputs Needed From User
1. **Taskora repository path** (not found in `C:\Sarab\Github profile for myself` — only `krisp ai rea`, `portfolio`, `profile readme`, and `REA` exist there).
2. **Test audio recordings** (5–10 s clips per language × noise condition) to measure real WER, task/date/priority extraction, MOS, latency, and active CPU.
3. **Krisp active session** (optional, for black-box Krisp comparison): activate Krisp Microphone in Windows so it transitions from `DeviceState = 8` (Unplugged) to `1` (Active), then capture the same prompts through it.
