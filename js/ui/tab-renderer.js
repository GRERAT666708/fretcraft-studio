/**
 * Interactive SVG 6-String Guitar Tablature Renderer
 * Features:
 * - Multi-system responsive SVG layout (4 measures per row on desktop, 2 on narrow screens)
 * - Chord symbols, measure numbers, per-measure difficulty heat badges + hover diagnostic tags
 * - Fret numbers with crisp pill backing, technique markers (h/p/s/b), rhythmic stems
 * - Real-time synchronized playhead cursor, active note glow, click-to-seek & click-to-audition
 */

import { getTuning } from '../guitar/tunings.js';
import { transposeChordSymbol } from '../transcription/chord-detector.js';

export class TabRenderer {
  constructor(container, { onSeekMeasure, onNoteClick } = {}) {
    this.container = container;
    this.onSeekMeasure = onSeekMeasure || (() => {});
    this.onNoteClick = onNoteClick || (() => {});
    this.arrangement = null;
    this.systemLayouts = [];
    this.noteElements = [];
  }

  render(arrangement) {
    this.arrangement = arrangement;
    this.systemLayouts = [];
    this.noteElements = [];

    if (!arrangement || !arrangement.measures || !arrangement.measures.length) {
      this.container.innerHTML = `<div class="tab-empty-state">暂无乐谱数据，请上传视频/音频或点击上方示例体验。</div>`;
      return;
    }

    const tuning = getTuning(arrangement.tuningId);
    const capo = arrangement.capo || 0;
    const measures = arrangement.measures;
    const ratings = arrangement.difficulty?.measureRatings || [];

    const containerW = Math.max(360, this.container.clientWidth || 960);
    const measuresPerRow = containerW < 640 ? 2 : containerW < 920 ? 3 : 4;
    const svgWidth = Math.max(680, Math.min(1160, containerW - 8));

    const leftMargin = 46;
    const rightMargin = 16;
    const usableW = svgWidth - leftMargin - rightMargin;
    const stringGap = 17;
    const staffTop = 52;
    const staffHeight = stringGap * 5;
    const svgHeight = staffTop + staffHeight + 38;

    const fragment = document.createDocumentFragment();

    for (let rowStart = 0; rowStart < measures.length; rowStart += measuresPerRow) {
      const rowMeasures = measures.slice(rowStart, rowStart + measuresPerRow);
      const barW = usableW / measuresPerRow;

      const wrap = document.createElement('div');
      wrap.className = 'tab-system-wrap';

      const svgParts = [];

      // 6 Horizontal guitar strings
      for (let s = 0; s < 6; s++) {
        const y = staffTop + s * stringGap;
        svgParts.push(
          `<line x1="${leftMargin}" y1="${y}" x2="${leftMargin + rowMeasures.length * barW}" y2="${y}" class="tab-string-line" />`
        );
        // Tuning label at left
        svgParts.push(
          `<text x="${leftMargin - 12}" y="${y + 4}" text-anchor="end" class="tab-tuning-lbl">${tuning.stringLabels[s]}</text>`
        );
      }

      // Vertical T A B clef bar
      svgParts.push(
        `<line x1="${leftMargin}" y1="${staffTop}" x2="${leftMargin}" y2="${staffTop + staffHeight}" class="tab-barline-strong" />`
      );
      ['T', 'A', 'B'].forEach((ch, idx) => {
        svgParts.push(
          `<text x="14" y="${staffTop + 21 + idx * 24}" text-anchor="middle" class="tab-clef-char">${ch}</text>`
        );
      });

      const rowMeta = {
        startTime: rowMeasures[0].startTime,
        endTime: rowMeasures[rowMeasures.length - 1].endTime,
        measures: [],
        cursorEl: null,
        wrapEl: wrap,
      };

      rowMeasures.forEach((m, idx) => {
        const x0 = leftMargin + idx * barW;
        const x1 = x0 + barW;
        const rating = ratings[m.index];
        const tierId = rating ? rating.tier.id : 'beginner';
        const tagsStr = rating ? rating.tags.join(' · ') : '';

        rowMeta.measures.push({
          index: m.index,
          x0,
          x1,
          startTime: m.startTime,
          endTime: m.endTime,
        });

        // Subtle clickable measure hit area
        svgParts.push(
          `<rect x="${x0}" y="${staffTop - 16}" width="${barW}" height="${staffHeight + 46}" class="tab-measure-hit" data-measure="${m.index}" data-time="${m.startTime}"><title>第 ${m.index + 1} 小节 (${rating?.tier?.label || ''}: ${tagsStr}) — 点击从此处播放</title></rect>`
        );

        // End barline
        const isLast = m.index === measures.length - 1;
        svgParts.push(
          `<line x1="${x1}" y1="${staffTop}" x2="${x1}" y2="${staffTop + staffHeight}" class="${isLast ? 'tab-barline-strong' : 'tab-barline'}" />`
        );
        if (isLast) {
          svgParts.push(
            `<line x1="${x1 - 5}" y1="${staffTop}" x2="${x1 - 5}" y2="${staffTop + staffHeight}" class="tab-barline" />`
          );
        }

        // Measure number + Difficulty pill badge at top-right of measure
        svgParts.push(
          `<text x="${x0 + 5}" y="15" class="tab-measure-num">#${m.index + 1}</text>`
        );
        if (rating && (m.notes || []).length > 0) {
          const badgeW = 36;
          const bx = x1 - badgeW - 4;
          svgParts.push(
            `<g class="tab-diff-badge ${tierId}" data-measure="${m.index}">
              <rect x="${bx}" y="4" width="${badgeW}" height="15" rx="7.5" />
              <text x="${bx + badgeW / 2}" y="14.5" text-anchor="middle">${rating.tier.label.slice(0, 2)}</text>
              <title>第 ${m.index + 1} 小节难度 ${rating.score} 分：${tagsStr}</title>
            </g>`
          );
        }

        // Chord symbols above measure
        const steps = m.stepsPerMeasure || 16;
        const innerPad = 14;
        const stepW = (barW - innerPad * 2) / Math.max(1, steps);

        for (const ch of m.chords || []) {
          const display = capo > 0 ? transposeChordSymbol(ch.name, -capo) : ch.name;
          const cx = x0 + innerPad + (ch.step || 0) * stepW;
          svgParts.push(
            `<text x="${cx}" y="35" class="tab-chord-sym">${display}</text>`
          );
        }

        // Group notes in this measure by step for clean rhythmic stems
        const stepGroups = new Map();
        for (const n of m.notes || []) {
          const st = Math.max(0, Math.min(steps - 1, n.stepInMeasure || 0));
          if (!stepGroups.has(st)) stepGroups.set(st, []);
          stepGroups.get(st).push(n);
        }

        for (const [st, gNotes] of stepGroups.entries()) {
          const nx = x0 + innerPad + (st + 0.35) * stepW;

          // Rhythmic stem below staff
          const minDur = Math.min(...gNotes.map((x) => x.durationSteps || 2));
          const stemTop = staffTop + staffHeight + 6;
          const stemBottom = staffTop + staffHeight + 22;
          svgParts.push(
            `<line x1="${nx}" y1="${stemTop}" x2="${nx}" y2="${stemBottom}" class="tab-stem" />`
          );
          if (minDur <= 2) {
            // Eighth/16th flag tick
            svgParts.push(
              `<line x1="${nx}" y1="${stemBottom}" x2="${nx + 6}" y2="${stemBottom - 4}" class="tab-stem" />`
            );
            if (minDur <= 1) {
              svgParts.push(
                `<line x1="${nx}" y1="${stemBottom - 4}" x2="${nx + 6}" y2="${stemBottom - 8}" class="tab-stem" />`
              );
            }
          }

          // Render each note fret pill
          for (const n of gNotes) {
            const ny = staffTop + n.string * stringGap;
            const label = `${n.fret}`;
            const pillW = label.length >= 2 ? 19 : 14;
            const techBadge = n.technique
              ? `<text x="${nx + pillW / 2 + 3.5}" y="${ny - 3}" class="tab-tech-lbl">${n.technique}</text>`
              : '';
            const barreClass = n.isBarre ? ' is-barre' : '';

            svgParts.push(
              `<g class="tab-note${barreClass}" data-note-id="${n.id}" data-time="${n.startTime}" data-midi="${n.midi}" data-string="${n.string}" data-fret="${n.fret}">
                <rect x="${nx - pillW / 2}" y="${ny - 7.5}" width="${pillW}" height="15" rx="4" class="tab-note-bg" />
                <text x="${nx}" y="${ny + 4}" text-anchor="middle" class="tab-note-num">${label}</text>
                ${techBadge}
              </g>`
            );
          }
        }
      });

      // Playhead cursor line (hidden until playback starts)
      svgParts.push(
        `<line x1="${leftMargin}" y1="${staffTop - 10}" x2="${leftMargin}" y2="${staffTop + staffHeight + 24}" class="tab-playhead" style="opacity:0" />`
      );

      wrap.innerHTML = `<svg viewBox="0 0 ${svgWidth} ${svgHeight}" class="tab-svg">${svgParts.join('')}</svg>`;
      const svgEl = wrap.querySelector('svg');
      rowMeta.cursorEl = svgEl.querySelector('.tab-playhead');

      // Attach click handlers for measures & notes
      svgEl.querySelectorAll('.tab-measure-hit').forEach((el) => {
        el.addEventListener('click', () => {
          const t = parseFloat(el.dataset.time) || 0;
          this.onSeekMeasure(t, Number(el.dataset.measure));
        });
      });

      svgEl.querySelectorAll('.tab-note').forEach((el) => {
        const noteTime = parseFloat(el.dataset.time) || 0;
        const midi = Number(el.dataset.midi) || 60;
        const strIdx = Number(el.dataset.string);
        const fret = Number(el.dataset.fret);
        this.noteElements.push({ el, startTime: noteTime });
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          this.onNoteClick(midi, noteTime, strIdx, fret);
        });
      });

      this.systemLayouts.push(rowMeta);
      fragment.appendChild(wrap);
    }

    this.container.innerHTML = '';
    this.container.appendChild(fragment);
  }

  /**
   * Update live playhead position & highlight active notes during playback
   */
  updatePlayhead(currentTime, isPlaying = false) {
    let activeWrap = null;

    for (const sys of this.systemLayouts) {
      if (!sys.cursorEl) continue;
      if (currentTime >= sys.startTime - 0.02 && currentTime <= sys.endTime + 0.02) {
        const m = sys.measures.find(
          (bar) => currentTime >= bar.startTime - 0.02 && currentTime <= bar.endTime + 0.02
        );
        if (m) {
          const frac = Math.max(0, Math.min(1, (currentTime - m.startTime) / Math.max(0.01, m.endTime - m.startTime)));
          const x = m.x0 + 14 + frac * (m.x1 - m.x0 - 28);
          sys.cursorEl.setAttribute('x1', x.toFixed(1));
          sys.cursorEl.setAttribute('x2', x.toFixed(1));
          sys.cursorEl.style.opacity = '1';
          activeWrap = sys.wrapEl;
          continue;
        }
      }
      sys.cursorEl.style.opacity = '0';
    }

    for (const item of this.noteElements) {
      const active = Math.abs(currentTime - item.startTime) < 0.14;
      item.el.classList.toggle('is-active', active);
    }

    // Gentle auto-scroll into view when playhead moves to a new system
    if (isPlaying && activeWrap) {
      const rect = activeWrap.getBoundingClientRect();
      if (rect.top < 120 || rect.bottom > window.innerHeight - 60) {
        activeWrap.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  }

  scrollToMeasure(measureIndex) {
    const sys = this.systemLayouts.find((s) => s.measures.some((m) => m.index === measureIndex));
    if (sys && sys.wrapEl) {
      sys.wrapEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }
}
