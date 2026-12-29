#!/usr/bin/env node
/**
 * Repeatable Black-Box Audio Denoising Benchmark Harness for Taskora
 *
 * Runs locally available conditions through FFmpeg and records REAL measured
 * wall-time, Real-Time Factor (RTF), child/process CPU time, and RMS level
 * metrics. Does NOT fabricate WER, MOS, or task-extraction accuracy scores —
 * those fields remain null ("PENDING") until real recordings and a reference
 * transcription/extraction pass are supplied.
 *
 * Usage:
 *   node benchmark-harness.mjs --smoke-test
 *   node benchmark-harness.mjs --input ./test-recordings --out ./test-results
 *   node benchmark-harness.mjs --input ./test-recordings --rnnoise-model ./models/sh.rnnn
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

function parseArgs(argv) {
  const args = {
    input: null,
    out: path.resolve('test-results'),
    rnnoiseModel: null,
    smokeTest: false,
  };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--smoke-test') args.smokeTest = true;
    else if (arg === '--input') args.input = path.resolve(argv[++i]);
    else if (arg === '--out') args.out = path.resolve(argv[++i]);
    else if (arg === '--rnnoise-model') args.rnnoiseModel = path.resolve(argv[++i]);
  }
  return args;
}

function runFfmpeg(args) {
  const cpuBefore = process.cpuUsage();
  const t0 = performance.now();
  const res = spawnSync('ffmpeg', ['-hide_banner', '-y', ...args], {
    encoding: 'utf8',
    windowsHide: true,
  });
  const wallMs = performance.now() - t0;
  const cpuDelta = process.cpuUsage(cpuBefore);
  return {
    ok: res.status === 0,
    status: res.status,
    wallMs,
    selfCpuMs: (cpuDelta.user + cpuDelta.system) / 1000,
    stderr: res.stderr || '',
  };
}

function probeDurationSec(filePath) {
  const res = spawnSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath],
    { encoding: 'utf8', windowsHide: true },
  );
  if (res.status !== 0) return null;
  const val = Number.parseFloat((res.stdout || '').trim());
  return Number.isFinite(val) ? val : null;
}

function measureRmsDb(filePath, startSec = null, durationSec = null) {
  const args = ['-hide_banner'];
  if (startSec !== null) args.push('-ss', String(startSec));
  if (durationSec !== null) args.push('-t', String(durationSec));
  args.push('-i', filePath, '-af', 'astats=metadata=0:reset=0', '-f', 'null', '-');
  const res = spawnSync('ffmpeg', args, { encoding: 'utf8', windowsHide: true });
  const text = `${res.stderr || ''}\n${res.stdout || ''}`;
  const match = text.match(/RMS level dB:\s*(-?\d+(?:\.\d+)?|-inf)/i);
  if (!match) return null;
  return match[1] === '-inf' ? -120 : Number.parseFloat(match[1]);
}

function generateSmokeFixture(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const outFile = path.join(dir, 'synthetic_smoke_5s.wav');
  // 2s pink noise only (0-2s) + 3s of 440Hz+880Hz tone mixed with pink noise (2-5s)
  // Strictly for validating pipeline execution & noise-floor measurement.
  // NOT human speech; cannot be used for WER, MOS, or task extraction accuracy.
  const filter = [
    'anoisesrc=color=pink:amplitude=0.08:sample_rate=48000:duration=5[n];',
    'sine=frequency=440:sample_rate=48000:duration=3,adelay=2000|2000,volume=0.25[s1];',
    'sine=frequency=880:sample_rate=48000:duration=3,adelay=2000|2000,volume=0.12[s2];',
    '[n][s1][s2]amix=inputs=3:normalize=0[out]',
  ].join('');
  const res = runFfmpeg([
    '-filter_complex', filter,
    '-map', '[out]',
    '-ac', '1',
    '-ar', '48000',
    '-c:a', 'pcm_s16le',
    outFile,
  ]);
  if (!res.ok) {
    throw new Error(`Failed to generate smoke fixture:\n${res.stderr}`);
  }
  return outFile;
}

function collectAudioFiles(dir) {
  const exts = new Set(['.wav', '.mp3', '.m4a', '.flac', '.ogg', '.webm']);
  const results = [];
  const walk = (curr) => {
    for (const entry of fs.readdirSync(curr, { withFileTypes: true })) {
      const full = path.join(curr, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (exts.has(path.extname(entry.name).toLowerCase())) results.push(full);
    }
  };
  walk(dir);
  return results.sort();
}

function main() {
  const args = parseArgs(process.argv);
  const outAudioDir = path.join(args.out, 'processed');

  let inputs = [];
  if (args.smokeTest) {
    inputs = [generateSmokeFixture(path.join(args.out, 'fixtures'))];
  } else if (args.input && fs.existsSync(args.input)) {
    inputs = collectAudioFiles(args.input);
  }

  if (inputs.length === 0) {
    console.error('No input audio files found. Pass --input <dir> or --smoke-test.');
    process.exit(1);
  }

  fs.mkdirSync(outAudioDir, { recursive: true });

  const conditions = [
    { name: 'unprocessed', filter: null, note: 'Raw baseline resampled to 16 kHz mono' },
    { name: 'ffmpeg-hpf', filter: 'highpass=f=80', note: '80 Hz high-pass (rumble attenuation)' },
    { name: 'ffmpeg-afftdn', filter: 'highpass=f=80,afftdn=nf=-25', note: 'FFmpeg FFT spectral denoiser' },
    { name: 'ffmpeg-anlmdn', filter: 'aresample=16000,highpass=f=80,anlmdn=s=0.001', note: 'FFmpeg Non-Local Means denoiser (16 kHz)' },
  ];

  if (args.rnnoiseModel && fs.existsSync(args.rnnoiseModel)) {
    const escaped = args.rnnoiseModel.replace(/\\/g, '/').replace(/:/g, '\\:');
    conditions.push({
      name: 'ffmpeg-arnndn',
      filter: `arnndn=m='${escaped}'`,
      note: 'FFmpeg RNNoise RNN denoiser (48 kHz native)',
    });
  }

  const results = [];
  for (const inputFile of inputs) {
    const durationSec = probeDurationSec(inputFile);
    const stem = path.basename(inputFile, path.extname(inputFile));

    for (const cond of conditions) {
      const outFile = path.join(outAudioDir, `${stem}__${cond.name}.wav`);
      const ffArgs = ['-i', inputFile];
      if (cond.filter) ffArgs.push('-af', cond.filter);
      // RNNoise expects 48 kHz; final output normalized to 16 kHz mono for STT parity.
      ffArgs.push('-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', outFile);

      const run = runFfmpeg(ffArgs);
      if (!run.ok) {
        results.push({
          clip: path.basename(inputFile),
          condition: cond.name,
          ok: false,
          error: run.stderr.slice(-400),
        });
        continue;
      }

      const noiseFloorDb = args.smokeTest ? measureRmsDb(outFile, 0.1, 1.7) : null;
      const signalPlusNoiseDb = args.smokeTest ? measureRmsDb(outFile, 2.2, 2.6) : null;
      const snrEstimateDb =
        noiseFloorDb !== null && signalPlusNoiseDb !== null
          ? Number((signalPlusNoiseDb - noiseFloorDb).toFixed(2))
          : null;

      results.push({
        clip: path.basename(inputFile),
        condition: cond.name,
        note: cond.note,
        ok: true,
        durationSec: durationSec !== null ? Number(durationSec.toFixed(3)) : null,
        wallTimeMs: Number(run.wallMs.toFixed(2)),
        realTimeFactor:
          durationSec && durationSec > 0
            ? Number((run.wallMs / 1000 / durationSec).toFixed(4))
            : null,
        noiseFloorDb: noiseFloorDb !== null ? Number(noiseFloorDb.toFixed(2)) : null,
        signalPlusNoiseDb:
          signalPlusNoiseDb !== null ? Number(signalPlusNoiseDb.toFixed(2)) : null,
        snrEstimateDb,
        wer: null,
        taskExtractionAccuracy: null,
        mos: null,
      });
    }
  }

  const report = {
    generatedAt: new Date().toISOString(),
    mode: args.smokeTest ? 'synthetic-smoke-test' : 'recorded-dataset',
    disclaimer: args.smokeTest
      ? 'Synthetic pink-noise + dual-tone fixture ONLY. Validates harness execution, wall-time/RTF, and noise-floor delta. NOT valid for speech WER, MOS, or task extraction evaluation.'
      : 'Speech WER, MOS, and task extraction fields remain null until Whisper/STT reference scoring is executed.',
    unavailableConditions: [
      ...(args.rnnoiseModel ? [] : ['ffmpeg-arnndn (supply --rnnoise-model <file.rnnn>)']),
      'krisp (requires Krisp Microphone endpoint active in Windows + recorded clips)',
      'browser-nse (requires Chrome WebRTC capture)',
      'deepfilternet (requires DeepFilterNet CLI or ONNX runtime + weights)',
    ],
    results,
  };

  fs.writeFileSync(
    path.join(args.out, 'benchmark-results.json'),
    JSON.stringify(report, null, 2),
  );

  const lines = [
    `# Benchmark Results (${report.mode})`,
    '',
    `Generated: ${report.generatedAt}`,
    '',
    `> ${report.disclaimer}`,
    '',
    '| Clip | Condition | Wall Time (ms) | RTF | Noise Floor (dBFS) | Tone+Noise (dBFS) | SNR Est. (dB) | WER | Task Acc | MOS |',
    '|------|-----------|---------------:|----:|-------------------:|------------------:|--------------:|----:|---------:|----:|',
    ...results.map((r) =>
      r.ok
        ? `| ${r.clip} | ${r.condition} | ${r.wallTimeMs} | ${r.realTimeFactor ?? 'n/a'} | ${r.noiseFloorDb ?? 'n/a'} | ${r.signalPlusNoiseDb ?? 'n/a'} | ${r.snrEstimateDb ?? 'n/a'} | pending | pending | pending |`
        : `| ${r.clip} | ${r.condition} | ERROR | - | - | - | - | - | - | - |`,
    ),
    '',
    '## Pending / Unavailable Conditions',
    ...report.unavailableConditions.map((c) => `- ${c}`),
    '',
  ];
  fs.writeFileSync(path.join(args.out, 'comparison-table.md'), lines.join('\n'));
  console.log(lines.join('\n'));
}

main();
