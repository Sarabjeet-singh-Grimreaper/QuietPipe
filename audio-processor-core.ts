/**
 * Independent Audio Processing Core for Taskora
 *
 * Implements a zero-dependency, permissively-licensed audio preprocessing
 * pipeline with pluggable backends (RNNoise WASM, DeepFilterNet, Browser NSE,
 * built-in HPF/VAD gate, and clean bypass).
 *
 * No Krisp proprietary code or model weights are used or copied.
 *
 * Key architectural notes:
 * - RNNoise (BSD-2-Clause) and DeepFilterNet (Apache-2.0) operate natively at
 *   48 kHz mono with 480-sample (10 ms) frames.
 * - Speech-to-text backends like Whisper / Gemini audio typically expect 16 kHz mono.
 * - Browser Web Speech API (SpeechRecognition) captures directly from the OS
 *   default microphone and CANNOT consume a processed MediaStream in-browser;
 *   processed PCM must be sent to a stream/buffer-capable STT backend (or routed
 *   through a virtual audio device for desktop testing).
 */

export type NoiseSuppressionModel =
  | 'basic-dsp'
  | 'rnnoise'
  | 'deepfilternet'
  | 'browser'
  | 'none';

export type QualityLevel = 'low' | 'medium' | 'high';

export type TaskoraLanguage = 'en-US' | 'hi-IN' | 'pa-IN' | 'hinglish';

export interface AudioProcessorConfig {
  model: NoiseSuppressionModel;
  quality: QualityLevel;
  language: TaskoraLanguage;
  enabled: boolean;
  /** Input sample rate in Hz (typically 48000 or 44100 from getUserMedia). */
  inputSampleRate?: number;
  /** Output sample rate in Hz (48000 for RNNoise/DeepFilterNet, 16000 for Whisper/VAD). */
  outputSampleRate?: number;
  /** RMS threshold for hangover VAD (0..1 linear amplitude). */
  vadThreshold?: number;
  /** Minimum gain applied to non-speech frames during basic-dsp gating (0..1). */
  noiseFloorGain?: number;
  /** Hangover duration in ms to avoid clipping trailing syllables. */
  hangoverMs?: number;
}

export interface ProcessFrameResult {
  samples: Float32Array;
  sampleRate: number;
  speechDetected: boolean;
  rms: number;
  bypassed: boolean;
  latencyMs: number;
}

export interface NoiseSuppressionBackend {
  readonly id: NoiseSuppressionModel;
  readonly expectedSampleRate: number;
  readonly frameSize: number;
  /** Process exactly one mono Float32 frame at expectedSampleRate. */
  processFrame(frame: Float32Array, quality: QualityLevel): Float32Array;
  dispose?(): void;
}

/**
 * Default per-language recommendations.
 * Provisional pending real black-box evaluation on recorded Taskora clips.
 */
export const taskoraLanguageConfigs: Record<TaskoraLanguage, AudioProcessorConfig> = {
  'en-US': {
    model: 'rnnoise',
    quality: 'medium',
    language: 'en-US',
    enabled: true,
    inputSampleRate: 48000,
    outputSampleRate: 16000,
    vadThreshold: 0.012,
    noiseFloorGain: 0.15,
    hangoverMs: 250,
  },
  'hi-IN': {
    model: 'deepfilternet',
    quality: 'medium',
    language: 'hi-IN',
    enabled: true,
    inputSampleRate: 48000,
    outputSampleRate: 16000,
    vadThreshold: 0.01,
    noiseFloorGain: 0.2,
    hangoverMs: 300,
  },
  'pa-IN': {
    model: 'deepfilternet',
    quality: 'medium',
    language: 'pa-IN',
    enabled: true,
    inputSampleRate: 48000,
    outputSampleRate: 16000,
    vadThreshold: 0.01,
    noiseFloorGain: 0.2,
    hangoverMs: 300,
  },
  hinglish: {
    model: 'rnnoise',
    quality: 'medium',
    language: 'hinglish',
    enabled: true,
    inputSampleRate: 48000,
    outputSampleRate: 16000,
    vadThreshold: 0.01,
    noiseFloorGain: 0.2,
    hangoverMs: 280,
  },
};

export const DEFAULT_AUDIO_CONFIG: AudioProcessorConfig = {
  ...taskoraLanguageConfigs['en-US'],
  model: 'basic-dsp',
};

/** 48 kHz / 10 ms standard frame size used by RNNoise and DeepFilterNet. */
export const NEURAL_FRAME_SAMPLES_48K = 480;

/**
 * Downmix interleaved or planar channels to mono Float32.
 */
export function downmixPlanarToMono(channels: readonly Float32Array[]): Float32Array {
  if (channels.length === 0) {
    return new Float32Array(0);
  }
  if (channels.length === 1) {
    return new Float32Array(channels[0]);
  }
  const length = channels[0].length;
  const out = new Float32Array(length);
  const scale = 1 / channels.length;
  for (let ch = 0; ch < channels.length; ch++) {
    const src = channels[ch];
    for (let i = 0; i < length; i++) {
      out[i] += src[i] * scale;
    }
  }
  return out;
}

/**
 * Clamp samples to [-1, 1] and replace non-finite values with 0.
 */
export function sanitizeSamples(input: Float32Array): Float32Array {
  const out = new Float32Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const v = input[i];
    if (!Number.isFinite(v)) {
      out[i] = 0;
    } else if (v > 1) {
      out[i] = 1;
    } else if (v < -1) {
      out[i] = -1;
    } else {
      out[i] = v;
    }
  }
  return out;
}

/**
 * Linear interpolation resampler suitable for prototype speech pipelines.
 * Production note: prefer a windowed-sinc resampler (e.g., libsamplerate/soxr
 * WASM or OfflineAudioContext) when downsampling to prevent aliasing.
 */
export function resampleLinear(
  input: Float32Array,
  fromRate: number,
  toRate: number,
): Float32Array {
  if (fromRate <= 0 || toRate <= 0) {
    throw new Error(`Invalid sample rates: ${fromRate} -> ${toRate}`);
  }
  if (input.length === 0 || fromRate === toRate) {
    return new Float32Array(input);
  }
  const ratio = fromRate / toRate;
  const outLength = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const srcPos = i * ratio;
    const idx = Math.floor(srcPos);
    const frac = srcPos - idx;
    const a = input[Math.min(idx, input.length - 1)];
    const b = input[Math.min(idx + 1, input.length - 1)];
    out[i] = a + (b - a) * frac;
  }
  return out;
}

/**
 * Compute root-mean-square amplitude of a mono buffer.
 */
export function computeRms(chunk: Float32Array): number {
  if (chunk.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < chunk.length; i++) {
    sumSq += chunk[i] * chunk[i];
  }
  return Math.sqrt(sumSq / chunk.length);
}

/**
 * Simple energy-based speech detector (stateless).
 */
export function detectSpeechEnergy(
  chunk: Float32Array,
  threshold = 0.012,
): boolean {
  return computeRms(chunk) > threshold;
}

/**
 * 2nd-order Butterworth high-pass biquad filter (direct form II transposed).
 * Useful at ~80 Hz to attenuate fan hum, AC rumble, and traffic low-end.
 */
export class HighPassFilter {
  private readonly b0: number;
  private readonly b1: number;
  private readonly b2: number;
  private readonly a1: number;
  private readonly a2: number;
  private z1 = 0;
  private z2 = 0;

  constructor(cutoffHz: number, sampleRate: number, q = Math.SQRT1_2) {
    const omega = (2 * Math.PI * cutoffHz) / sampleRate;
    const cosW = Math.cos(omega);
    const sinW = Math.sin(omega);
    const alpha = sinW / (2 * q);
    const a0 = 1 + alpha;

    this.b0 = (1 + cosW) / 2 / a0;
    this.b1 = -(1 + cosW) / a0;
    this.b2 = (1 + cosW) / 2 / a0;
    this.a1 = (-2 * cosW) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  process(input: Float32Array): Float32Array {
    const out = new Float32Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const x = input[i];
      const y = this.b0 * x + this.z1;
      this.z1 = this.b1 * x - this.a1 * y + this.z2;
      this.z2 = this.b2 * x - this.a2 * y;
      out[i] = y;
    }
    return out;
  }

  reset(): void {
    this.z1 = 0;
    this.z2 = 0;
  }
}

/**
 * Smoothed energy-based VAD with hangover so short voice commands and quiet
 * trailing syllables are not clipped between words.
 */
export class HangoverVad {
  private hangoverSamplesRemaining = 0;
  private readonly hangoverSamples: number;
  private readonly threshold: number;

  constructor(sampleRate: number, threshold = 0.012, hangoverMs = 250) {
    this.threshold = threshold;
    this.hangoverSamples = Math.max(0, Math.round((sampleRate * hangoverMs) / 1000));
  }

  update(chunk: Float32Array): { active: boolean; rms: number } {
    const rms = computeRms(chunk);
    if (rms > this.threshold) {
      this.hangoverSamplesRemaining = this.hangoverSamples;
      return { active: true, rms };
    }
    if (this.hangoverSamplesRemaining > 0) {
      this.hangoverSamplesRemaining = Math.max(
        0,
        this.hangoverSamplesRemaining - chunk.length,
      );
      return { active: true, rms };
    }
    return { active: false, rms };
  }

  reset(): void {
    this.hangoverSamplesRemaining = 0;
  }
}

/**
 * Fixed-size frame accumulator for neural denoisers that require exact frame
 * lengths (e.g., 480 samples at 48 kHz for RNNoise / DeepFilterNet).
 */
export class FrameAccumulator {
  private buffer: Float32Array = new Float32Array(0);
  readonly frameSize: number;

  constructor(frameSize: number) {
    if (frameSize <= 0) {
      throw new Error(`frameSize must be positive, got ${frameSize}`);
    }
    this.frameSize = frameSize;
  }

  push(chunk: Float32Array): Float32Array[] {
    const combined = new Float32Array(this.buffer.length + chunk.length);
    combined.set(this.buffer, 0);
    combined.set(chunk, this.buffer.length);

    const frames: Float32Array[] = [];
    let offset = 0;
    while (offset + this.frameSize <= combined.length) {
      frames.push(combined.slice(offset, offset + this.frameSize));
      offset += this.frameSize;
    }
    this.buffer = combined.slice(offset);
    return frames;
  }

  flush(padWithZeros = true): Float32Array | null {
    if (this.buffer.length === 0) return null;
    if (!padWithZeros) {
      const rest = this.buffer;
      this.buffer = new Float32Array(0);
      return rest;
    }
    const padded = new Float32Array(this.frameSize);
    padded.set(this.buffer, 0);
    this.buffer = new Float32Array(0);
    return padded;
  }

  reset(): void {
    this.buffer = new Float32Array(0);
  }
}

/**
 * Configurable audio processor pipeline with instant bypass and pluggable
 * neural denoiser backend.
 */
export class TaskoraAudioProcessor {
  private config: AudioProcessorConfig;
  private hpf: HighPassFilter;
  private vad: HangoverVad;
  private currentGain = 1;
  private backend: NoiseSuppressionBackend | null;
  private frameAccumulator: FrameAccumulator | null;

  constructor(
    config: AudioProcessorConfig,
    backend: NoiseSuppressionBackend | null = null,
  ) {
    this.config = { ...config };
    this.backend = backend;
    const workRate =
      backend?.expectedSampleRate ?? config.inputSampleRate ?? 48000;
    this.hpf = new HighPassFilter(80, workRate);
    this.vad = new HangoverVad(
      workRate,
      config.vadThreshold ?? 0.012,
      config.hangoverMs ?? 250,
    );
    this.frameAccumulator = backend
      ? new FrameAccumulator(backend.frameSize)
      : null;
  }

  getConfig(): AudioProcessorConfig {
    return { ...this.config };
  }

  setEnabled(enabled: boolean): void {
    this.config = { ...this.config, enabled };
    if (!enabled) {
      this.currentGain = 1;
    }
  }

  setQuality(quality: QualityLevel): void {
    this.config = { ...this.config, quality };
  }

  setModel(model: NoiseSuppressionModel): void {
    this.config = { ...this.config, model };
  }

  processChunk(
    input: Float32Array,
    inputSampleRate = this.config.inputSampleRate ?? 48000,
    channels?: readonly Float32Array[],
  ): ProcessFrameResult {
    const startMs = globalThis.performance?.now?.() ?? Date.now();
    const mono = channels ? downmixPlanarToMono(channels) : sanitizeSamples(input);
    const outRate = this.config.outputSampleRate ?? 16000;

    // Instant bypass or browser/none modes: skip DSP, only resample if needed.
    if (
      !this.config.enabled ||
      this.config.model === 'none' ||
      this.config.model === 'browser'
    ) {
      const resampled = resampleLinear(mono, inputSampleRate, outRate);
      const endMs = globalThis.performance?.now?.() ?? Date.now();
      return {
        samples: resampled,
        sampleRate: outRate,
        speechDetected: detectSpeechEnergy(mono, this.config.vadThreshold ?? 0.012),
        rms: computeRms(mono),
        bypassed: true,
        latencyMs: endMs - startMs,
      };
    }

    // If a real neural backend (RNNoise WASM / DeepFilterNet ONNX) is attached,
    // resample to its native rate (48 kHz) and run fixed-size frames.
    if (
      this.backend &&
      this.frameAccumulator &&
      (this.config.model === 'rnnoise' || this.config.model === 'deepfilternet')
    ) {
      const modelInput = resampleLinear(
        mono,
        inputSampleRate,
        this.backend.expectedSampleRate,
      );
      const frames = this.frameAccumulator.push(modelInput);
      const processedParts = frames.map((frame) =>
        this.backend!.processFrame(frame, this.config.quality),
      );
      const totalLen = processedParts.reduce((acc, p) => acc + p.length, 0);
      const joined = new Float32Array(totalLen);
      let cursor = 0;
      for (const part of processedParts) {
        joined.set(part, cursor);
        cursor += part.length;
      }
      const { active, rms } = this.vad.update(joined.length ? joined : modelInput);
      const resampled = resampleLinear(
        joined,
        this.backend.expectedSampleRate,
        outRate,
      );
      const endMs = globalThis.performance?.now?.() ?? Date.now();
      return {
        samples: resampled,
        sampleRate: outRate,
        speechDetected: active,
        rms,
        bypassed: false,
        latencyMs: endMs - startMs,
      };
    }

    // Built-in permissively licensed DSP fallback (works immediately with zero weights):
    // 80 Hz high-pass rumble filter + hangover VAD soft gain attenuation.
    const workRate = this.config.inputSampleRate ?? inputSampleRate;
    const atWorkRate = resampleLinear(mono, inputSampleRate, workRate);
    const filtered = this.hpf.process(atWorkRate);
    const { active, rms } = this.vad.update(filtered);

    const floorGain =
      this.config.quality === 'high'
        ? Math.min(this.config.noiseFloorGain ?? 0.15, 0.1)
        : this.config.quality === 'low'
          ? Math.max(this.config.noiseFloorGain ?? 0.15, 0.35)
          : (this.config.noiseFloorGain ?? 0.15);

    const targetGain = active ? 1 : floorGain;
    const smoothing = active ? 0.35 : 0.08;
    const gated = new Float32Array(filtered.length);
    for (let i = 0; i < filtered.length; i++) {
      this.currentGain += (targetGain - this.currentGain) * smoothing;
      gated[i] = filtered[i] * this.currentGain;
    }

    const resampled = resampleLinear(gated, workRate, outRate);
    const endMs = globalThis.performance?.now?.() ?? Date.now();
    return {
      samples: resampled,
      sampleRate: outRate,
      speechDetected: active,
      rms,
      bypassed: false,
      latencyMs: endMs - startMs,
    };
  }

  reset(): void {
    this.hpf.reset();
    this.vad.reset();
    this.frameAccumulator?.reset();
    this.currentGain = 1;
  }

  dispose(): void {
    this.backend?.dispose?.();
    this.reset();
  }
}
