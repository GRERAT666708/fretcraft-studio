/**
 * Crisp SVG Guitar Chord Diagram Renderer
 * Draws 6-string fretboard boxes with nut/fret indicator, muted (X) / open (O) markers,
 * finger dots, and barre arcs.
 */

import { getChordVoicing, transposeChordSymbol } from '../transcription/chord-detector.js';

export function renderChordDiagramSvg(chordName, { capo = 0, preferEasy = false } = {}) {
  const displayName = capo > 0 ? transposeChordSymbol(chordName, -capo) : chordName;
  const voicing = getChordVoicing(displayName, { preferEasy });
  if (!voicing) return '';

  const frets = voicing.frets; // [E6, A5, D4, G3, B2, E1]
  const activeFrets = frets.filter((f) => f > 0);
  const minFret = activeFrets.length ? Math.min(...activeFrets) : 1;
  const maxFret = activeFrets.length ? Math.max(...activeFrets) : 1;
  const baseFret = maxFret <= 4 ? 1 : minFret;

  const width = 94;
  const height = 108;
  const padL = 18;
  const padT = 26;
  const gridW = 60;
  const gridH = 60;
  const strGap = gridW / 5;
  const fretGap = gridH / 4;

  const lines = [];

  // Chord title
  lines.push(
    `<text x="${width / 2}" y="14" text-anchor="middle" class="chord-svg-title">${displayName}</text>`
  );

  // Nut or base fret indicator
  if (baseFret === 1) {
    lines.push(
      `<line x1="${padL}" y1="${padT}" x2="${padL + gridW}" y2="${padT}" class="chord-svg-nut" />`
    );
  } else {
    lines.push(
      `<text x="${padL - 5}" y="${padT + fretGap * 0.72}" text-anchor="end" class="chord-svg-fret-num">${baseFret}fr</text>`
    );
  }

  // Horizontal fret lines (5 lines = 4 frets)
  for (let f = 0; f <= 4; f++) {
    const y = padT + f * fretGap;
    lines.push(
      `<line x1="${padL}" y1="${y}" x2="${padL + gridW}" y2="${y}" class="chord-svg-grid" />`
    );
  }

  // Vertical string lines (6 strings)
  for (let s = 0; s < 6; s++) {
    const x = padL + s * strGap;
    lines.push(
      `<line x1="${x}" y1="${padT}" x2="${x}" y2="${padT + gridH}" class="chord-svg-grid" />`
    );
  }

  // Optional barre bar
  if (voicing.barre) {
    const relFret = voicing.barre.fret - baseFret + 1;
    if (relFret >= 1 && relFret <= 4) {
      const y = padT + (relFret - 0.5) * fretGap;
      const x1 = padL + voicing.barre.from * strGap;
      const x2 = padL + voicing.barre.to * strGap;
      lines.push(
        `<rect x="${x1 - 4}" y="${y - 4.5}" width="${x2 - x1 + 8}" height="9" rx="4.5" class="chord-svg-barre" />`
      );
    }
  }

  // Open / Muted markers & finger dots
  for (let s = 0; s < 6; s++) {
    const f = frets[s];
    const x = padL + s * strGap;
    if (f < 0) {
      lines.push(`<text x="${x}" y="${padT - 4}" text-anchor="middle" class="chord-svg-mute">×</text>`);
    } else if (f === 0) {
      lines.push(`<circle cx="${x}" cy="${padT - 7}" r="3" class="chord-svg-open" />`);
    } else {
      const rel = f - baseFret + 1;
      if (rel >= 1 && rel <= 4) {
        const y = padT + (rel - 0.5) * fretGap;
        lines.push(`<circle cx="${x}" cy="${y}" r="4.8" class="chord-svg-dot" />`);
      }
    }
  }

  return `<svg viewBox="0 0 ${width} ${height}" class="chord-svg" role="img" aria-label="${displayName} 和弦指法图">${lines.join('')}</svg>`;
}

/**
 * Render the chord strip gallery for an arrangement
 */
export function renderChordStrip(container, arrangement, { onChordClick } = {}) {
  const capo = arrangement.capo || 0;
  const preferEasy = arrangement.tierId === 'beginner';
  const seen = new Set();
  const uniqueChords = [];

  for (const m of arrangement.measures || []) {
    for (const ch of m.chords || []) {
      if (!ch.name || ch.name === 'N.C.') continue;
      if (!seen.has(ch.name)) {
        seen.add(ch.name);
        uniqueChords.push(ch.name);
      }
    }
  }

  if (!uniqueChords.length) {
    container.innerHTML = `<div class="chord-empty">当前片段以单音旋律为主，未检测到明显和弦进行</div>`;
    return;
  }

  container.innerHTML = uniqueChords
    .map((chName) => {
      const shapeName = capo > 0 ? transposeChordSymbol(chName, -capo) : chName;
      const v = getChordVoicing(shapeName, { preferEasy });
      const tag = v && !v.easy ? '<span class="chord-tag barre">横按</span>' : '<span class="chord-tag open">开放</span>';
      const origHint = capo > 0 && shapeName !== chName ? `<span class="chord-orig-hint">原调 ${chName}</span>` : '';
      return `
        <button class="chord-card" type="button" data-chord="${chName}" title="点击试听 ${shapeName} 和弦">
          ${renderChordDiagramSvg(chName, { capo, preferEasy })}
          <div class="chord-card-meta">${tag}${origHint}</div>
        </button>`;
    })
    .join('');

  if (onChordClick) {
    container.querySelectorAll('.chord-card').forEach((btn) => {
      btn.addEventListener('click', () => {
        const chName = btn.dataset.chord;
        const shapeName = capo > 0 ? transposeChordSymbol(chName, -capo) : chName;
        const v = getChordVoicing(shapeName, { preferEasy });
        if (!v) return;
        const midis = [];
        for (let i = 0; i < 6; i++) {
          if (v.frets[i] >= 0) {
            const strIdx = 5 - i;
            midis.push(arrangement.openMidis[strIdx] + v.frets[i]);
          }
        }
        onChordClick(midis, chName);
      });
    });
  }
}
