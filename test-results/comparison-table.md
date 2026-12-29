# Benchmark Results (synthetic-smoke-test)

Generated: 2026-12-29T05:58:19.525Z

> Synthetic pink-noise + dual-tone fixture ONLY. Validates harness execution, wall-time/RTF, and noise-floor delta. NOT valid for speech WER, MOS, or task extraction evaluation.

| Clip | Condition | Wall Time (ms) | RTF | Noise Floor (dBFS) | Tone+Noise (dBFS) | SNR Est. (dB) | WER | Task Acc | MOS |
|------|-----------|---------------:|----:|-------------------:|------------------:|--------------:|----:|---------:|----:|
| synthetic_smoke_5s.wav | unprocessed | 112.79 | 0.0226 | -36.88 | -30.96 | 5.93 | pending | pending | pending |
| synthetic_smoke_5s.wav | ffmpeg-hpf | 102.91 | 0.0206 | -39.33 | -31.51 | 7.82 | pending | pending | pending |
| synthetic_smoke_5s.wav | ffmpeg-afftdn | 125.94 | 0.0252 | -50.45 | -32.81 | 17.64 | pending | pending | pending |
| synthetic_smoke_5s.wav | ffmpeg-anlmdn | 144.22 | 0.0288 | -39.32 | -31.51 | 7.8 | pending | pending | pending |

## Pending / Unavailable Conditions
- ffmpeg-arnndn (supply --rnnoise-model <file.rnnn>)
- krisp (requires Krisp Microphone endpoint active in Windows + recorded clips)
- browser-nse (requires Chrome WebRTC capture)
- deepfilternet (requires DeepFilterNet CLI or ONNX runtime + weights)
