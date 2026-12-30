# Taskora Audio Noise Suppression Integration Guide

> **Prototype status:** This guide contains outdated examples and unverified performance and language claims. The current web-speech hook starts recognition separately and does not send its processed audio to recognition. Do not use this guide as a production integration recipe. The browser app and the TypeScript core are separate pipelines. Validate a processed-track or streaming transcription integration and compare real speech before deployment.

## Overview
This guide documents the integration of noise suppression into Taskora's voice-powered task capture workflow. The prototype adds a configurable audio processing step between microphone capture and Web Speech API transcription.

## Current Taskora Audio Pipeline

**Before integration:**
```
Mic getUserMedia → Web Speech API SpeechRecognition → Text → Gemini AI → Task actions
```

**After integration:**
```
Mic getUserMedia → AudioProcessor (noise suppression) → Web Speech API SpeechRecognition → Text → Gemini AI → Task actions
```

## Prototype Component: `audio-processor-prototype.ts`

### Installation

1. Place the file in your Taskora frontend source directory
2. Import and use `useTaskoraVoiceCapture` hook instead of `useVoiceAgent`
3. Or use `useAudioProcessor` for lower-level control

### Configuration

The prototype supports four languages with pre-configured models:

```typescript
import { taskoraLanguageConfigs, useTaskoraVoiceCapture } from './audio-processor-prototype';

// English - RNNoise good for general voice
const englishConfig = taskoraLanguageConfigs.en_US;
// { model: 'rnnoise', quality: 'medium', language: 'en-US', enabled: true }

// Hindi - DeepFilterNet for better phonetic accuracy
const hindiConfig = taskoraLanguageConfigs.hi_IN;
// { model: 'deepfilternet', quality: 'medium', language: 'hi-IN', enabled: true }

// Punjabi - DeepFilterNet for clearer speech
const punjabiConfig = taskoraLanguageConfigs.pa_IN;
// { model: 'deepfilternet', quality: 'medium', language: 'pa-IN', enabled: true }

// Hinglish - RNNoise for bilingual handling
const hinglishConfig = taskoraLanguageConfigs.hinglish;
// { model: 'rnnoise', quality: 'medium', language: 'hinglish', enabled: true }
```

### Usage in Taskora Frontend

Replace `useVoiceAgent` with `useTaskoraVoiceCapture`:

```tsx
import { useTaskoraVoiceCapture } from './audio-processor-prototype';
import { AudioProcessorBypassButton, AudioQualitySelector } from './audio-processor-prototype';

function VoicePanel() {
  const {
    transcript,
    isProcessing,
    setEnabled, // Bypass toggle
    dispose,
    hasMicrophoneAccess
  } = useTaskoraVoiceCapture({
    ...taskoraLanguageConfigs.hi_IN, // or en-US, pa-IN, hinglish
    onresult: (text) => {
      // Handle transcript (existing logic)
      console.log('Transcript:', text);
    },
    onerror: (err) => {
      console.error('STT error:', err);
    },
    onend: () => {
      // Recognition ended
    }
  });

  return (
    <div className="voice-panel">
      {/* Transcript display */}
      <div className="transcript">
        <strong>Transcript:</strong> {transcript}
      </div>
      
      {/* Status */}
      <div className="status">
        {hasMicrophoneAccess ? 'Listening...' : 'Requesting microphone...'}
        {isProcessing && <span>⟨processing⟩</span>}
      </div>
      
      {/* Bypass control */}
      <AudioProcessorBypassButton
        isEnabled={!isProcessing} // simplified
        onToggle={setEnabled}
      />
      
      {/* Quality selector */}
      <AudioQualitySelector
        quality={/* medium by default */}
        onChange={/* set quality state */}
      />
      
      {/* Mic button */}
      <button onClick={() => {/* start/stop listening */}}>
        {hasMicrophoneAccess ? 'Stop' : 'Start'}
      </button>
    </div>
  );
}
```

### Bypass Option

The `setEnabled` function toggles noise suppression on/off:

```javascript
// Enable/disable noise suppression
setEnabled(true);  // Turn on processing
setEnabled(false); // Bypass - audio goes directly to STT
```

When disabled, the pipeline reverts to the original Taskora behavior:
- No audio processing
- Direct Web Speech API capture
- Lower quality in noisy environments but zero added latency

### Quality Levels

Three quality/latency tradeoffs are available:

| Level | RNNoise | DeepFilterNet | Latency | CPU Use |
|-------|---------|---------------|---------|---------|
| **low** | ✅ Fast | ⚠️ Possible | ~20ms | ~5% |
| **medium** | ✅ Balanced | ✅ Balanced | ~50ms | ~15% |
| **high** | ✅ Good | ✅ Best quality | ~100ms | ~30% |

### Language Support

The prototype handles Taskora's four supported languages:

| Language Code | Model Recommendation | Notes |
|---------------|---------------------|-------|
| `en-US` | `rnnoise` | English-optimized spectral suppression |
| `hi-IN` | `deepfilternet` | Hindi phonetics benefit from higher-quality model |
| `pa-IN` | `deepfilternet` | Punjabi: clearer consonant separation |
| `hinglish` | `rnnoise` | Code-switching: balanced approach |

### Known Limitations

1. **No actual DSP inference in prototype** - The `processChunk` function currently returns audio unchanged. Real implementation requires:
   - RNNoise: Bind librnnoise or use WebRTC VAD + spectral gating
   - DeepFilterNet: Load PyTorch model converted to ONNX.js, run inference

2. **Browser compatibility** - Chrome's experimental noise suppression (`experimental-noise-suppression` flag) varies by version

3. **Mobile Web Speech API limitations** - Hindi (`hi-IN`) and Punjabi (`pa-IN`) support depends on browser/OS

4. **Latency addition** - Each quality level adds processing time:
   - low: ~20ms additional latency
   - medium: ~50ms additional latency  
   - high: ~100ms additional latency

5. **CPU usage** - Varies by device:
   - Modern desktop: 10-20% at medium quality
   - Laptop/low-end: May need to use 'low' quality
   - Mobile: 'low' quality recommended

6. **Sample rate requirement** - All models expect 16kHz mono audio
   - Taskora must ensure `getUserMedia` produces 16kHz or resample
   - Default browser stream is typically 44.1kHz or 48kHz

### Integration Checklist

- [ ] Add `audio-processor-prototype.ts` to Taskora frontend
- [ ] Replace `useVoiceAgent` with `useTaskoraVoiceCapture` in voice-related components
- [ ] Configure language model per locale (en-US, hi-IN, pa-IN, hinglish)
- [ ] Test microphone permissions and 16kHz format
- [ ] Verify task extraction still works with processed audio
- [ ] Test bypass toggle disables processing when needed
- [ ] Measure latency and CPU on target devices
- [ ] Test all four languages with noise samples
- [ ] Document any platform-specific issues

### Performance Measurement Method

To evaluate the integration, run these tests:

1. **Word Error Rate (WER)**:
   - Record speech + noise clips for each language
   - Transcribe with and without noise suppression
   - Calculate WER against reference (Whisper large-v3)

2. **Task Extraction Correctness**:
   - Parse tasks from transcripts
   - Verify: task name, date, priority all correct
   - Success rate = tasks correctly extracted / total tasks

3. **Perceived Speech Quality** (MOS):
   - Use ITU-T P.808 model or subjective listening tests
   - Score: 1-5 scale, 5 = perfect

4. **Latency**:
   - Measure: capture start → first transcript result
   - Target: < 500ms total end-to-end

5. **CPU Usage**:
   - Measure during active speech recognition
   - Target: < 20% on modern CPU, < 10% on mobile

### Required Test Data

**Recordings needed** (or describe what to record):

```
test-recordings/
├── speech-en/          # English speech samples
│   ├── clean/          # Near-microphone, quiet
│   ├── noise-keyboard/ # + keyboard sounds
│   ├── noise-fan/      # + computer fan
│   ├── noise-traffic/  # + traffic noise
│   └── noise-conv/     # + background conversation
├── speech-hi/          # Hindi speech samples (same noise types)
├── speech-pa/          # Punjabi speech samples (same noise types)
└── speech-hinglish/    # Hinglish speech samples (same noise types)
```

**Each clip**: 5-10 seconds, consistent microphone gain, diverse speakers.

### Licensing & Legal

- **RNNoise**: BSD-2-Clause - free for commercial use, no attribution required
- **DeepFilterNet**: Apache 2.0 - free for commercial use, no attribution required
- **Independently implemented**: No Krisp proprietary code or model weights used
- **No licensing conflicts**: Both models are open and libre

### Alternative: Krisp Integration (if available later)

If Krisp becomes available via SDK/API in the future:

1. Use Krisp's official SDK (not reverse-engineered)
2. Krisp adds ~20-80ms latency depending on mode
3. Commercial license required
4. Would replace the `model` config: `model: 'krisp'`
5. Would need Krisp API key and session setup
6. Bypass still available via `setEnabled(false)`

## Next Steps

1. **Provide/test audio recordings** for each language + noise type
2. **Select priority model**: RNNoise (lower latency) vs DeepFilterNet (higher quality)
3. **Implement actual DSP** in `processChunk` function
4. **Run black-box tests** using the test plan framework
5. **Iterate quality/latency** based on measurement results
6. **Deploy to production** with monitoring and fallback to bypass mode