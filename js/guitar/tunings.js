/**
 * Guitar Tunings & Capo Utilities
 *
 * String indexing convention used across the entire codebase:
 *   string = 0  -> 1st string (highest pitch, e.g. E4, top line of TAB)
 *   string = 1  -> 2nd string (B3)
 *   string = 2  -> 3rd string (G3)
 *   string = 3  -> 4th string (D3)
 *   string = 4  -> 5th string (A2)
 *   string = 5  -> 6th string (lowest pitch, e.g. E2, bottom line of TAB)
 */

import { NOTE_NAMES } from '../transcription/chord-detector.js';

export const GUITAR_TUNINGS = {
  standard: {
    id: 'standard',
    label: '标准调弦 (E A D G B E)',
    shortLabel: 'Standard',
    // Ordered string 0 (high E1) -> string 5 (low E6)
    openMidis: [64, 59, 55, 50, 45, 40],
    stringLabels: ['e', 'B', 'G', 'D', 'A', 'E'],
  },
  dropD: {
    id: 'dropD',
    label: 'Drop D (D A D G B E)',
    shortLabel: 'Drop D',
    openMidis: [64, 59, 55, 50, 45, 38],
    stringLabels: ['e', 'B', 'G', 'D', 'A', 'D'],
  },
  halfStepDown: {
    id: 'halfStepDown',
    label: '降半音 (Eb Ab Db Gb Bb Eb)',
    shortLabel: 'Eb Std',
    openMidis: [63, 58, 54, 49, 44, 39],
    stringLabels: ['eb', 'Bb', 'Gb', 'Db', 'Ab', 'Eb'],
  },
  dadgad: {
    id: 'dadgad',
    label: 'DADGAD 指弹调弦',
    shortLabel: 'DADGAD',
    openMidis: [62, 57, 55, 50, 45, 38],
    stringLabels: ['d', 'A', 'G', 'D', 'A', 'D'],
  },
  openG: {
    id: 'openG',
    label: 'Open G (D G D G B D)',
    shortLabel: 'Open G',
    openMidis: [62, 59, 55, 50, 43, 38],
    stringLabels: ['d', 'B', 'G', 'D', 'G', 'D'],
  },
};

export function getTuning(tuningId = 'standard') {
  return GUITAR_TUNINGS[tuningId] || GUITAR_TUNINGS.standard;
}

/**
 * Get effective open-string MIDI pitches after applying Capo (0..7)
 * @param {string} tuningId
 * @param {number} capo
 * @returns {number[]} 6 MIDI numbers (string 0 -> string 5)
 */
export function getEffectiveOpenMidis(tuningId = 'standard', capo = 0) {
  const t = getTuning(tuningId);
  const shift = Math.max(0, Math.min(10, Math.round(capo || 0)));
  return t.openMidis.map((m) => m + shift);
}

/**
 * Return all playable { string, fret } positions for a given MIDI note
 */
export function getCandidatePositionsForMidi(midi, openMidis, maxFret = 22) {
  const positions = [];
  for (let s = 0; s < 6; s++) {
    const fret = midi - openMidis[s];
    if (fret >= 0 && fret <= maxFret) {
      positions.push({ string: s, fret });
    }
  }
  return positions;
}

/**
 * Fold an out-of-range MIDI note by octaves so it becomes playable on the current guitar tuning/capo
 */
export function fitMidiToGuitarRange(midi, openMidis, maxFret = 22) {
  const minPlayable = Math.min(...openMidis);
  const maxPlayable = Math.max(...openMidis) + maxFret;
  let m = Math.round(midi);
  while (m < minPlayable) m += 12;
  while (m > maxPlayable) m -= 12;
  return m;
}

export function midiToNoteName(midi) {
  const m = Math.round(midi);
  const name = NOTE_NAMES[((m % 12) + 12) % 12];
  const octave = Math.floor(m / 12) - 1;
  return `${name}${octave}`;
}
