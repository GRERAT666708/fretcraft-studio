/**
 * 3-Tier Playable Guitar Arrangement Engine
 * Generates Beginner (入门), Intermediate (中等), and Master (大师) tabs
 * from a single quantized transcription + chord progression, each playable on guitar
 * and audibly distinct when auditioned with the built-in synth.
 */

import { optimizeFretboard } from './fretboard-optimizer.js';
import { analyzeDifficulty } from './difficulty-analyzer.js';
import { getEffectiveOpenMidis } from './tunings.js';
import { getChordVoicing, transposeChordSymbol } from '../transcription/chord-detector.js';

export const ARRANGEMENT_META = {
  beginner: {
    id: 'beginner',
    label: '入门版',
    enLabel: 'Beginner',
    badgeColor: '#22c55e',
    summary: '开放把位（0–4品）· 去大横按 · 四分/八分规整节奏 · 根音+主旋律清晰精简',
  },
  intermediate: {
    id: 'intermediate',
    label: '中等版',
    enLabel: 'Intermediate',
    badgeColor: '#f59e0b',
    summary: '中低把位（0–9品）· 保留核心分解/扫弦与旋律双声部 · 基础滑音与击弦',
  },
  master: {
    id: 'master',
    label: '大师版',
    enLabel: 'Master',
    badgeColor: '#f43f5e',
    summary: '忠实还原完整原曲复音 · 全指板 0–22 品 · 十六分细节与推弦/滑音/击勾弦',
  },
};

/**
 * Build Beginner-simplified note sequence:
 * - Snaps rhythm to 8th-note grid (drops rapid 16th-note passing clutter)
 * - Caps simultaneous voices per step to max 2 (bass + top melody)
 * - Injects easy open-position chord voicing on measure downbeats if chord is known & bar had dense harmony
 * - Folds extreme high notes down an octave so everything fits comfortably within frets 0-4
 */
function simplifyNotesForBeginner(quantized, openMidis, capo) {
  const { measures, stepSec, gridOrigin } = quantized;
  const lowestOpen = Math.min(...openMidis);
  const highestEasy = Math.max(...openMidis) + 4; // Fret 4 on 1st string

  const outNotes = [];

  for (const m of measures) {
    const mNotes = m.notes || [];
    if (!mNotes.length) continue;

    // Group measure notes onto 8th-note grid (even stepInMeasure: 0, 2, 4, 6...)
    const eighthBuckets = new Map();
    for (const n of mNotes) {
      const snappedStep = Math.min(
        m.stepsPerMeasure - 2,
        Math.round(n.stepInMeasure / 2) * 2
      );
      if (!eighthBuckets.has(snappedStep)) eighthBuckets.set(snappedStep, []);
      eighthBuckets.get(snappedStep).push(n);
    }

    const primaryChord = m.chords && m.chords[0] ? m.chords[0] : null;
    const hasPolyInMeasure = mNotes.length >= 4;

    const sortedSteps = Array.from(eighthBuckets.keys()).sort((a, b) => a - b);
    for (const step of sortedSteps) {
      const bucket = eighthBuckets.get(step);
      bucket.sort((a, b) => a.midi - b.midi);

      let chosen = [];

      // On beat 1 (step 0) when a measure has rich harmony, give a clean 3-note open chord anchor or bass+melody
      if (step === 0 && primaryChord && hasPolyInMeasure && bucket.length >= 3) {
        const shapeName = transposeChordSymbol(primaryChord.name, -capo);
        const easyVoicing = getChordVoicing(shapeName, { preferEasy: true });
        if (easyVoicing && easyVoicing.easy) {
          // Pick root + 2 comfortable upper chord tones from the open voicing
          const chordMidis = [];
          for (let vIdx = 0; vIdx < 6; vIdx++) {
            const fret = easyVoicing.frets[vIdx];
            if (fret >= 0 && fret <= 4) {
              const strIdx = 5 - vIdx;
              chordMidis.push(openMidis[strIdx] + fret);
            }
          }
          chordMidis.sort((a, b) => a - b);
          const picked =
            chordMidis.length >= 3
              ? [chordMidis[0], chordMidis[Math.floor(chordMidis.length / 2)], chordMidis[chordMidis.length - 1]]
              : chordMidis;
          chosen = picked.map((midi, i) => ({
            ...bucket[0],
            id: `beg_${m.index}_${step}_${i}`,
            midi,
            stepInMeasure: step,
            totalStep: m.index * m.stepsPerMeasure + step,
            startTime: gridOrigin + (m.index * m.stepsPerMeasure + step) * stepSec,
            duration: Math.max(stepSec * 2, bucket[0].duration),
            durationSteps: Math.max(2, bucket[0].durationSteps),
            maxBendSemitones: 0,
          }));
        }
      }

      if (!chosen.length) {
        // Keep top melody + lowest bass if sufficiently separated, else single clearest note
        if (bucket.length === 1) {
          chosen = [bucket[0]];
        } else {
          const low = bucket[0];
          const high = bucket[bucket.length - 1];
          if (high.midi - low.midi >= 5 && step % 4 === 0) {
            chosen = [low, high];
          } else {
            // Prefer strong top melody on off-beats
            chosen = [high];
          }
        }

        chosen = chosen.map((n, i) => {
          // Fold pitch into easy frets 0..4 range
          let mMidi = n.midi;
          while (mMidi > highestEasy && mMidi - 12 >= lowestOpen) mMidi -= 12;
          while (mMidi < lowestOpen) mMidi += 12;

          const totalStep = m.index * m.stepsPerMeasure + step;
          return {
            ...n,
            id: `beg_${m.index}_${step}_${i}`,
            midi: mMidi,
            stepInMeasure: step,
            totalStep,
            startTime: gridOrigin + totalStep * stepSec,
            duration: Math.max(stepSec * 2, n.duration),
            endTime: gridOrigin + totalStep * stepSec + Math.max(stepSec * 2, n.duration),
            durationSteps: Math.max(2, Math.round(n.durationSteps / 2) * 2),
            maxBendSemitones: 0,
          };
        });
      }

      // Deduplicate identical MIDI pitches in this bucket
      const seenMidi = new Set();
      for (const c of chosen) {
        if (!seenMidi.has(c.midi)) {
          seenMidi.add(c.midi);
          outNotes.push(c);
        }
      }
    }
  }

  return outNotes;
}

/**
 * Build Intermediate note sequence:
 * - Preserves 8th + essential 16th rhythmic drive (thins overly dense 16th clusters > 10 notes/bar)
 * - Caps simultaneous voices to 3-4 (clean bass + inner harmony + melody)
 * - Keeps pitches primarily within fret 0..10 comfortable neck range
 */
function simplifyNotesForIntermediate(quantized, openMidis) {
  const { measures } = quantized;
  const lowestOpen = Math.min(...openMidis);
  const highestMid = Math.max(...openMidis) + 10;
  const outNotes = [];

  for (const m of measures) {
    const mNotes = m.notes || [];
    if (!mNotes.length) continue;

    // Group by exact 16th step
    const stepMap = new Map();
    for (const n of mNotes) {
      if (!stepMap.has(n.stepInMeasure)) stepMap.set(n.stepInMeasure, []);
      stepMap.get(n.stepInMeasure).push(n);
    }

    const steps = Array.from(stepMap.keys()).sort((a, b) => a - b);
    const tooDense = steps.length > 10;

    for (let idx = 0; idx < steps.length; idx++) {
      const step = steps[idx];
      // If extremely dense 16th shred bar, drop every other off-beat 16th note
      if (tooDense && step % 2 === 1 && idx % 2 === 1) continue;

      const bucket = [...stepMap.get(step)].sort((a, b) => a.midi - b.midi);
      let picked;
      if (bucket.length <= 3) {
        picked = bucket;
      } else {
        // Bass + strongest inner + top melody (up to 4 on beat 1, 3 elsewhere)
        const maxV = step === 0 ? 4 : 3;
        const inner = bucket
          .slice(1, -1)
          .sort((a, b) => (b.velocity || 0.7) - (a.velocity || 0.7))
          .slice(0, maxV - 2);
        picked = [bucket[0], ...inner, bucket[bucket.length - 1]].sort((a, b) => a.midi - b.midi);
      }

      for (let i = 0; i < picked.length; i++) {
        const n = picked[i];
        let mMidi = n.midi;
        while (mMidi > highestMid && mMidi - 12 >= lowestOpen) mMidi -= 12;
        while (mMidi < lowestOpen) mMidi += 12;

        outNotes.push({
          ...n,
          id: `mid_${m.index}_${step}_${i}`,
          midi: mMidi,
          // Keep moderate bends only if >= 1 semitone
          maxBendSemitones: (n.maxBendSemitones || 0) >= 1.1 ? n.maxBendSemitones : 0,
        });
      }
    }
  }

  return outNotes;
}

/**
 * Generate Beginner, Intermediate, and Master playable tabs + difficulty reports.
 * @param {object} quantized - Output from quantizeToMeasures + detectChordsForMeasures
 * @param {{ tuningId?: string, capo?: number }} options
 */
export function generateThreeTierArrangements(quantized, options = {}) {
  const { tuningId = 'standard', capo = 0 } = options;
  const openMidis = getEffectiveOpenMidis(tuningId, capo);

  // 1. Master (faithful full transcription anchored to chord shapes)
  const masterFretted = optimizeFretboard(quantized.notes, {
    tuningId,
    capo,
    maxFret: 22,
    tier: 'master',
    allowTechniques: true,
    measures: quantized.measures,
  });

  // 2. Intermediate (comfortable mid-neck, balanced harmony + melody)
  const midRaw = simplifyNotesForIntermediate(quantized, openMidis);
  const intermediateFretted = optimizeFretboard(midRaw, {
    tuningId,
    capo,
    maxFret: 12,
    tier: 'intermediate',
    allowTechniques: true,
    measures: quantized.measures,
  });

  // 3. Beginner (open position 0-4, simplified rhythm & no barre)
  const begRaw = simplifyNotesForBeginner(quantized, openMidis, capo);
  const beginnerFretted = optimizeFretboard(begRaw, {
    tuningId,
    capo,
    maxFret: 5,
    tier: 'beginner',
    allowTechniques: false,
    measures: quantized.measures,
  });

  function packArrangement(tierId, fretted) {
    const measures = quantized.measures.map((m) => ({
      ...m,
      notes: fretted.notes.filter((n) => n.measureIndex === m.index),
    }));
    const difficulty = analyzeDifficulty({
      notes: fretted.notes,
      slices: fretted.slices,
      measures,
      bpm: quantized.bpm,
    });
    return {
      tierId,
      meta: ARRANGEMENT_META[tierId],
      tuningId,
      capo,
      bpm: quantized.bpm,
      timeSignature: quantized.timeSignature,
      beatsPerMeasure: quantized.beatsPerMeasure,
      stepsPerMeasure: quantized.stepsPerMeasure,
      openMidis: fretted.openMidis,
      notes: fretted.notes,
      slices: fretted.slices,
      measures,
      difficulty,
    };
  }

  const master = packArrangement('master', masterFretted);
  const intermediate = packArrangement('intermediate', intermediateFretted);
  const beginner = packArrangement('beginner', beginnerFretted);

  return {
    originalDifficulty: master.difficulty,
    tiers: {
      beginner,
      intermediate,
      master,
    },
  };
}
