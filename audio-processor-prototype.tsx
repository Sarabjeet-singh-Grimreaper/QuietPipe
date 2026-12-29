/**
 * React Hooks and UI Controls for Taskora Audio Preprocessing
 *
 * Important browser limitation:
 * - Browser Web Speech API (`SpeechRecognition`) captures directly from the OS
 *   default microphone and does NOT accept a custom MediaStream or Float32Array.
 * - `useAudioProcessor()` produces processed 16 kHz mono PCM ready to stream
 *   or upload to Whisper / faster-whisper / Deepgram / Gemini audio endpoints.
 * - When `sttMode === 'web-speech'`, noise suppression is limited to browser
 *   `getUserMedia` flags or an OS-level virtual microphone.
 *
 * No Krisp proprietary code or model weights are used or copied.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_AUDIO_CONFIG,
  TaskoraAudioProcessor,
  taskoraLanguageConfigs,
  type AudioProcessorConfig,
  type NoiseSuppressionBackend,
  type NoiseSuppressionModel,
  type ProcessFrameResult,
  type QualityLevel,
  type TaskoraLanguage,
} from './audio-processor-core';

export {
  DEFAULT_AUDIO_CONFIG,
  TaskoraAudioProcessor,
  taskoraLanguageConfigs,
};
export type {
  AudioProcessorConfig,
  NoiseSuppressionBackend,
  NoiseSuppressionModel,
  ProcessFrameResult,
  QualityLevel,
  TaskoraLanguage,
};

export interface UseAudioProcessorOptions {
  initialConfig?: Partial<AudioProcessorConfig>;
  backend?: NoiseSuppressionBackend | null;
}

export function useAudioProcessor(options: UseAudioProcessorOptions = {}) {
  const [config, setConfig] = useState<AudioProcessorConfig>({
    ...DEFAULT_AUDIO_CONFIG,
    ...options.initialConfig,
  });
  const [lastResult, setLastResult] = useState<ProcessFrameResult | null>(null);
  const processorRef = useRef<TaskoraAudioProcessor | null>(null);

  useEffect(() => {
    const instance = new TaskoraAudioProcessor(config, options.backend ?? null);
    processorRef.current = instance;
    return () => {
      instance.dispose();
      if (processorRef.current === instance) {
        processorRef.current = null;
      }
    };
  }, [
    config.model,
    config.language,
    config.inputSampleRate,
    config.outputSampleRate,
    config.vadThreshold,
    config.noiseFloorGain,
    config.hangoverMs,
    options.backend,
  ]);

  useEffect(() => {
    processorRef.current?.setEnabled(config.enabled);
  }, [config.enabled]);

  useEffect(() => {
    processorRef.current?.setQuality(config.quality);
  }, [config.quality]);

  const setEnabled = useCallback((enabled: boolean) => {
    setConfig((prev) => ({ ...prev, enabled }));
  }, []);

  const setQuality = useCallback((quality: QualityLevel) => {
    setConfig((prev) => ({ ...prev, quality }));
  }, []);

  const setModel = useCallback((model: NoiseSuppressionModel) => {
    setConfig((prev) => ({ ...prev, model }));
  }, []);

  const setLanguage = useCallback((language: TaskoraLanguage) => {
    const preset = taskoraLanguageConfigs[language];
    setConfig((prev) => ({
      ...prev,
      ...preset,
      enabled: prev.enabled,
      quality: prev.quality,
    }));
  }, []);

  const processChunk = useCallback(
    (
      chunk: Float32Array,
      sampleRate?: number,
      channels?: readonly Float32Array[],
    ): ProcessFrameResult => {
      const processor = processorRef.current;
      if (!processor) {
        return {
          samples: chunk,
          sampleRate: sampleRate ?? config.outputSampleRate ?? 16000,
          speechDetected: false,
          rms: 0,
          bypassed: true,
          latencyMs: 0,
        };
      }
      const result = processor.processChunk(chunk, sampleRate, channels);
      setLastResult(result);
      return result;
    },
    [config.outputSampleRate],
  );

  const dispose = useCallback(() => {
    processorRef.current?.dispose();
    processorRef.current = null;
  }, []);

  return {
    config,
    isEnabled: config.enabled,
    lastResult,
    setEnabled,
    setQuality,
    setModel,
    setLanguage,
    processChunk,
    dispose,
  };
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onend: (() => void) | null;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

declare global {
  interface Window {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  }
}

export interface TaskoraVoiceCaptureConfig extends Partial<AudioProcessorConfig> {
  /**
   * 'web-speech': preserves existing browser SpeechRecognition flow (uses OS mic directly).
   * 'pcm-capture': captures processed 16 kHz mono PCM chunks for Whisper/Gemini/Deepgram.
   */
  sttMode?: 'web-speech' | 'pcm-capture';
  backend?: NoiseSuppressionBackend | null;
  onResult?: (transcript: string) => void;
  onProcessedChunk?: (result: ProcessFrameResult) => void;
  onError?: (error: unknown) => void;
  onEnd?: () => void;
}

/**
 * Extended voice capture hook preserving Taskora's existing voice workflow
 * while adding a bypass toggle, quality selector, and pluggable DSP pipeline.
 */
export function useTaskoraVoiceCapture(options: TaskoraVoiceCaptureConfig = {}) {
  const {
    sttMode = 'web-speech',
    backend = null,
    onResult,
    onProcessedChunk,
    onError,
    onEnd,
    ...initialConfig
  } = options;

  const processorState = useAudioProcessor({ initialConfig, backend });
  const [hasMicrophoneAccess, setHasMicrophoneAccess] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [transcript, setTranscript] = useState('');

  const streamRef = useRef<MediaStream | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const scriptNodeRef = useRef<ScriptProcessorNode | null>(null);

  const stop = useCallback(() => {
    try {
      recognitionRef.current?.stop();
    } catch {
      // Recognition may already be stopped.
    }
    recognitionRef.current = null;

    scriptNodeRef.current?.disconnect();
    scriptNodeRef.current = null;
    sourceRef.current?.disconnect();
    sourceRef.current = null;

    if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
      void audioCtxRef.current.close();
    }
    audioCtxRef.current = null;

    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setHasMicrophoneAccess(false);
    setIsListening(false);
  }, []);

  const start = useCallback(async () => {
    stop();
    try {
      const mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression:
            processorState.config.enabled &&
            processorState.config.model === 'browser',
          autoGainControl: true,
        },
      });
      streamRef.current = mediaStream;
      setHasMicrophoneAccess(true);
      setIsListening(true);

      if (sttMode === 'pcm-capture') {
        const audioCtx = new AudioContext();
        const source = audioCtx.createMediaStreamSource(mediaStream);
        // Prototype note: replace ScriptProcessorNode with AudioWorkletNode
        // in production to keep DSP off the main UI thread.
        const node = audioCtx.createScriptProcessor(2048, 1, 1);
        node.onaudioprocess = (event) => {
          const input = event.inputBuffer.getChannelData(0);
          const result = processorState.processChunk(input, audioCtx.sampleRate);
          onProcessedChunk?.(result);
        };
        source.connect(node);
        node.connect(audioCtx.destination);

        audioCtxRef.current = audioCtx;
        sourceRef.current = source;
        scriptNodeRef.current = node;
        return;
      }

      // Preserve existing Web Speech API flow.
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SR) {
        const err = new Error('Web Speech API is not supported in this browser.');
        onError?.(err);
        stop();
        return;
      }

      const recognition = new SR();
      recognition.lang =
        processorState.config.language === 'hinglish'
          ? 'en-IN'
          : processorState.config.language;
      recognition.interimResults = false;
      recognition.continuous = false;
      recognition.maxAlternatives = 1;

      recognition.onresult = (event) => {
        const text = event.results[0]?.[0]?.transcript?.trim() ?? '';
        setTranscript(text);
        onResult?.(text);
      };
      recognition.onerror = (event) => {
        onError?.(event);
      };
      recognition.onend = () => {
        setIsListening(false);
        onEnd?.();
      };

      recognitionRef.current = recognition;
      recognition.start();
    } catch (err) {
      onError?.(err);
      stop();
    }
  }, [
    onEnd,
    onError,
    onProcessedChunk,
    onResult,
    processorState,
    stop,
    sttMode,
  ]);

  useEffect(() => stop, [stop]);

  return {
    ...processorState,
    transcript,
    isListening,
    hasMicrophoneAccess,
    start,
    stop,
    stream: streamRef.current,
  };
}

export function AudioProcessorBypassButton({
  isEnabled,
  onToggle,
}: {
  isEnabled: boolean;
  onToggle: (enabled: boolean) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onToggle(!isEnabled)}
      aria-pressed={isEnabled}
      style={{
        padding: '8px 16px',
        fontSize: '14px',
        cursor: 'pointer',
        border: '1px solid #cbd5e1',
        borderRadius: '6px',
        background: isEnabled ? '#e0f2fe' : '#f1f5f9',
        color: '#0f172a',
      }}
    >
      {isEnabled ? 'Disable Noise Suppression' : 'Enable Noise Suppression'}
    </button>
  );
}

const QUALITY_LEVELS: readonly QualityLevel[] = ['low', 'medium', 'high'];

const QUALITY_LABELS: Record<QualityLevel, string> = {
  low: 'Low (fast, low CPU)',
  medium: 'Medium (balanced)',
  high: 'High (slower, higher CPU)',
};

export function AudioQualitySelector({
  quality,
  onChange,
}: {
  quality: QualityLevel;
  onChange: (quality: QualityLevel) => void;
}) {
  return (
    <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
      <span style={{ fontSize: '12px', color: '#475569' }}>Quality:</span>
      {QUALITY_LEVELS.map((level) => (
        <button
          key={level}
          type="button"
          onClick={() => onChange(level)}
          aria-pressed={quality === level}
          style={{
            padding: '4px 10px',
            fontSize: '12px',
            border: '1px solid #94a3b8',
            borderRadius: '6px',
            background: quality === level ? '#0369a1' : 'transparent',
            color: quality === level ? '#ffffff' : '#1e293b',
            cursor: 'pointer',
          }}
        >
          {QUALITY_LABELS[level]}
        </button>
      ))}
    </div>
  );
}
