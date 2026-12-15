/**
 * Viterbi / Dynamic Programming Guitar Fretboard Fingering Optimizer
 * Assigns optimal (string, fret) coordinates to polyphonic note sequences,
 * minimizing hand position shifts, excessive finger stretch, and awkward cross-string inversions,
 * and infers expressive guitar techniques (bend, hammer-on, pull-off, slide, barre).
 */

import {
  getEffectiveOpenMidis,
  getCandidatePositionsForMidi,
  fitMidiToGuitarRange,
} from './tunings.js';

const MAX_STATES_PER_SLICE = 28;

/**
 * Evaluate ergonomic cost of a single simultaneous chord/slice fingering.
 * @param {Array<{ string: number, fret: number, midi: number }>} combo
 * @param {object} weights
 */
function scoreSliceCombo(combo, weights) {
  const nonOpen = combo.filter((c) => c.fret > 0);
  const frets = nonOpen.map((c) => c.fret);
  const minFret = frets.length ? Math.min(...frets) : 0;
  const maxFret = frets.length ? Math.max(...frets) : 0;
  const span = frets.length > 1 ? maxFret - minFret : 0;
  const avgFret = frets.length ? frets.reduce((a, b) => a + b, 0) / frets.length : 0;
  const openCount = combo.length - nonOpen.length;

  let cost = 0;

  // Prefer open strings naturally
  cost -= openCount * weights.openBonus;

  // Prefer comfortable lower-to-mid positions unless melody forces high frets
  cost += avgFret * weights.fretHeightWeight;
  if (maxFret > weights.preferredMaxFret) {
    cost += (maxFret - weights.preferredMaxFret) * weights.highFretPenalty;
  }

  // Span penalty (guitar hand comfortable span <= 4 frets; wider gets progressively expensive)
  const comfortableSpan = avgFret >= 7 ? 5 : 4;
  if (span > comfortableSpan) {
    cost += 14 + (span - comfortableSpan) * weights.extremeStretchPenalty;
  } else {
    cost += span * weights.spanWeight;
  }

  // Check if barre is required (4+ fretted notes or 3+ sharing minFret)
  const minFretCount = frets.filter((f) => f === minFret).length;
  const needsBarre =
    (nonOpen.length >= 5) ||
    (nonOpen.length >= 3 && minFretCount >= 2 && combo.length >= 4);
  if (needsBarre) {
    cost += weights.barrePenalty;
  }

  // Encourage natural string-pitch ordering (lower pitch on higher string index)
  for (let i = 0; i < combo.length; i++) {
    for (let j = i + 1; j < combo.length; j++) {
      const a = combo[i];
      const b = combo[j];
      if ((a.midi < b.midi && a.string < b.string) || (a.midi > b.midi && a.string > b.string)) {
        cost += 2.2;
      }
    }
  }

  // Hand anchor position (0 if all open, else mean fretted position)
  const handPos = frets.length ? (minFret + maxFret) / 2 : 1.5;

  return { cost, handPos, minFret, maxFret, span, needsBarre };
}

/**
 * Enumerate valid non-overlapping string assignments for a slice of simultaneous notes.
 */
function enumerateSliceStates(sliceNotes, openMidis, maxFret, weights) {
  // Sort low-to-high pitch; limit to max 6 strings
  let notes = [...sliceNotes].sort((a, b) => a.midi - b.midi);
  if (notes.length > 6) {
    // Keep lowest bass, highest melody, and strongest inner voices
    const bass = notes[0];
    const treble = notes[notes.length - 1];
    const middle = notes
      .slice(1, -1)
      .sort((a, b) => (b.velocity || 0.7) - (a.velocity || 0.7))
      .slice(0, 4);
    notes = [bass, ...middle, treble].sort((a, b) => a.midi - b.midi);
  }

  // Build candidates per note (folding extreme out-of-range pitches into guitar range)
  const perNoteCands = notes.map((n) => {
    const fittedMidi = fitMidiToGuitarRange(n.midi, openMidis, maxFret);
    let cands = getCandidatePositionsForMidi(fittedMidi, openMidis, maxFret);
    if (!cands.length) {
      cands = getCandidatePositionsForMidi(fittedMidi, openMidis, 22);
    }
    return { note: { ...n, midi: fittedMidi }, cands };
  });

  const combos = [];
  const usedStrings = new Uint8Array(6);
  const current = [];

  function backtrack(idx) {
    if (combos.length > 260) return;
    if (idx === perNoteCands.length) {
      const scored = scoreSliceCombo(current, weights);
      combos.push({
        assignments: current.map((x) => ({ ...x })),
        ...scored,
      });
      return;
    }

    const { note, cands } = perNoteCands[idx];
    // Order candidates by fret proximity to keep search focused
    for (let i = 0; i < cands.length; i++) {
      const { string, fret } = cands[i];
      if (usedStrings[string]) continue;
      usedStrings[string] = 1;
      current.push({ note, string, fret, midi: note.midi });
      backtrack(idx + 1);
      current.pop();
      usedStrings[string] = 0;
    }
  }

  backtrack(0);

  // Fallback if all notes collided on strings (e.g. two notes only playable on low E): drop colliding secondary note
  if (!combos.length) {
    const fallbackAssign = [];
    const taken = new Set();
    for (const { note, cands } of perNoteCands) {
      const free = cands.find((c) => !taken.has(c.string));
      if (free) {
        taken.add(free.string);
        fallbackAssign.push({ note, string: free.string, fret: free.fret, midi: note.midi });
      }
    }
    if (fallbackAssign.length) {
      combos.push({
        assignments: fallbackAssign,
        ...scoreSliceCombo(fallbackAssign, weights),
      });
    }
  }

  combos.sort((a, b) => a.cost - b.cost);
  return combos.slice(0, MAX_STATES_PER_SLICE);
}

/**
 * Solve optimal fretboard fingering across an entire sequence of quantized notes using Viterbi DP.
 * @param {Array} notes - Quantized notes with totalStep, startTime, duration, midi
 * @param {{ tuningId?: string, capo?: number, maxFret?: number, tier?: 'beginner'|'intermediate'|'master', allowTechniques?: boolean }} options
 */
export function optimizeFretboard(notes, options = {}) {
  const {
    tuningId = 'standard',
    capo = 0,
    maxFret = 22,
    tier = 'master',
    allowTechniques = true,
  } = options;

  const openMidis = getEffectiveOpenMidis(tuningId, capo);
  if (!notes || !notes.length) {
    return { notes: [], slices: [], openMidis };
  }

  const weights =
    tier === 'beginner'
      ? {
          openBonus: 1.4,
          fretHeightWeight: 0.72,
          preferredMaxFret: 4,
          highFretPenalty: 5.5,
          spanWeight: 1.25,
          extremeStretchPenalty: 12.0,
          barrePenalty: 12.0,
          shiftWeight: 1.15,
        }
      : tier === 'intermediate'
      ? {
          openBonus: 0.75,
          fretHeightWeight: 0.36,
          preferredMaxFret: 9,
          highFretPenalty: 2.5,
          spanWeight: 0.85,
          extremeStretchPenalty: 8.5,
          barrePenalty: 2.2,
          shiftWeight: 0.85,
        }
      : {
          openBonus: 0.45,
          fretHeightWeight: 0.16,
          preferredMaxFret: 15,
          highFretPenalty: 0.8,
          spanWeight: 0.65,
          extremeStretchPenalty: 6.0,
          barrePenalty: 0.6,
          shiftWeight: 0.7,
        };

  // Group notes into chronological simultaneous slices by totalStep (or 35ms bucket if no totalStep)
  const sliceMap = new Map();
  for (const n of notes) {
    const key = n.totalStep != null ? n.totalStep : Math.round(n.startTime * 28);
    if (!sliceMap.has(key)) sliceMap.set(key, []);
    sliceMap.get(key).push(n);
  }
  const orderedKeys = Array.from(sliceMap.keys()).sort((a, b) => a - b);

  const sliceStates = orderedKeys.map((k) => {
    const sNotes = sliceMap.get(k);
    const states = enumerateSliceStates(sNotes, openMidis, maxFret, weights);
    return {
      key: k,
      startTime: sNotes[0].startTime,
      states,
    };
  });

  // Viterbi forward pass
  const T = sliceStates.length;
  const dp = new Array(T);
  const back = new Array(T);

  dp[0] = sliceStates[0].states.map((s) => s.cost);
  back[0] = sliceStates[0].states.map(() => -1);

  for (let t = 1; t < T; t++) {
    const curStates = sliceStates[t].states;
    const prevStates = sliceStates[t - 1].states;
    const dt = Math.max(0.08, sliceStates[t].startTime - sliceStates[t - 1].startTime);
    const speedFactor = Math.min(2.6, 0.35 / dt + 0.55);

    dp[t] = new Array(curStates.length);
    back[t] = new Array(curStates.length);

    for (let j = 0; j < curStates.length; j++) {
      const cur = curStates[j];
      let bestCost = Infinity;
      let bestPrev = 0;

      for (let i = 0; i < prevStates.length; i++) {
        const prev = prevStates[i];
        const shiftDist = Math.abs(cur.handPos - prev.handPos);
        const transCost = shiftDist * weights.shiftWeight * speedFactor;
        const total = dp[t - 1][i] + transCost + cur.cost;
        if (total < bestCost) {
          bestCost = total;
          bestPrev = i;
        }
      }
      dp[t][j] = bestCost;
      back[t][j] = bestPrev;
    }
  }

  // Backtrack best state per slice
  const chosenStates = new Array(T);
  let lastBest = 0;
  for (let j = 1; j < dp[T - 1].length; j++) {
    if (dp[T - 1][j] < dp[T - 1][lastBest]) lastBest = j;
  }
  chosenStates[T - 1] = lastBest;
  for (let t = T - 2; t >= 0; t--) {
    chosenStates[t] = back[t + 1][chosenStates[t + 1]];
  }

  // Flatten into final fretted note list and slice metadata
  const frettedNotes = [];
  const resolvedSlices = [];
  const lastNoteOnString = new Array(6).fill(null);

  for (let t = 0; t < T; t++) {
    const state = sliceStates[t].states[chosenStates[t]];
    if (!state) continue;

    const sliceFretted = [];
    for (const item of state.assignments) {
      let technique = '';
      let bendSemitones = 0;

      if (allowTechniques) {
        if ((item.note.maxBendSemitones || 0) >= 0.72 && item.fret >= 2) {
          technique = 'b';
          bendSemitones = Math.min(2, Math.round(item.note.maxBendSemitones * 2) / 2);
        } else {
          const prevStrNote = lastNoteOnString[item.string];
          if (prevStrNote) {
            const gap = item.note.startTime - prevStrNote.startTime;
            const fretDiff = item.fret - prevStrNote.fret;
            if (gap >= 0.045 && gap <= 0.21 && prevStrNote.endTime >= item.note.startTime - 0.04) {
              if (fretDiff >= 1 && fretDiff <= 3 && prevStrNote.fret > 0) {
                technique = 'h';
              } else if (fretDiff <= -1 && fretDiff >= -3 && item.fret > 0) {
                technique = 'p';
              } else if (Math.abs(fretDiff) >= 3 && Math.abs(fretDiff) <= 7 && item.fret > 0 && prevStrNote.fret > 0) {
                technique = 's';
              }
            }
          }
        }
      }

      const fn = {
        ...item.note,
        midi: item.midi,
        string: item.string,
        fret: item.fret,
        technique,
        bendSemitones,
        isBarre: state.needsBarre && item.fret === state.minFret && item.fret > 0,
      };
      frettedNotes.push(fn);
      sliceFretted.push(fn);
      lastNoteOnString[item.string] = fn;
    }

    resolvedSlices.push({
      key: sliceStates[t].key,
      startTime: sliceStates[t].startTime,
      handPos: state.handPos,
      span: state.span,
      minFret: state.minFret,
      maxFret: state.maxFret,
      needsBarre: state.needsBarre,
      notes: sliceFretted,
    });
  }

  frettedNotes.sort((a, b) => a.startTime - b.startTime || a.string - b.string);
  return { notes: frettedNotes, slices: resolvedSlices, openMidis };
}
