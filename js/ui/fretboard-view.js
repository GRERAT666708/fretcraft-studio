/**
 * Interactive Live Guitar Fretboard Visualizer
 * Renders a realistic dark-rosewood 6-string guitar neck (1st string top -> 6th string bottom)
 * with graduated fret spacing, pearloid inlay dots, Capo bar, real-time active hand-position box,
 * plucked string vibration animation, glowing active note pills (note name / fret / technique),
 * next-beat lookahead ghost indicators, and click-to-pluck interaction on any fret.
 */

import { getTuning, midiToNoteName } from '../guitar/tunings.js';
import { NOTE_NAMES, transposeChordSymbol } from '../transcription/chord-detector.js';

const INLAY_FRETS = new Set([3, 5, 7, 9, 15, 17, 19]);
const DOUBLE_INLAY_FRET = 12;

export class FretboardView {
  constructor(container, { onFretPluck } = {}) {
    this.container = container;
    this.onFretPluck = onFretPluck || (() => {});

    this.arrangement = null;
    this.numFrets = 17;
    this.labelMode = 'note'; // 'note' | 'fret'
    this.isPinned = false;
    this.isCollapsed = false;

    this._fretXs = [];
    this._stringYs = [];
    this._manualFlash = []; // { string, fret, midi, expiresAt }
    this._stringVibUntil = new Float64Array(6);
    this._lastActiveKey = '';
    this._svgRefs = {};

    this._renderShell();
  }

  _renderShell() {
    this.container.innerHTML = `
      <div class="fretboard-card" id="fretboardCard">
        <div class="fretboard-header">
          <div class="fretboard-title-group">
            <span class="fretboard-title">动态实时吉他指板</span>
            <span class="fb-hud-pill chord" id="fbCurrentChord">和弦：--</span>
            <span class="fb-hud-pill pos" id="fbCurrentPos">把位：开放把位</span>
            <span class="fb-legend-inline">
              <span class="fb-dot-sample active"></span>当前按弦
              <span class="fb-dot-sample next"></span>下一拍预告
            </span>
          </div>
          <div class="fretboard-actions">
            <button type="button" class="fb-btn" id="fbLabelToggleBtn" title="切换圆点显示音名或品位数字">显示：音名</button>
            <button type="button" class="fb-btn" id="fbPinBtn" title="滚动查看下方六线谱时将动态指板吸顶固定">
              <svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>
              <span>吸顶跟弹</span>
            </button>
            <button type="button" class="fb-btn" id="fbCollapseBtn">收起</button>
          </div>
        </div>
        <div class="fretboard-body" id="fretboardBody">
          <div class="fretboard-svg-wrap" id="fretboardSvgWrap"></div>
          <div class="fretboard-hint">点击指板任意品位可直接试音；播放时蓝色虚线圆环提前预告下一拍手指移动方向。</div>
        </div>
      </div>
    `;

    const card = this.container.querySelector('#fretboardCard');
    const body = this.container.querySelector('#fretboardBody');
    const pinBtn = this.container.querySelector('#fbPinBtn');
    const collapseBtn = this.container.querySelector('#fbCollapseBtn');
    const labelBtn = this.container.querySelector('#fbLabelToggleBtn');

    pinBtn.addEventListener('click', () => {
      this.isPinned = !this.isPinned;
      card.classList.toggle('is-pinned', this.isPinned);
      pinBtn.classList.toggle('is-active', this.isPinned);
      const span = pinBtn.querySelector('span');
      if (span) span.textContent = this.isPinned ? '已吸顶' : '吸顶跟弹';
    });

    collapseBtn.addEventListener('click', () => {
      this.setCollapsed(!this.isCollapsed);
    });

    labelBtn.addEventListener('click', () => {
      this.labelMode = this.labelMode === 'note' ? 'fret' : 'note';
      labelBtn.textContent = this.labelMode === 'note' ? '显示：音名' : '显示：品位';
      this._lastActiveKey = '';
      if (this.arrangement) this.updateAtTime(this._lastTime || 0, false);
    });
  }

  setCollapsed(collapsed) {
    this.isCollapsed = Boolean(collapsed);
    const body = this.container.querySelector('#fretboardBody');
    const collapseBtn = this.container.querySelector('#fbCollapseBtn');
    if (body) body.classList.toggle('hidden', this.isCollapsed);
    if (collapseBtn) collapseBtn.textContent = this.isCollapsed ? '展开指板' : '收起';
  }

  /**
   * Build graduated fret X-coordinates (natural acoustic look while keeping high frets roomy)
   */
  _computeFretGeometry(numFrets, nutX, neckWidth) {
    const weights = [];
    let sum = 0;
    for (let f = 1; f <= numFrets; f++) {
      // Softly graduated spacing (ratio ~0.955 per fret instead of steep 0.9438)
      const w = Math.pow(0.956, f - 1);
      weights.push(w);
      sum += w;
    }
    const xs = [nutX];
    let acc = nutX;
    for (let f = 1; f <= numFrets; f++) {
      acc += (weights[f - 1] / sum) * neckWidth;
      xs.push(acc);
    }
    return xs;
  }

  /**
   * Bind an arrangement (re-renders static wood neck, strings, tuning labels, Capo clamp)
   */
  setArrangement(arrangement) {
    this.arrangement = arrangement;
    this._lastActiveKey = '';
    this._lastTime = 0;
    this._stringVibUntil.fill(0);

    const maxUsedFret = arrangement?.difficulty?.stats?.maxFret || 0;
    this.numFrets = maxUsedFret > 17 ? Math.min(22, maxUsedFret + 1) : 17;

    this._buildNeckSvg();
    this.updateAtTime(0, false);
  }

  _buildNeckSvg() {
    const wrap = this.container.querySelector('#fretboardSvgWrap');
    if (!wrap) return;

    const arr = this.arrangement;
    const tuning = getTuning(arr?.tuningId || 'standard');
    const capo = arr?.capo || 0;
    const openMidis = arr?.openMidis || tuning.openMidis;

    const svgW = 1080;
    const svgH = 186;
    const nutX = 62;
    const rightPad = 18;
    const neckW = svgW - nutX - rightPad;
    const topY = 24;
    const bottomY = 152;
    const stringGap = (bottomY - topY) / 5;

    this._fretXs = this._computeFretGeometry(this.numFrets, nutX, neckW);
    this._stringYs = Array.from({ length: 6 }, (_, s) => topY + s * stringGap);

    const parts = [];

    // Defs: Rosewood gradient, metallic fret & amber glow
    parts.push(`
      <defs>
        <linearGradient id="fbWoodGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#2c1d18" />
          <stop offset="50%" stop-color="#221613" />
          <stop offset="100%" stop-color="#19100e" />
        </linearGradient>
        <linearGradient id="fbNutGrad" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stop-color="#e7dec8" />
          <stop offset="100%" stop-color="#bfb397" />
        </linearGradient>
        <linearGradient id="fbHandGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="rgba(245,158,11,0.22)" />
          <stop offset="100%" stop-color="rgba(245,158,11,0.06)" />
        </linearGradient>
      </defs>
    `);

    // Headstock shadow bar left of nut
    parts.push(
      `<rect x="10" y="${topY - 8}" width="${nutX - 10}" height="${bottomY - topY + 16}" rx="6" class="fb-headstock" />`
    );

    // Rosewood fingerboard body
    parts.push(
      `<rect x="${nutX}" y="${topY - 8}" width="${neckW}" height="${bottomY - topY + 16}" rx="4" fill="url(#fbWoodGrad)" class="fb-wood-border" />`
    );

    // Active left-hand 4-fret window highlight box (animated via JS)
    parts.push(
      `<rect id="fbHandBox" x="${nutX}" y="${topY - 8}" width="180" height="${bottomY - topY + 16}" rx="5" fill="url(#fbHandGrad)" class="fb-hand-box" style="opacity:0" />`
    );

    // Pearloid position inlay dots
    const midY = (topY + bottomY) / 2;
    for (let f = 1; f <= this.numFrets; f++) {
      const cx = (this._fretXs[f - 1] + this._fretXs[f]) / 2;
      if (INLAY_FRETS.has(f)) {
        parts.push(`<circle cx="${cx.toFixed(1)}" cy="${midY.toFixed(1)}" r="5" class="fb-inlay" />`);
      } else if (f === DOUBLE_INLAY_FRET) {
        parts.push(`<circle cx="${cx.toFixed(1)}" cy="${(topY + stringGap * 1.5).toFixed(1)}" r="5" class="fb-inlay" />`);
        parts.push(`<circle cx="${cx.toFixed(1)}" cy="${(topY + stringGap * 3.5).toFixed(1)}" r="5" class="fb-inlay" />`);
      }
    }

    // Metallic fret wires & fret numbers along bottom
    parts.push(
      `<rect x="${nutX - 5}" y="${topY - 8}" width="6" height="${bottomY - topY + 16}" rx="1.5" fill="url(#fbNutGrad)" />`
    );
    parts.push(`<text x="${nutX - 2}" y="${bottomY + 25}" text-anchor="middle" class="fb-fret-label">0</text>`);

    for (let f = 1; f <= this.numFrets; f++) {
      const x = this._fretXs[f];
      const cx = (this._fretXs[f - 1] + x) / 2;
      parts.push(
        `<line x1="${x.toFixed(1)}" y1="${topY - 7}" x2="${x.toFixed(1)}" y2="${bottomY + 7}" class="fb-fret-wire" />`
      );
      const isMarked = INLAY_FRETS.has(f) || f === DOUBLE_INLAY_FRET;
      parts.push(
        `<text x="${cx.toFixed(1)}" y="${bottomY + 25}" text-anchor="middle" class="fb-fret-label${isMarked ? ' is-marked' : ''}">${f}</text>`
      );
    }

    // Visual Capo clamp bar if capo > 0 (Note: TAB fret numbers are relative to capo, so we show a golden badge at nut!)
    if (capo > 0) {
      parts.push(`
        <g class="fb-capo-indicator">
          <rect x="${nutX - 8}" y="${topY - 14}" width="12" height="${bottomY - topY + 28}" rx="4" class="fb-capo-bar" />
          <text x="${nutX - 2}" y="${topY - 17}" text-anchor="middle" class="fb-capo-text">CAPO ${capo}</text>
        </g>
      `);
    }

    // 6 horizontal guitar strings (1st high-e at top -> 6th low-E at bottom)
    for (let s = 0; s < 6; s++) {
      const y = this._stringYs[s];
      const thickness = (1.15 + s * 0.48).toFixed(2);
      const woundClass = s >= 3 ? ' is-wound' : '';
      parts.push(
        `<text x="26" y="${(y + 4).toFixed(1)}" text-anchor="middle" class="fb-string-name">${tuning.stringLabels[s]}</text>`
      );
      parts.push(
        `<line x1="${nutX - 4}" y1="${y.toFixed(1)}" x2="${svgW - rightPad}" y2="${y.toFixed(1)}" stroke-width="${thickness}" class="fb-string${woundClass}" data-fb-string="${s}" />`
      );
    }

    // Interactive invisible hit cells for every (string, fret 0..numFrets) so users can click-to-pluck!
    const hitParts = [];
    for (let s = 0; s < 6; s++) {
      const y = this._stringYs[s] - stringGap / 2;
      // Open string hit zone (fret 0)
      hitParts.push(
        `<rect x="${nutX - 22}" y="${y.toFixed(1)}" width="22" height="${stringGap.toFixed(1)}" class="fb-hit" data-s="${s}" data-f="0"><title>${s + 1}弦 空弦 (${midiToNoteName(openMidis[s])}) — 点击弹响</title></rect>`
      );
      for (let f = 1; f <= this.numFrets; f++) {
        const x0 = this._fretXs[f - 1];
        const w = this._fretXs[f] - x0;
        hitParts.push(
          `<rect x="${x0.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${stringGap.toFixed(1)}" class="fb-hit" data-s="${s}" data-f="${f}"><title>${s + 1}弦 ${f}品 (${midiToNoteName(openMidis[s] + f)}) — 点击弹响</title></rect>`
        );
      }
    }
    parts.push(`<g class="fb-hit-layer">${hitParts.join('')}</g>`);

    // Dynamic overlay layers (lookahead ghosts + barre bar + active glowing notes)
    parts.push(`<g id="fbNextLayer"></g>`);
    parts.push(`<g id="fbActiveLayer"></g>`);

    wrap.innerHTML = `<svg viewBox="0 0 ${svgW} ${svgH}" class="fb-svg" role="img" aria-label="动态实时吉他指板">${parts.join('')}</svg>`;

    const svg = wrap.querySelector('svg');
    this._svgRefs = {
      svg,
      handBox: svg.querySelector('#fbHandBox'),
      nextLayer: svg.querySelector('#fbNextLayer'),
      activeLayer: svg.querySelector('#fbActiveLayer'),
      strings: Array.from(svg.querySelectorAll('[data-fb-string]')),
    };

    // Bind click-to-pluck directly on fretboard
    svg.querySelectorAll('.fb-hit').forEach((rect) => {
      rect.addEventListener('click', () => {
        const s = Number(rect.dataset.s);
        const f = Number(rect.dataset.f);
        const curOpen = this.arrangement?.openMidis || openMidis;
        const midi = curOpen[s] + f;
        this.onFretPluck(midi, s, f);
        this.flashManualNote(s, f, midi);
      });
    });
  }

  _getFretCenterX(fret) {
    if (fret <= 0) return this._fretXs[0] - 11;
    const clamped = Math.min(this.numFrets, fret);
    return (this._fretXs[clamped - 1] + this._fretXs[clamped]) / 2;
  }

  /**
   * Briefly illuminate a note dot & vibrate its string when user clicks directly on the fretboard or TAB
   */
  flashManualNote(stringIdx, fret, midi) {
    const now = performance.now();
    this._manualFlash = this._manualFlash.filter((x) => x.expiresAt > now);
    this._manualFlash.push({ string: stringIdx, fret, midi, expiresAt: now + 520 });
    this._stringVibUntil[stringIdx] = now + 380;
    this._lastActiveKey = '';
    this.updateAtTime(this._lastTime || 0, false);
    setTimeout(() => {
      this._lastActiveKey = '';
      this.updateAtTime(this._lastTime || 0, false);
    }, 540);
  }

  /**
   * Compute active & lookahead notes at a given playback timestamp (exported for unit tests too)
   */
  computeFrameState(currentTime) {
    const arr = this.arrangement;
    if (!arr || !arr.notes || !arr.notes.length) {
      return { activeNotes: [], nextNotes: [], chordName: '--', handMinFret: 1, handMaxFret: 4 };
    }

    const activeNotes = [];
    let nextTime = Infinity;

    for (let i = 0; i < arr.notes.length; i++) {
      const n = arr.notes[i];
      const visEnd = Math.max(n.startTime + 0.16, Math.min(n.endTime || n.startTime + 0.4, n.startTime + 1.1));
      if (currentTime >= n.startTime - 0.03 && currentTime <= visEnd) {
        activeNotes.push(n);
      } else if (n.startTime > currentTime + 0.03 && n.startTime < nextTime && n.startTime - currentTime <= 0.72) {
        nextTime = n.startTime;
      }
    }

    const nextNotes = [];
    if (nextTime < Infinity) {
      for (let i = 0; i < arr.notes.length; i++) {
        const n = arr.notes[i];
        if (Math.abs(n.startTime - nextTime) < 0.04) {
          nextNotes.push(n);
        }
      }
    }

    // Current chord lookup
    let chordName = '--';
    const capo = arr.capo || 0;
    const curMeasure = (arr.measures || []).find(
      (m) => currentTime >= m.startTime - 0.05 && currentTime <= m.endTime + 0.05
    );
    if (curMeasure && curMeasure.chords && curMeasure.chords.length) {
      const rel = (currentTime - curMeasure.startTime) / Math.max(0.01, curMeasure.endTime - curMeasure.startTime);
      const stepNow = rel * (curMeasure.stepsPerMeasure || 16);
      let picked = curMeasure.chords[0];
      for (const ch of curMeasure.chords) {
        if ((ch.step || 0) <= stepNow + 0.5) picked = ch;
      }
      chordName = capo > 0 ? transposeChordSymbol(picked.name, -capo) : picked.name;
    }

    // Compute 4-fret hand window around active (or upcoming) fretted notes
    const refNotes = activeNotes.length ? activeNotes : nextNotes;
    const fretted = refNotes.filter((n) => n.fret > 0).map((n) => n.fret);
    let handMinFret = 1;
    let handMaxFret = 4;
    if (fretted.length) {
      const minF = Math.min(...fretted);
      const maxF = Math.max(...fretted);
      handMinFret = Math.max(1, minF);
      handMaxFret = Math.min(this.numFrets, Math.max(handMinFret + 3, maxF));
    }

    return { activeNotes, nextNotes, chordName, handMinFret, handMaxFret };
  }

  /**
   * Real-time animation update called from PlaybackController rAF loop
   */
  updateAtTime(currentTime, isPlaying = false) {
    this._lastTime = currentTime;
    if (!this._svgRefs.activeLayer) return;

    const nowMs = performance.now();
    this._manualFlash = this._manualFlash.filter((x) => x.expiresAt > nowMs);

    const frame = this.computeFrameState(currentTime);
    const mergedActive = [...frame.activeNotes, ...this._manualFlash];

    // Trigger string vibration glow for freshly struck notes
    if (isPlaying) {
      for (const n of frame.activeNotes) {
        if (Math.abs(currentTime - n.startTime) < 0.09 && n.string >= 0 && n.string < 6) {
          this._stringVibUntil[n.string] = nowMs + 280;
        }
      }
    }

    // Update string vibration CSS classes every frame
    for (let s = 0; s < 6; s++) {
      const line = this._svgRefs.strings[s];
      if (!line) continue;
      line.classList.toggle('is-vibrating', this._stringVibUntil[s] > nowMs);
    }

    // Fast skip DOM rewrite if active + next note IDs haven't changed
    const key =
      frame.chordName +
      '|' +
      mergedActive.map((n) => `${n.string}:${n.fret}:${n.technique || ''}`).join(',') +
      '|' +
      frame.nextNotes.map((n) => `${n.string}:${n.fret}`).join(',');
    if (key === this._lastActiveKey) return;
    this._lastActiveKey = key;

    // Update HUD badges
    const chordEl = this.container.querySelector('#fbCurrentChord');
    const posEl = this.container.querySelector('#fbCurrentPos');
    if (chordEl) chordEl.textContent = `和弦：${frame.chordName}`;
    if (posEl) {
      const hasFretted = mergedActive.some((n) => n.fret > 0);
      posEl.textContent = hasFretted
        ? `把位：${frame.handMinFret}–${frame.handMaxFret} 品`
        : '把位：开放把位';
    }

    // Update active hand-position highlight box + smooth horizontal auto-scroll on mobile viewports
    const handBox = this._svgRefs.handBox;
    if (handBox) {
      if (mergedActive.length || frame.nextNotes.length) {
        const x1 = this._fretXs[Math.max(0, frame.handMinFret - 1)];
        const x2 = this._fretXs[Math.min(this.numFrets, frame.handMaxFret)];
        handBox.setAttribute('x', x1.toFixed(1));
        handBox.setAttribute('width', Math.max(24, x2 - x1).toFixed(1));
        handBox.style.opacity = '1';

        const wrap = this.container.querySelector('#fretboardSvgWrap');
        if (wrap && !this.isCollapsed && wrap.scrollWidth > wrap.clientWidth + 20) {
          const centerRatio = ((x1 + x2) * 0.5) / 1080;
          const targetLeft = Math.max(0, centerRatio * wrap.scrollWidth - wrap.clientWidth * 0.48);
          if (Math.abs(wrap.scrollLeft - targetLeft) > 36) {
            wrap.scrollTo({ left: targetLeft, behavior: isPlaying ? 'smooth' : 'auto' });
          }
        }
      } else {
        handBox.style.opacity = '0';
      }
    }

    // Render next-beat lookahead ghost indicators
    const nextSvg = frame.nextNotes
      .filter((n) => n.string >= 0 && n.string < 6 && n.fret >= 0)
      .map((n) => {
        const cx = this._getFretCenterX(n.fret);
        const cy = this._stringYs[n.string];
        return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="9.5" class="fb-next-ring" />`;
      })
      .join('');
    this._svgRefs.nextLayer.innerHTML = nextSvg;

    // Render active glowing notes (+ optional barre bar connecting simultaneous barre frets)
    const tierId = this.arrangement?.tierId || 'master';
    const activeSvgParts = [];

    const barreNotes = mergedActive.filter((n) => n.isBarre && n.fret > 0);
    if (barreNotes.length >= 2) {
      const bFret = barreNotes[0].fret;
      const cx = this._getFretCenterX(bFret);
      const minS = Math.min(...barreNotes.map((n) => n.string));
      const maxS = Math.max(...barreNotes.map((n) => n.string));
      const y1 = this._stringYs[minS];
      const y2 = this._stringYs[maxS];
      activeSvgParts.push(
        `<rect x="${(cx - 8).toFixed(1)}" y="${(y1 - 8).toFixed(1)}" width="16" height="${(y2 - y1 + 16).toFixed(1)}" rx="8" class="fb-barre-bar" />`
      );
    }

    for (const n of mergedActive) {
      if (n.string < 0 || n.string > 5 || n.fret < 0) continue;
      const cx = this._getFretCenterX(n.fret);
      const cy = this._stringYs[n.string];
      const isOpen = n.fret === 0;
      const pcName = NOTE_NAMES[((Math.round(n.midi) % 12) + 12) % 12];
      const label = this.labelMode === 'note' ? pcName : `${n.fret}`;
      const techSup = n.technique
        ? `<text x="${(cx + 12).toFixed(1)}" y="${(cy - 6).toFixed(1)}" class="fb-active-tech">${n.technique}</text>`
        : '';

      activeSvgParts.push(`
        <g class="fb-active-note ${tierId}${isOpen ? ' is-open' : ''}">
          <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="15" class="fb-note-halo" />
          <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="10.5" class="fb-note-core" />
          <text x="${cx.toFixed(1)}" y="${(cy + 3.8).toFixed(1)}" text-anchor="middle" class="fb-note-text">${label}</text>
          ${techSup}
        </g>
      `);
    }

    this._svgRefs.activeLayer.innerHTML = activeSvgParts.join('');
  }
}
