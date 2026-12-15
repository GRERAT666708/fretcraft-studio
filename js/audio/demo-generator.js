/**
 * Built-in Guitar Demo Audio Generator
 * Synthesizes 3 realistic plucked guitar AudioBuffers offline so visitors can test
 * the FULL real transcription + difficulty grading + 3-tier arrangement pipeline with one click.
 */

import { synthesizePluckedStringPCM } from './guitar-synth.js';

export const DEMO_TRACKS = [
  {
    id: 'folk-beginner',
    title: '民谣分解练习（C-G-Am-F）',
    subtitle: '96 BPM · 开放把位分解 · 适合体验入门级评定',
    badge: '偏入门',
    badgeClass: 'beginner',
    bpm: 96,
    tone: 'acoustic',
    events: buildFolkArpeggioEvents(96),
  },
  {
    id: 'fingerstyle-intermediate',
    title: '午后指弹小品（G大调交替低音）',
    subtitle: '112 BPM · 根音+旋律双声部 · 适合体验中等级评定',
    badge: '偏中等',
    badgeClass: 'intermediate',
    bpm: 112,
    tone: 'nylon',
    events: buildFingerstyleEvents(112),
  },
  {
    id: 'neoclassical-master',
    title: '高把位独奏（Am 炫技片段）',
    subtitle: '136 BPM · 大横按+12品快速十六分跑动 · 适合体验大师级评定',
    badge: '偏大师',
    badgeClass: 'master',
    bpm: 136,
    tone: 'electric',
    events: buildMasterSoloEvents(136),
  },
];

function buildFolkArpeggioEvents(bpm) {
  const beat = 60 / bpm;
  const eighth = beat / 2;
  // Classic 5-3-2-3-1-3-2-3 arpeggio across C, G, Am, Em
  const chords = [
    [48, 55, 60, 55, 64, 55, 60, 55], // C major (C3 G3 C4 E4)
    [43, 55, 59, 55, 67, 55, 59, 55], // G major (G2 G3 B3 G4)
    [45, 52, 60, 52, 64, 52, 60, 52], // Am (A2 E3 C4 E4)
    [40, 52, 59, 55, 64, 59, 55, 52], // Em (E2 E3 G3 B3 E4)
  ];
  const events = [];
  chords.forEach((pattern, mIdx) => {
    const mStart = mIdx * 4 * beat + 0.15;
    pattern.forEach((midi, step) => {
      events.push({
        midi,
        time: mStart + step * eighth,
        duration: step === 0 ? beat * 1.9 : beat * 0.95,
        velocity: step === 0 ? 0.92 : 0.75,
      });
    });
  });
  return events;
}

function buildFingerstyleEvents(bpm) {
  const beat = 60 / bpm;
  const eighth = beat / 2;
  const events = [];
  // 4 measures of G -> Em -> C -> D7 with alternating bass + upper melody
  const measures = [
    {
      // G
      bass: [43, 50, 43, 50],
      mel: [
        [0, 59], [1, 62], [2, 67], [3.5, 66], [4, 67], [5, 64], [6, 62],
      ],
    },
    {
      // Em
      bass: [40, 47, 40, 47],
      mel: [
        [0, 64], [1, 62], [2, 59], [3, 55], [4, 59], [5, 62], [6, 64], [7, 62],
      ],
    },
    {
      // C
      bass: [48, 52, 48, 55],
      mel: [
        [0, 60], [1.5, 64], [2, 67], [4, 64], [5, 62], [6, 60], [7, 59],
      ],
    },
    {
      // D7 -> G resolution
      bass: [50, 45, 50, 45],
      mel: [
        [0, 62], [1, 66], [2, 69], [3, 66], [4, 67], [5, 66], [6, 62],
      ],
    },
  ];

  measures.forEach((m, mIdx) => {
    const mStart = mIdx * 4 * beat + 0.15;
    m.bass.forEach((midi, bIdx) => {
      events.push({
        midi,
        time: mStart + bIdx * beat,
        duration: beat * 0.95,
        velocity: 0.88,
      });
    });
    m.mel.forEach(([eighthIdx, midi]) => {
      events.push({
        midi,
        time: mStart + eighthIdx * eighth,
        duration: eighth * 1.6,
        velocity: 0.8,
      });
    });
  });
  return events;
}

function buildMasterSoloEvents(bpm) {
  const beat = 60 / bpm;
  const s16 = beat / 4;
  const events = [];
  // Measure 1: Am high position (5th-12th fret) rapid 16th-note arpeggio + chord hits
  // Measure 2: F major barre chord + high scale run
  // Measure 3: Dm7 -> E7 diminished sweep
  // Measure 4: Am high climax (fret 12-17) + final full chord
  const m1Start = 0.15;
  // Beat 1 barre Am (A2 E3 A3 C4 E4)
  [45, 52, 57, 60, 64].forEach((m, i) =>
    events.push({ midi: m, time: m1Start + i * 0.014, duration: beat * 0.9, velocity: 0.9 })
  );
  // 16th-note run across frets 5-12
  const run1 = [64, 67, 69, 72, 76, 72, 69, 67, 69, 71, 72, 76];
  run1.forEach((m, idx) => {
    events.push({
      midi: m,
      time: m1Start + beat + idx * s16,
      duration: s16 * 1.4,
      velocity: 0.82,
    });
  });

  // Measure 2: F barre (F2 C3 F3 A3 C4 F4) + melodic leaps
  const m2Start = m1Start + 4 * beat;
  [41, 48, 53, 57, 60, 65].forEach((m, i) =>
    events.push({ midi: m, time: m2Start + i * 0.014, duration: beat * 0.9, velocity: 0.9 })
  );
  const run2 = [65, 69, 72, 77, 76, 72, 69, 65, 67, 69, 71, 72];
  run2.forEach((m, idx) => {
    events.push({
      midi: m,
      time: m2Start + beat + idx * s16,
      duration: s16 * 1.35,
      velocity: 0.82,
    });
  });

  // Measure 3: Dm -> E7 harmonic minor run
  const m3Start = m1Start + 8 * beat;
  [50, 57, 62, 65].forEach((m, i) =>
    events.push({ midi: m, time: m3Start + i * 0.012, duration: beat * 0.85, velocity: 0.88 })
  );
  [65, 69, 74, 72, 71, 69].forEach((m, idx) => {
    events.push({
      midi: m,
      time: m3Start + beat + idx * s16,
      duration: s16 * 1.4,
      velocity: 0.82,
    });
  });
  [40, 47, 52, 56, 59, 64].forEach((m, i) =>
    events.push({ midi: m, time: m3Start + 2.5 * beat + i * 0.012, duration: beat * 0.7, velocity: 0.9 })
  );
  [68, 71, 76, 74, 71, 68].forEach((m, idx) => {
    events.push({
      midi: m,
      time: m3Start + 3 * beat + idx * (s16 * 0.7),
      duration: s16 * 1.2,
      velocity: 0.84,
    });
  });

  // Measure 4: High climax fret 12-17 + Am resolution
  const m4Start = m1Start + 12 * beat;
  const climax = [76, 77, 76, 74, 72, 71, 69, 72, 76, 81];
  climax.forEach((m, idx) => {
    events.push({
      midi: m,
      time: m4Start + idx * s16,
      duration: idx === climax.length - 1 ? beat * 1.6 : s16 * 1.35,
      velocity: 0.86,
    });
  });
  [45, 52, 57, 60, 64, 69].forEach((m, i) =>
    events.push({ midi: m, time: m4Start + 3 * beat + i * 0.018, duration: beat * 1.4, velocity: 0.95 })
  );

  return events;
}

/**
 * Render one of the built-in demo tracks into a real stereo AudioBuffer
 * @param {string} demoId
 * @returns {Promise<{ audioBuffer: AudioBuffer, demo: object }>}
 */
export async function generateDemoAudioBuffer(demoId) {
  const demo = DEMO_TRACKS.find((d) => d.id === demoId) || DEMO_TRACKS[0];
  const sampleRate = 44100;
  const maxEnd = demo.events.reduce((acc, e) => Math.max(acc, e.time + e.duration), 4) + 0.8;
  const totalSamples = Math.ceil(maxEnd * sampleRate);

  const left = new Float32Array(totalSamples);
  const right = new Float32Array(totalSamples);
  const pcmCache = new Map();

  for (const ev of demo.events) {
    const key = `${demo.tone}:${ev.midi}`;
    let pcm = pcmCache.get(key);
    if (!pcm) {
      pcm = synthesizePluckedStringPCM(ev.midi, sampleRate, demo.tone, 2.2);
      pcmCache.set(key, pcm);
    }
    const startIdx = Math.floor(ev.time * sampleRate);
    const durSamples = Math.min(pcm.length, Math.floor((ev.duration + 0.35) * sampleRate));
    // Gentle stereo panning by pitch (bass slightly left, treble slightly right)
    const pan = Math.max(-0.28, Math.min(0.28, (ev.midi - 58) * 0.015));
    const gainL = (ev.velocity || 0.8) * (0.55 - pan * 0.35);
    const gainR = (ev.velocity || 0.8) * (0.55 + pan * 0.35);

    const fadeLen = Math.min(durSamples, Math.floor(sampleRate * 0.05));
    for (let i = 0; i < durSamples; i++) {
      const idx = startIdx + i;
      if (idx >= totalSamples) break;
      let env = 1.0;
      if (i > durSamples - fadeLen) {
        env = (durSamples - i) / fadeLen;
      }
      const s = pcm[i] * env;
      left[idx] += s * gainL;
      right[idx] += s * gainR;
    }
  }

  // Normalize stereo buffer softly
  let peak = 0.001;
  for (let i = 0; i < totalSamples; i++) {
    const a = Math.max(Math.abs(left[i]), Math.abs(right[i]));
    if (a > peak) peak = a;
  }
  const norm = 0.88 / peak;
  for (let i = 0; i < totalSamples; i++) {
    left[i] *= norm;
    right[i] *= norm;
  }

  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const ctx = new AudioCtx();
  const audioBuffer = ctx.createBuffer(2, totalSamples, sampleRate);
  audioBuffer.copyToChannel(left, 0);
  audioBuffer.copyToChannel(right, 1);
  await ctx.close().catch(() => {});

  return { audioBuffer, demo };
}
