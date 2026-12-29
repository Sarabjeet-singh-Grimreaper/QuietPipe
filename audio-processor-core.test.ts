import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  FrameAccumulator,
  HangoverVad,
  HighPassFilter,
  NEURAL_FRAME_SAMPLES_48K,
  TaskoraAudioProcessor,
  computeRms,
  downmixPlanarToMono,
  resampleLinear,
  sanitizeSamples,
  taskoraLanguageConfigs,
} from './audio-processor-core.ts';

function makeSine(freqHz: number, sampleRate: number, samples: number, amp = 0.5): Float32Array {
  const out = new Float32Array(samples);
  for (let i = 0; i < samples; i++) {
    out[i] = amp * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
  }
  return out;
}

describe('audio-processor-core', () => {
  it('defines valid hyphenated language config keys', () => {
    assert.deepEqual(
      Object.keys(taskoraLanguageConfigs).sort(),
      ['en-US', 'hi-IN', 'hinglish', 'pa-IN'],
    );
  });

  it('downmixes stereo planar buffers to mono accurately', () => {
    const left = new Float32Array([0.8, 0.2, -0.4]);
    const right = new Float32Array([0.2, 0.6, -0.8]);
    const mono = downmixPlanarToMono([left, right]);
    assert.equal(mono.length, 3);
    assert.ok(Math.abs(mono[0] - 0.5) < 1e-6);
    assert.ok(Math.abs(mono[1] - 0.4) < 1e-6);
    assert.ok(Math.abs(mono[2] - -0.6) < 1e-6);
  });

  it('sanitizes NaN, Infinity, and out-of-range samples', () => {
    const clean = sanitizeSamples(new Float32Array([NaN, Infinity, -Infinity, 2.5, -3.1, 0.25]));
    assert.deepEqual(Array.from(clean), [0, 0, 0, 1, -1, 0.25]);
  });

  it('resamples 48 kHz to 16 kHz with exact 3:1 length ratio', () => {
    const input = makeSine(440, 48000, 4800, 0.5);
    const out = resampleLinear(input, 48000, 16000);
    assert.equal(out.length, 1600);
    assert.ok(Math.abs(computeRms(out) - computeRms(input)) < 0.05);
  });

  it('high-pass filter strongly attenuates 30 Hz rumble vs 1 kHz speech band', () => {
    const sr = 48000;
    const rumble = makeSine(30, sr, sr / 2, 0.5);
    const speech = makeSine(1000, sr, sr / 2, 0.5);

    const hpf1 = new HighPassFilter(80, sr);
    const hpf2 = new HighPassFilter(80, sr);
    const rumbleOut = hpf1.process(rumble).slice(sr / 4);
    const speechOut = hpf2.process(speech).slice(sr / 4);

    assert.ok(
      computeRms(rumbleOut) < computeRms(rumble) * 0.25,
      '30 Hz rumble should be attenuated > 12 dB',
    );
    assert.ok(
      computeRms(speechOut) > computeRms(speech) * 0.9,
      '1 kHz speech tone should pass largely unchanged',
    );
  });

  it('hangover VAD holds speech state briefly after signal drops', () => {
    const vad = new HangoverVad(16000, 0.02, 100);
    const loud = makeSine(440, 16000, 160, 0.2);
    const quiet = new Float32Array(160);
    assert.equal(vad.update(loud).active, true);
    assert.equal(vad.update(quiet).active, true); // within 100 ms hangover
    for (let i = 0; i < 15; i++) {
      vad.update(quiet);
    }
    assert.equal(vad.update(quiet).active, false); // after hangover expires
  });

  it('frame accumulator emits exact 480-sample neural frames', () => {
    const acc = new FrameAccumulator(NEURAL_FRAME_SAMPLES_48K);
    assert.equal(acc.push(new Float32Array(300)).length, 0);
    const frames = acc.push(new Float32Array(700)); // total 1000 -> 2 frames, 40 remainder
    assert.equal(frames.length, 2);
    assert.equal(frames[0].length, 480);
    assert.equal(frames[1].length, 480);
    const tail = acc.flush(true);
    assert.equal(tail?.length, 480);
  });

  it('supports instant bypass and custom neural backend', () => {
    let calls = 0;
    const mockBackend = {
      id: 'rnnoise' as const,
      expectedSampleRate: 48000,
      frameSize: 480,
      processFrame(frame: Float32Array) {
        calls++;
        const out = new Float32Array(frame.length);
        for (let i = 0; i < frame.length; i++) out[i] = frame[i] * 0.5;
        return out;
      },
    };

    const proc = new TaskoraAudioProcessor(
      {
        model: 'rnnoise',
        quality: 'medium',
        language: 'en-US',
        enabled: true,
        inputSampleRate: 48000,
        outputSampleRate: 16000,
      },
      mockBackend,
    );

    const activeRes = proc.processChunk(makeSine(440, 48000, 960, 0.4), 48000);
    assert.equal(activeRes.bypassed, false);
    assert.equal(calls, 2);
    assert.equal(activeRes.sampleRate, 16000);
    assert.equal(activeRes.samples.length, 320);

    proc.setEnabled(false);
    const bypassRes = proc.processChunk(makeSine(440, 48000, 960, 0.4), 48000);
    assert.equal(bypassRes.bypassed, true);
    assert.equal(calls, 2); // backend not invoked during bypass
  });
});
