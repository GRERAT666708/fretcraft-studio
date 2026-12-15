/**
 * Standard 6-String ASCII Guitar Tablature Exporter (.txt)
 */

import { getTuning } from '../guitar/tunings.js';
import { transposeChordSymbol } from '../transcription/chord-detector.js';

export function exportAsciiTab(arrangement, meta = {}) {
  const {
    title = 'Untitled Guitar Tab',
    tierLabel = arrangement.meta?.label || arrangement.tierId,
  } = meta;
  const tuning = getTuning(arrangement.tuningId);
  const capo = arrangement.capo || 0;
  const measures = arrangement.measures || [];

  const header = [
    `====================================================================`,
    `  ${title}  [${tierLabel}]`,
    `  BPM: ${arrangement.bpm} | 拍号: ${arrangement.timeSignature} | 调弦: ${tuning.label} | 变调夹: ${capo ? `Capo ${capo}` : '无'}`,
    `  原曲综合难度: ${arrangement.difficulty?.overallScore ?? '-'} 分 (${arrangement.difficulty?.tier?.label ?? '-'})`,
    `  图例: h=击弦  p=勾弦  s=滑音  b=推弦`,
    `====================================================================`,
    ``,
  ];

  const measuresPerLine = 4;
  const lines = [...header];

  for (let start = 0; start < measures.length; start += measuresPerLine) {
    const chunk = measures.slice(start, start + measuresPerLine);
    let chordRow = '    ';
    const strRows = tuning.stringLabels.map((lbl) => `${lbl.padEnd(2, ' ')}|`);

    for (const m of chunk) {
      const steps = m.stepsPerMeasure || 16;
      const cellWidth = 3; // e.g. "12-" or "5h-"
      const barCharLen = steps * cellWidth;

      // Chord label line above this bar
      let barChords = new Array(barCharLen).fill(' ');
      for (const ch of m.chords || []) {
        const displayChord = capo > 0 ? transposeChordSymbol(ch.name, -capo) : ch.name;
        const pos = Math.min(barCharLen - displayChord.length, (ch.step || 0) * cellWidth);
        for (let k = 0; k < displayChord.length && pos + k < barCharLen; k++) {
          barChords[Math.max(0, pos + k)] = displayChord[k];
        }
      }
      chordRow += barChords.join('') + ' ';

      // Build 6 string grids for this measure
      const grids = Array.from({ length: 6 }, () => new Array(steps).fill('---'));
      for (const n of m.notes || []) {
        const s = n.string;
        const st = Math.max(0, Math.min(steps - 1, n.stepInMeasure || 0));
        if (s >= 0 && s < 6) {
          const token = `${n.fret}${n.technique || ''}`;
          grids[s][st] = token.padEnd(cellWidth, '-').slice(0, cellWidth);
        }
      }

      for (let s = 0; s < 6; s++) {
        strRows[s] += grids[s].join('') + '|';
      }
    }

    lines.push(chordRow.trimEnd());
    for (let s = 0; s < 6; s++) lines.push(strRows[s]);
    lines.push('');
  }

  return lines.join('\n');
}
