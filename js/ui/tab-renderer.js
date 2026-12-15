/**
 * Guitar Pro / Songsterr-Style Interactive SVG 6-String Tablature Renderer (v3)
 * Features:
 * - Default high-contrast Paper-White Sheet Music canvas (toggleable Light / Dark)
 * - Density-aware adaptive measure widths & guaranteed zero-overlap column spacing
 * - Standard per-beat rhythmic beaming (8th single beam & 16th double beam) + strum arrows (↓ / ↑)
 * - Clean background-knockout bold fret numerals (14px), subtle beat guidelines, technique badges
 * - Click-to-select notes for inline editing, playhead cursor & smooth auto-scroll
 */

import { getTuning } from '../guitar/tunings.js';
import { transposeChordSymbol } from '../transcription/chord-detector.js';

/**
 * Compute collision-free X positions for active rhythmic steps inside a measure.
 */
export function layoutMeasureStepXs(stepsPerMeasure, activeEntries, x0, innerW) {
  if (!activeEntries.length) return new Map();
  const minPadL = 16;
  const minPadR = 16;
  const spanW = Math.max(40, innerW - minPadL - minPadR);

  // Ideal proportional musical time positions
  const items = activeEntries.map(({ step, notes }) => {
    const hasTwoDigit = notes.some((n) => (n.fret ?? 0) >= 10 || n.technique);
    return {
      step,
      x: x0 + minPadL + (step / Math.max(1, stepsPerMeasure)) * spanW,
      minGap: hasTwoDigit ? 27 : 21,
    };
  });

  // Forward pass: guarantee strict minimum clearance between consecutive columns
  for (let i = 1; i < items.length; i++) {
    const need = Math.max(items[i - 1].minGap, items[i].minGap);
    if (items[i].x - items[i - 1].x < need) {
      items[i].x = items[i - 1].x + need;
    }
  }

  // If pushed past right edge, smoothly compress proportionally inside [x0+minPadL, x0+innerW-minPadR]
  const rightLimit = x0 + innerW - minPadR;
  const overflow = items[items.length - 1].x - rightLimit;
  if (overflow > 0) {
    const firstX = items[0].x;
    const totalUsed = Math.max(1, items[items.length - 1].x - firstX);
    const avail = Math.max(1, rightLimit - firstX);
    const scale = avail / totalUsed;
    for (let i = 0; i < items.length; i++) {
      items[i].x = firstX + (items[i].x - firstX) * scale;
    }
  }

  const map = new Map();
  for (const it of items) map.set(it.step, it.x);
  return map;
}

export class TabRenderer {
  constructor(container, { onSeekMeasure, onNoteClick } = {}) {
    this.container = container;
    this.onSeekMeasure = onSeekMeasure || (() => {});
    this.onNoteClick = onNoteClick || (() => {});
    this.arrangement = null;
    this.systemLayouts = [];
    this.noteElements = [];
    this.sheetTheme = 'light'; // 'light' (paper-white default) | 'dark'
    this.zoom = 1.0; // 0.85 | 1.0 | 1.2
    this.selectedNoteId = null;
    this._lastRenderedWidth = 0;

    if (typeof ResizeObserver !== 'undefined' && container) {
      this._resizeObs = new ResizeObserver(() => {
        if (!this.arrangement) return;
        const w = Math.floor(this.container.clientWidth || 0);
        if (w > 240 && Math.abs(w - this._lastRenderedWidth) > 48) {
          requestAnimationFrame(() => {
            if (this.arrangement) this.render(this.arrangement);
          });
        }
      });
      this._resizeObs.observe(container);
    }
  }

  setSheetTheme(theme) {
    this.sheetTheme = theme === 'dark' ? 'dark' : 'light';
    this.container.dataset.sheetTheme = this.sheetTheme;
  }

  setZoom(zoom) {
    this.zoom = Math.max(0.8, Math.min(1.3, Number(zoom) || 1.0));
    if (this.arrangement) this.render(this.arrangement);
  }

  setSelectedNoteId(noteId) {
    this.selectedNoteId = noteId;
    for (const item of this.noteElements) {
      item.el.classList.toggle('is-selected', item.noteId === noteId);
    }
  }

  /**
   * Estimate required pixel width for a measure based on its actual note density & 2-digit frets
   */
  _estimateMeasureWidth(measure) {
    const stepSet = new Map();
    for (const n of measure.notes || []) {
      const st = n.stepInMeasure || 0;
      if (!stepSet.has(st)) stepSet.set(st, []);
      stepSet.get(st).push(n);
    }
    const cols = stepSet.size;
    let twoDigitCols = 0;
    for (const arr of stepSet.values()) {
      if (arr.some((n) => (n.fret ?? 0) >= 10 || n.technique)) twoDigitCols++;
    }
    // Generous breathing room so 16th-note high-fret solo bars expand wide and never collide!
    const rawW = 74 + cols * 24 + twoDigitCols * 8;
    return Math.max(210, Math.min(540, Math.round(rawW * this.zoom)));
  }

  /**
   * Greedily pack measures into balanced rows so total width stays crisp & uncrowded
   */
  _packMeasuresIntoRows(measures, usableW) {
    const rows = [];
    let currentRow = [];
    let currentSum = 0;

    for (const m of measures) {
      const reqW = this._estimateMeasureWidth(m);
      if (currentRow.length > 0 && (currentSum + reqW > usableW || currentRow.length >= 4)) {
        rows.push(currentRow);
        currentRow = [];
        currentSum = 0;
      }
      currentRow.push({ measure: m, reqW });
      currentSum += reqW;
    }
    if (currentRow.length) rows.push(currentRow);
    return rows;
  }

  render(arrangement) {
    this.arrangement = arrangement;
    this.systemLayouts = [];
    this.noteElements = [];
    this.container.dataset.sheetTheme = this.sheetTheme;

    if (!arrangement || !arrangement.measures || !arrangement.measures.length) {
      this.container.innerHTML = `<div class="tab-empty-state">暂无乐谱数据，请上传视频/音频或点击上方示例体验。</div>`;
      return;
    }

    const tuning = getTuning(arrangement.tuningId);
    const capo = arrangement.capo || 0;
    const measures = arrangement.measures;
    const ratings = arrangement.difficulty?.measureRatings || [];

    const containerW = Math.max(310, this.container.clientWidth || 1040);
    this._lastRenderedWidth = Math.floor(containerW);
    // Responsive portrait width: on phones (<760px) adapt cleanly to screen width (1-2 crisp bars per row)
    const isNarrow = containerW < 680;
    const svgWidth = isNarrow
      ? Math.max(316, containerW - 8)
      : Math.max(680, Math.min(1180, containerW - 4));

    const leftMargin = isNarrow ? 44 : 54;
    const rightMargin = isNarrow ? 10 : 16;
    const usableW = Math.max(240, svgWidth - leftMargin - rightMargin);
    const stringGap = Math.round((isNarrow ? 22 : 21) * Math.min(1.15, this.zoom));
    const staffTop = 58;
    const staffHeight = stringGap * 5;
    const stemTop = staffTop + staffHeight + 8;
    const stemBottom = stemTop + 24;
    const svgHeight = stemBottom + 18;

    const packedRows = this._packMeasuresIntoRows(measures, usableW);
    const fragment = document.createDocumentFragment();

    for (let rIdx = 0; rIdx < packedRows.length; rIdx++) {
      const rowItems = packedRows[rIdx];
      const sumReq = rowItems.reduce((a, b) => a + b.reqW, 0);
      // Fill full row width cleanly; on narrow screens cap each measure inside usableW
      const fillRatio =
        isNarrow
          ? usableW / Math.max(1, sumReq)
          : rIdx === packedRows.length - 1 && sumReq < usableW * 0.55
            ? 1.15
            : usableW / sumReq;
      const barWidths = rowItems.map((it) => Math.min(usableW, Math.max(140, it.reqW * fillRatio)));
      const rowTotalW = barWidths.reduce((a, b) => a + b, 0);

      const wrap = document.createElement('div');
      wrap.className = 'tab-system-wrap';

      const svgParts = [];

      // 6 Horizontal guitar strings
      for (let s = 0; s < 6; s++) {
        const y = staffTop + s * stringGap;
        svgParts.push(
          `<line x1="${leftMargin}" y1="${y}" x2="${(leftMargin + rowTotalW).toFixed(1)}" y2="${y}" class="tab-string-line" />`
        );
        svgParts.push(
          `<text x="${leftMargin - 14}" y="${y + 4.5}" text-anchor="end" class="tab-tuning-lbl">${tuning.stringLabels[s]}</text>`
        );
      }

      // Vertical T A B clef bar
      svgParts.push(
        `<line x1="${leftMargin}" y1="${staffTop}" x2="${leftMargin}" y2="${staffTop + staffHeight}" class="tab-barline-strong" />`
      );
      ['T', 'A', 'B'].forEach((ch, idx) => {
        svgParts.push(
          `<text x="17" y="${staffTop + stringGap * (0.9 + idx * 1.65)}" text-anchor="middle" class="tab-clef-char">${ch}</text>`
        );
      });

      const rowMeta = {
        startTime: rowItems[0].measure.startTime,
        endTime: rowItems[rowItems.length - 1].measure.endTime,
        measures: [],
        cursorEl: null,
        wrapEl: wrap,
      };

      let cursorX = leftMargin;
      rowItems.forEach((item, idx) => {
        const m = item.measure;
        const barW = barWidths[idx];
        const x0 = cursorX;
        const x1 = x0 + barW;
        cursorX = x1;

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
          `<rect x="${x0.toFixed(1)}" y="${staffTop - 18}" width="${barW.toFixed(1)}" height="${staffHeight + 52}" class="tab-measure-hit" data-measure="${m.index}" data-time="${m.startTime}"><title>第 ${m.index + 1} 小节 (${rating?.tier?.label || ''}: ${tagsStr}) — 点击跳转播放</title></rect>`
        );

        // Subtle dotted beat guidelines (beats 2, 3, 4) for instant rhythmic reading
        const beats = m.beatsPerMeasure || 4;
        for (let b = 1; b < beats; b++) {
          const bx = x0 + 16 + (b / beats) * (barW - 32);
          svgParts.push(
            `<line x1="${bx.toFixed(1)}" y1="${staffTop}" x2="${bx.toFixed(1)}" y2="${staffTop + staffHeight}" class="tab-beat-guide" />`
          );
        }

        // End barline
        const isLast = m.index === measures.length - 1;
        svgParts.push(
          `<line x1="${x1.toFixed(1)}" y1="${staffTop}" x2="${x1.toFixed(1)}" y2="${staffTop + staffHeight}" class="${isLast ? 'tab-barline-strong' : 'tab-barline'}" />`
        );
        if (isLast) {
          svgParts.push(
            `<line x1="${(x1 - 5).toFixed(1)}" y1="${staffTop}" x2="${(x1 - 5).toFixed(1)}" y2="${staffTop + staffHeight}" class="tab-barline" />`
          );
        }

        // Measure number & difficulty badge
        svgParts.push(
          `<text x="${(x0 + 6).toFixed(1)}" y="17" class="tab-measure-num">${m.index + 1}</text>`
        );
        if (rating && (m.notes || []).length > 0) {
          const badgeW = 36;
          const bx = x1 - badgeW - 5;
          svgParts.push(
            `<g class="tab-diff-badge ${tierId}" data-measure="${m.index}">
              <rect x="${bx.toFixed(1)}" y="5" width="${badgeW}" height="16" rx="8" />
              <text x="${(bx + badgeW / 2).toFixed(1)}" y="16" text-anchor="middle">${rating.tier.label.slice(0, 2)}</text>
              <title>第 ${m.index + 1} 小节难度 ${rating.score} 分：${tagsStr}</title>
            </g>`
          );
        }

        const steps = m.stepsPerMeasure || 16;
        const stepsPerBeat = m.stepsPerBeat || 4;

        // Group notes by stepInMeasure
        const stepMap = new Map();
        for (const n of m.notes || []) {
          const st = Math.max(0, Math.min(steps - 1, n.stepInMeasure || 0));
          if (!stepMap.has(st)) stepMap.set(st, []);
          stepMap.get(st).push(n);
        }

        const activeEntries = Array.from(stepMap.entries())
          .sort((a, b) => a[0] - b[0])
          .map(([step, notes]) => ({ step, notes }));

        const stepXs = layoutMeasureStepXs(steps, activeEntries, x0, barW);

        // Chord symbols above measure
        for (const ch of m.chords || []) {
          const display = capo > 0 ? transposeChordSymbol(ch.name, -capo) : ch.name;
          const chStep = ch.step || 0;
          const cx = stepXs.has(chStep)
            ? stepXs.get(chStep) - 6
            : x0 + 16 + (chStep / Math.max(1, steps)) * (barW - 32);
          svgParts.push(
            `<text x="${cx.toFixed(1)}" y="39" class="tab-chord-sym">${display}</text>`
          );
        }

        // Compute effective rhythmic duration (distance to next onset in this measure)
        const colInfos = activeEntries.map((entry, eIdx) => {
          const nextStep = eIdx + 1 < activeEntries.length ? activeEntries[eIdx + 1].step : steps;
          const gapSteps = Math.max(1, nextStep - entry.step);
          const minNoteDur = Math.min(...entry.notes.map((n) => n.durationSteps || 2));
          const effDur = Math.min(gapSteps, Math.max(1, minNoteDur));
          return {
            step: entry.step,
            beatIdx: Math.floor(entry.step / stepsPerBeat),
            x: stepXs.get(entry.step),
            effDur,
            notes: entry.notes,
          };
        });

        // Draw standard per-beat rhythmic stems & horizontal beaming (8th & 16th beams!)
        const beatGroups = new Map();
        for (const col of colInfos) {
          if (!beatGroups.has(col.beatIdx)) beatGroups.set(col.beatIdx, []);
          beatGroups.get(col.beatIdx).push(col);
        }

        for (const cols of beatGroups.values()) {
          // Stems for every column in this beat
          for (const col of cols) {
            const isHalfOrWhole = col.effDur >= 8;
            const sTop = isHalfOrWhole ? stemTop + 7 : stemTop;
            svgParts.push(
              `<line x1="${col.x.toFixed(1)}" y1="${sTop}" x2="${col.x.toFixed(1)}" y2="${stemBottom}" class="tab-stem" />`
            );
          }

          // Connect beamable notes (effDur <= 2: eighth or sixteenth) within the same beat
          const beamable = cols.filter((c) => c.effDur <= 2);
          if (beamable.length >= 2) {
            const bx1 = beamable[0].x;
            const bx2 = beamable[beamable.length - 1].x;
            // Primary 8th-note horizontal beam
            svgParts.push(
              `<line x1="${bx1.toFixed(1)}" y1="${stemBottom}" x2="${bx2.toFixed(1)}" y2="${stemBottom}" class="tab-beam" />`
            );
            // Secondary 16th-note beam segments
            for (let k = 0; k < beamable.length; k++) {
              if (beamable[k].effDur <= 1) {
                const cur = beamable[k];
                const next = beamable[k + 1];
                const prev = beamable[k - 1];
                if (next && next.effDur <= 1) {
                  svgParts.push(
                    `<line x1="${cur.x.toFixed(1)}" y1="${stemBottom - 5}" x2="${next.x.toFixed(1)}" y2="${stemBottom - 5}" class="tab-beam" />`
                  );
                } else if (!prev || prev.effDur > 1) {
                  // Partial 16th hook toward interior of beat
                  const dir = next ? 1 : -1;
                  svgParts.push(
                    `<line x1="${cur.x.toFixed(1)}" y1="${stemBottom - 5}" x2="${(cur.x + dir * 9).toFixed(1)}" y2="${stemBottom - 5}" class="tab-beam" />`
                  );
                }
              }
            }
          } else if (beamable.length === 1) {
            // Single isolated eighth/16th flag
            const c = beamable[0];
            svgParts.push(
              `<path d="M ${c.x.toFixed(1)} ${stemBottom} Q ${(c.x + 6).toFixed(1)} ${stemBottom - 4} ${(c.x + 8).toFixed(1)} ${stemBottom - 10}" class="tab-flag" />`
            );
            if (c.effDur <= 1) {
              svgParts.push(
                `<path d="M ${c.x.toFixed(1)} ${stemBottom - 5} Q ${(c.x + 6).toFixed(1)} ${stemBottom - 9} ${(c.x + 8).toFixed(1)} ${stemBottom - 15}" class="tab-flag" />`
              );
            }
          }
        }

        // Draw fret numerals & strum arrows (↓ / ↑) for chords
        for (const col of colInfos) {
          const nx = col.x;

          // Strum arrow on 3+ string chord strikes
          if (col.notes.length >= 3) {
            const minS = Math.min(...col.notes.map((n) => n.string));
            const maxS = Math.max(...col.notes.map((n) => n.string));
            const yTop = staffTop + minS * stringGap - 4;
            const yBot = staffTop + maxS * stringGap + 4;
            const isUp = col.step % 4 === 2;
            const ax = nx - 13;
            svgParts.push(
              `<g class="tab-strum-arrow" aria-hidden="true">
                <line x1="${ax.toFixed(1)}" y1="${yTop}" x2="${ax.toFixed(1)}" y2="${yBot}" />
                ${
                  isUp
                    ? `<polyline points="${(ax - 3).toFixed(1)},${yTop + 4} ${ax.toFixed(1)},${yTop} ${(ax + 3).toFixed(1)},${yTop + 4}" />`
                    : `<polyline points="${(ax - 3).toFixed(1)},${yBot - 4} ${ax.toFixed(1)},${yBot} ${(ax + 3).toFixed(1)},${yBot - 4}" />`
                }
              </g>`
            );
          }

          for (const n of col.notes) {
            const ny = staffTop + n.string * stringGap;
            const label = `${n.fret}`;
            const pillW = label.length >= 2 ? 22 : 15;
            const techBadge = n.technique
              ? `<text x="${(nx + pillW / 2 + 2.5).toFixed(1)}" y="${(ny - 4).toFixed(1)}" class="tab-tech-lbl">${n.technique}</text>`
              : '';
            const barreClass = n.isBarre ? ' is-barre' : '';
            const selClass = n.id === this.selectedNoteId ? ' is-selected' : '';

            svgParts.push(
              `<g class="tab-note${barreClass}${selClass}" data-note-id="${n.id}" data-time="${n.startTime}" data-midi="${n.midi}" data-string="${n.string}" data-fret="${n.fret}">
                <rect x="${(nx - pillW / 2).toFixed(1)}" y="${(ny - 9).toFixed(1)}" width="${pillW}" height="18" rx="4" class="tab-note-bg" />
                <text x="${nx.toFixed(1)}" y="${(ny + 5).toFixed(1)}" text-anchor="middle" class="tab-note-num">${label}</text>
                ${techBadge}
              </g>`
            );
          }
        }
      });

      // Playhead cursor line
      svgParts.push(
        `<line x1="${leftMargin}" y1="${staffTop - 12}" x2="${leftMargin}" y2="${stemBottom + 4}" class="tab-playhead" style="opacity:0" />`
      );

      wrap.innerHTML = `<svg viewBox="0 0 ${svgWidth} ${svgHeight}" class="tab-svg">${svgParts.join('')}</svg>`;
      const svgEl = wrap.querySelector('svg');
      rowMeta.cursorEl = svgEl.querySelector('.tab-playhead');

      svgEl.querySelectorAll('.tab-measure-hit').forEach((el) => {
        el.addEventListener('click', () => {
          const t = parseFloat(el.dataset.time) || 0;
          this.onSeekMeasure(t, Number(el.dataset.measure));
        });
      });

      svgEl.querySelectorAll('.tab-note').forEach((el) => {
        const noteId = el.dataset.noteId;
        const noteTime = parseFloat(el.dataset.time) || 0;
        const midi = Number(el.dataset.midi) || 60;
        const strIdx = Number(el.dataset.string);
        const fret = Number(el.dataset.fret);
        this.noteElements.push({ el, noteId, startTime: noteTime });
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          this.setSelectedNoteId(noteId);
          this.onNoteClick(midi, noteTime, strIdx, fret, noteId);
        });
      });

      this.systemLayouts.push(rowMeta);
      fragment.appendChild(wrap);
    }

    this.container.innerHTML = '';
    this.container.appendChild(fragment);
  }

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
          const x = m.x0 + 16 + frac * (m.x1 - m.x0 - 32);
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

    if (isPlaying && activeWrap) {
      const rect = activeWrap.getBoundingClientRect();
      if (rect.top < 140 || rect.bottom > window.innerHeight - 90) {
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
