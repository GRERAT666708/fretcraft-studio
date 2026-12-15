/**
 * Difficulty Diagnostic Dashboard Renderer
 * Renders overall rating badge, 5-axis skill breakdown bars, hotspot measure jump chips,
 * smart Capo advice, and active arrangement comparison metrics.
 */

const AXIS_LABELS = [
  { key: 'stretchAndBarre', label: '左手跨度与横按' },
  { key: 'positionShift', label: '高把位与换把速度' },
  { key: 'polyphony', label: '复音与指弹声部' },
  { key: 'rhythmTempo', label: '速度与节奏密度' },
  { key: 'techniques', label: '推弦/滑音/连奏技巧' },
];

export function renderDifficultyDashboard(container, { originalDifficulty, activeArrangement, onJumpMeasure, onApplyCapo }) {
  if (!originalDifficulty || !activeArrangement) {
    container.innerHTML = '';
    return;
  }

  const orig = originalDifficulty;
  const cur = activeArrangement.difficulty;
  const isSimplified = activeArrangement.tierId !== 'master';

  const axesHtml = AXIS_LABELS.map(({ key, label }) => {
    const origVal = orig.axes[key] ?? 0;
    const curVal = cur.axes[key] ?? 0;
    const barColor = curVal >= 67 ? 'var(--tier-master)' : curVal >= 36 ? 'var(--tier-intermediate)' : 'var(--tier-beginner)';
    return `
      <div class="axis-row">
        <div class="axis-head">
          <span>${label}</span>
          <span class="axis-score">
            ${isSimplified ? `<s class="axis-orig">${origVal}</s> → ` : ''}<strong>${curVal}</strong>/100
          </span>
        </div>
        <div class="axis-track">
          ${isSimplified ? `<div class="axis-ghost" style="width:${origVal}%"></div>` : ''}
          <div class="axis-fill" style="width:${curVal}%; background:${barColor}"></div>
        </div>
      </div>`;
  }).join('');

  const hotspotsHtml =
    cur.hotspots && cur.hotspots.length
      ? cur.hotspots
          .map(
            (h) => `
          <button type="button" class="hotspot-chip ${h.tier.id}" data-measure="${h.measureIndex}">
            <span>第 ${h.measureIndex + 1} 小节</span>
            <small>${h.tags.slice(0, 2).join(' · ')}</small>
          </button>`
          )
          .join('')
      : `<span class="hotspot-ok">当前版本全曲平顺，无高难度瓶颈小节</span>`;

  const capoHtml = orig.capoAdvice
    ? `<div class="capo-advice">
        <div class="capo-advice-text">
          <strong>智能变调夹建议：</strong>${orig.capoAdvice.message}
        </div>
        ${
          orig.capoAdvice.recommendedCapo > 0 && activeArrangement.capo !== orig.capoAdvice.recommendedCapo
            ? `<button type="button" class="btn-mini" id="applySmartCapoBtn" data-capo="${orig.capoAdvice.recommendedCapo}">一键应用 Capo ${orig.capoAdvice.recommendedCapo}</button>`
            : ''
        }
      </div>`
    : '';

  const scorePct = Math.max(0, Math.min(100, cur.overallScore || 0));
  const ringR = 36;
  const ringCirc = 2 * Math.PI * ringR;
  const ringOffset = ringCirc * (1 - scorePct / 100);
  const ringStroke =
    cur.tier.id === 'master'
      ? 'var(--tier-master)'
      : cur.tier.id === 'intermediate'
      ? 'var(--tier-intermediate)'
      : 'var(--tier-beginner)';

  container.innerHTML = `
    <div class="diff-grid">
      <div class="diff-summary-card">
        <div class="diff-badge-row">
          <span class="diff-label-kicker">原曲实测难度</span>
          <span class="tier-pill ${orig.tier.id}">${orig.tier.label} · ${orig.overallScore}分</span>
        </div>
        <div class="diff-active-score">
          <div class="score-ring-svg-wrap">
            <svg class="score-ring-svg" viewBox="0 0 86 86" aria-hidden="true">
              <circle class="score-ring-track" cx="43" cy="43" r="${ringR}" />
              <circle class="score-ring-arc" cx="43" cy="43" r="${ringR}" stroke="${ringStroke}" stroke-dasharray="${ringCirc.toFixed(1)}" stroke-dashoffset="${ringOffset.toFixed(1)}" />
            </svg>
            <div class="score-ring-center">
              <span class="score-num">${cur.overallScore}</span>
              <span class="score-sub">当前难度</span>
            </div>
          </div>
          <div class="score-meta">
            <div class="score-tier-title">
              当前查看：<strong>${activeArrangement.meta.label}</strong>
              <span class="tier-pill sm ${cur.tier.id}">${cur.tier.label}</span>
            </div>
            <p class="score-desc">${activeArrangement.meta.summary}</p>
            <div class="stat-chips">
              <span>音符 ${cur.stats.noteCount}</span>
              <span>最高 ${cur.stats.maxFret} 品</span>
              <span>最大跨度 ${cur.stats.maxSpan} 品</span>
              <span>横按 ${cur.stats.barreCount} 处</span>
              <span>最大同时 ${cur.stats.maxPolyphony} 音</span>
            </div>
          </div>
        </div>
        ${capoHtml}
      </div>

      <div class="diff-axes-card">
        <div class="diff-card-title">五维演奏难度剖析${isSimplified ? '（含原谱对比）' : ''}</div>
        <div class="axes-list">${axesHtml}</div>
        <div class="hotspots-block">
          <span class="hotspots-title">难点小节定位：</span>
          <div class="hotspots-list">${hotspotsHtml}</div>
        </div>
      </div>
    </div>
  `;

  if (onJumpMeasure) {
    container.querySelectorAll('.hotspot-chip').forEach((btn) => {
      btn.addEventListener('click', () => onJumpMeasure(Number(btn.dataset.measure)));
    });
  }
  const capoBtn = container.querySelector('#applySmartCapoBtn');
  if (capoBtn && onApplyCapo) {
    capoBtn.addEventListener('click', () => onApplyCapo(Number(capoBtn.dataset.capo)));
  }
}
