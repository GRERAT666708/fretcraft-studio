/**
 * FretCraft Studio — Interactive 4-Stem Separation & Mixer Console UI
 * Renders inside #mediaPanel below the waveform:
 * - Hybrid engine picker (Offline Spectral 4-Stem vs On-Demand ONNX AI + local .onnx import)
 * - Long-track (>90s) guardrail notice encouraging A-B slice or quick 45s clip
 * - Real-time synchronized 4-stem mixer (Guitar/Accompaniment, Vocals, Drums, Bass)
 *   with Solo (S), Mute (M), Volume slider, Individual WAV Export, and "Transcribe with Guitar Stem"
 */

import { encodeWavBlob, sliceAudioBuffer } from '../audio/video-audio-extractor.js';
import { separateStemsSpectral, mixStemsToAudioBuffer } from '../audio/stem-separator.js';
import {
  separateStemsOnnx,
  getOnnxModelCacheStatus,
  importLocalOnnxModelFile,
  clearOnnxModelCache,
} from '../audio/onnx-stem-engine.js';
import { formatBytes } from '../storage/project-store.js';

const STEM_META = [
  { id: 'guitar', label: '吉他 / 和声伴奏', badge: '主扒谱轨', color: '#c85a17' },
  { id: 'vocals', label: '人声主唱', badge: '已分离', color: '#0284c7' },
  { id: 'drums', label: '鼓组打击乐', badge: '已分离', color: '#be123c' },
  { id: 'bass', label: '贝斯低音', badge: '已分离', color: '#7c3aed' },
];

export class StemMixerConsole {
  constructor(rootEl, callbacks = {}) {
    this.root = rootEl;
    this.onTranscribeStem = callbacks.onTranscribeStem || (() => {});
    this.onDownloadBlob = callbacks.onDownloadBlob || (() => {});
    this.onStopMainPlayback = callbacks.onStopMainPlayback || (() => {});
    this.onRequestQuickSlice = callbacks.onRequestQuickSlice || (() => {});

    this.sourceBuffer = null;
    this.selectionRange = null; // { startSec, endSec } or null
    this.engine = 'spectral'; // 'spectral' | 'onnx'
    this.isExpanded = false;
    this.isRunning = false;
    this.result = null; // { engine, engineLabel, stems, fallbackReason, rangeUsed }
    this.cacheStatus = { cached: false, name: null, byteLength: 0 };

    // Mixer state
    this.gains = { guitar: 1, vocals: 0.25, drums: 0.2, bass: 0.3 };
    this.muted = { guitar: false, vocals: true, drums: true, bass: true };
    this.soloId = 'guitar';

    // Real-time multi-stem Web Audio playback
    this.audioCtx = null;
    this.activeSources = [];
    this.activeGainNodes = {};
    this.isAuditioning = false;
    this.auditionTimer = null;

    this._render();
    this._refreshCacheStatus();
  }

  setSource(audioBuffer, selectionRange = null, { clearResults = false } = {}) {
    this.sourceBuffer = audioBuffer;
    this.selectionRange = selectionRange;
    if (clearResults) {
      this.stopAudition();
      this.result = null;
    }
    this._render();
  }

  open() {
    this.isExpanded = true;
    this._render();
    this._refreshCacheStatus();
  }

  close() {
    this.stopAudition();
    this.isExpanded = false;
    this._render();
  }

  async _refreshCacheStatus() {
    this.cacheStatus = await getOnnxModelCacheStatus();
    this._updateCacheBadge();
  }

  _updateCacheBadge() {
    const el = this.root.querySelector('#stemCacheStatus');
    if (!el) return;
    if (this.cacheStatus.cached) {
      el.textContent = `已缓存模型：${this.cacheStatus.name} (${formatBytes(this.cacheStatus.byteLength)})`;
    } else {
      el.textContent = '首次使用 AI 深度分离将按需下载模型（约 90–170MB）并离线缓存，也可直接导入本地 .onnx';
    }
  }

  _getEffectiveGains() {
    const out = {};
    for (const s of STEM_META) {
      if (this.soloId) {
        out[s.id] = s.id === this.soloId ? this.gains[s.id] : 0;
      } else {
        out[s.id] = this.muted[s.id] ? 0 : this.gains[s.id];
      }
    }
    return out;
  }

  _applyLiveMixerGains() {
    const eff = this._getEffectiveGains();
    for (const [id, node] of Object.entries(this.activeGainNodes)) {
      if (node && this.audioCtx) {
        node.gain.setTargetAtTime(eff[id] ?? 0, this.audioCtx.currentTime, 0.02);
      }
    }
  }

  async startAudition() {
    if (!this.result?.stems) return;
    this.onStopMainPlayback();
    this.stopAudition();

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!this.audioCtx) this.audioCtx = new AudioCtx();
    if (this.audioCtx.state === 'suspended') {
      await this.audioCtx.resume();
    }

    const eff = this._getEffectiveGains();
    const startAt = this.audioCtx.currentTime + 0.04;
    let maxDur = 0;

    this.activeSources = [];
    this.activeGainNodes = {};

    for (const meta of STEM_META) {
      const buf = this.result.stems[meta.id];
      if (!buf) continue;
      maxDur = Math.max(maxDur, buf.duration);
      const src = this.audioCtx.createBufferSource();
      src.buffer = buf;
      const gNode = this.audioCtx.createGain();
      gNode.gain.setValueAtTime(eff[meta.id] ?? 0, startAt);
      src.connect(gNode);
      gNode.connect(this.audioCtx.destination);
      src.start(startAt);
      this.activeSources.push(src);
      this.activeGainNodes[meta.id] = gNode;
    }

    this.isAuditioning = true;
    this._syncAuditionBtn();

    clearTimeout(this.auditionTimer);
    this.auditionTimer = setTimeout(() => {
      this.stopAudition();
    }, Math.ceil((maxDur + 0.15) * 1000));
  }

  stopAudition() {
    clearTimeout(this.auditionTimer);
    for (const src of this.activeSources) {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // ignore
      }
    }
    this.activeSources = [];
    this.activeGainNodes = {};
    this.isAuditioning = false;
    this._syncAuditionBtn();
  }

  _syncAuditionBtn() {
    const btn = this.root.querySelector('#stemAuditionBtn');
    if (!btn) return;
    btn.textContent = this.isAuditioning ? '停止分轨试听' : '同步试听当前混音';
    btn.classList.toggle('is-active', this.isAuditioning);
  }

  async runSeparation({ overrideRange = undefined } = {}) {
    if (!this.sourceBuffer || this.isRunning) return;
    this.stopAudition();
    this.isRunning = true;
    this.isExpanded = true;
    this._render();

    const range = overrideRange !== undefined ? overrideRange : this.selectionRange;
    const workBuf =
      range && range.endSec - range.startSec > 0.5
        ? sliceAudioBuffer(this.sourceBuffer, range.startSec, range.endSec)
        : this.sourceBuffer;

    const progressEl = this.root.querySelector('#stemProgressBar');
    const progressTextEl = this.root.querySelector('#stemProgressText');
    const onProgress = (pct, msg) => {
      if (progressEl) progressEl.style.width = `${Math.max(0, Math.min(100, pct))}%`;
      if (progressTextEl) progressTextEl.textContent = `${Math.round(pct)}% · ${msg}`;
    };

    try {
      let res;
      if (this.engine === 'onnx') {
        res = await separateStemsOnnx(workBuf, { onProgress, allowFallback: true });
        await this._refreshCacheStatus();
      } else {
        res = await separateStemsSpectral(workBuf, { onProgress });
      }
      this.result = {
        ...res,
        rangeUsed: range ? { ...range } : null,
      };
      // Default focus: solo guitar stem so auditioning immediately highlights isolated guitar
      this.soloId = 'guitar';
      this.gains = { guitar: 1, vocals: 0.75, drums: 0.75, bass: 0.8 };
      this.muted = { guitar: false, vocals: false, drums: false, bass: false };
    } catch (err) {
      console.error(err);
      this.result = { error: err.message || '音轨分离失败' };
    } finally {
      this.isRunning = false;
      this._render();
    }
  }

  _render() {
    if (!this.root) return;
    if (!this.sourceBuffer) {
      this.root.innerHTML = '';
      this.root.classList.add('hidden');
      return;
    }
    this.root.classList.remove('hidden');

    const dur = this.sourceBuffer.duration || 0;
    const hasSel = Boolean(this.selectionRange && this.selectionRange.endSec - this.selectionRange.startSec > 0.5);
    const activeDur = hasSel ? this.selectionRange.endSec - this.selectionRange.startSec : dur;
    const isLongWarning = activeDur > 90;

    if (!this.isExpanded && !this.result) {
      this.root.innerHTML = `
        <div class="stem-collapsed-bar">
          <div class="stem-collapsed-left">
            <span class="stem-badge-pill">复杂乐队 MV 进阶</span>
            <span class="stem-collapsed-text">歌曲含强人声、鼓组或贝斯干扰？可展开 4 轨音轨分离控制台，单独提取吉他轨试听并扒谱。</span>
          </div>
          <button type="button" class="btn" id="stemExpandBtn">
            <svg class="ico ico-sm" viewBox="0 0 24 24"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/></svg>
            展开 4 轨音轨分离
          </button>
        </div>
      `;
      this.root.querySelector('#stemExpandBtn')?.addEventListener('click', () => this.open());
      return;
    }

    const eff = this._getEffectiveGains();

    this.root.innerHTML = `
      <div class="stem-console">
        <div class="stem-console-head">
          <div class="stem-title-wrap">
            <h3 class="stem-console-title">4 轨音轨分离与混音台</h3>
            <span class="stem-scope-pill">${
              hasSel
                ? `选区分离 (${this.selectionRange.startSec.toFixed(1)}s–${this.selectionRange.endSec.toFixed(1)}s)`
                : `全曲 (${Math.round(dur)}s)`
            }</span>
          </div>
          <button type="button" class="btn btn-ghost" id="stemCollapseBtn">收起分轨台</button>
        </div>

        <div class="stem-engine-row">
          <div class="stem-engine-pills" role="radiogroup" aria-label="选择音轨分离引擎">
            <button type="button" class="preset-btn ${this.engine === 'spectral' ? 'is-active' : ''}" data-stem-engine="spectral">
              内置离线 4 轨频谱分离（零下载 · 秒级）
            </button>
            <button type="button" class="preset-btn ${this.engine === 'onnx' ? 'is-active' : ''}" data-stem-engine="onnx">
              AI 深度分离（ONNX · 按需下载/本地导入）
            </button>
          </div>
          <div class="stem-engine-actions">
            ${
              this.engine === 'onnx'
                ? `
              <button type="button" class="fb-btn" id="stemImportOnnxBtn" title="直接加载本机下载好的 HTDemucs ONNX 模型文件">导入本地 .onnx</button>
              <input type="file" id="stemOnnxFileInput" class="hidden" accept=".onnx" />
              ${this.cacheStatus.cached ? `<button type="button" class="fb-btn danger" id="stemClearCacheBtn">清除缓存</button>` : ''}
            `
                : ''
            }
            <button type="button" class="btn btn-primary" id="stemRunBtn" ${this.isRunning ? 'disabled' : ''}>
              ${this.isRunning ? '正在分离音轨...' : this.result?.stems ? '重新分离 4 轨' : '开始分离 4 轨'}
            </button>
          </div>
        </div>

        ${
          this.engine === 'onnx'
            ? `<div class="stem-cache-note" id="stemCacheStatus"></div>`
            : `<div class="stem-cache-note">纯浏览器离线立体声 STFT + HPSS + 中置声道频谱分解，零外网依赖，适合快速剥离主唱、鼓点与低音贝斯。</div>`
        }

        ${
          isLongWarning && !this.isRunning
            ? `
          <div class="stem-guardrail">
            <span>当前音频较长（${Math.round(activeDur)} 秒）。建议先在上方波形框选 30–60 秒副歌或 Solo 片段再分离，速度更快且防止移动设备内存不足。</span>
            <button type="button" class="fb-btn" id="stemQuick45Btn">仅分离前 45 秒</button>
          </div>
        `
            : ''
        }

        ${
          this.isRunning
            ? `
          <div class="stem-progress-box">
            <div class="stem-progress-text" id="stemProgressText">正在初始化...</div>
            <div class="progress-track"><div class="progress-fill" id="stemProgressBar" style="width: 6%"></div></div>
          </div>
        `
            : ''
        }

        ${
          this.result?.error
            ? `<div class="error-banner" style="margin-top:10px">${this.result.error}</div>`
            : ''
        }

        ${
          this.result?.fallbackReason
            ? `<div class="stem-fallback-note">提示：ONNX 深度模型未就绪（${this.result.fallbackReason}），已自动回退为内置离线 4 轨频谱分离。你也可点击「导入本地 .onnx」离线加载模型。</div>`
            : ''
        }

        ${
          this.result?.stems
            ? `
          <div class="stem-results-wrap">
            <div class="stem-results-bar">
              <span class="stem-done-meta">已完成：<strong>${this.result.engineLabel}</strong></span>
              <div class="transport-group">
                <button type="button" class="btn" id="stemAuditionBtn">${this.isAuditioning ? '停止分轨试听' : '同步试听当前混音'}</button>
                <button type="button" class="btn btn-primary" id="stemTranscribeGuitarBtn">用纯净吉他轨扒谱</button>
                <button type="button" class="btn" id="stemTranscribeMixBtn" title="把当前未静音的分轨混音送入 Basic Pitch 扒谱">用当前自定义混音扒谱</button>
              </div>
            </div>

            <div class="stem-tracks-grid">
              ${STEM_META.map((m) => {
                const isSolo = this.soloId === m.id;
                const isMuted = this.soloId ? !isSolo : this.muted[m.id];
                const gainVal = Math.round((this.gains[m.id] ?? 1) * 100);
                return `
                <div class="stem-track-card ${isSolo ? 'is-solo' : ''} ${isMuted ? 'is-muted' : ''}" data-stem-id="${m.id}">
                  <div class="stem-track-top">
                    <div class="stem-track-name">
                      <span class="stem-color-dot" style="background:${m.color}"></span>
                      <strong>${m.label}</strong>
                    </div>
                    <span class="stem-track-eff">${Math.round((eff[m.id] ?? 0) * 100)}%</span>
                  </div>
                  <div class="stem-track-controls">
                    <button type="button" class="stem-sm-btn ${isSolo ? 'is-solo-on' : ''}" data-stem-act="solo" title="独奏此轨">S</button>
                    <button type="button" class="stem-sm-btn ${this.muted[m.id] ? 'is-mute-on' : ''}" data-stem-act="mute" title="静音此轨">M</button>
                    <input type="range" class="stem-vol-slider" data-stem-act="vol" min="0" max="150" value="${gainVal}" aria-label="${m.label}音量" />
                    <button type="button" class="fb-btn" data-stem-act="wav" title="导出该分轨 WAV">WAV</button>
                  </div>
                </div>`;
              }).join('')}
            </div>
          </div>
        `
            : ''
        }
      </div>
    `;

    this._updateCacheBadge();
    this._bindRenderedEvents();
  }

  _bindRenderedEvents() {
    this.root.querySelector('#stemCollapseBtn')?.addEventListener('click', () => this.close());

    this.root.querySelectorAll('[data-stem-engine]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.engine = btn.dataset.stemEngine;
        this._render();
        this._refreshCacheStatus();
      });
    });

    this.root.querySelector('#stemRunBtn')?.addEventListener('click', () => this.runSeparation());

    this.root.querySelector('#stemQuick45Btn')?.addEventListener('click', () => {
      const end = Math.min(45, this.sourceBuffer.duration);
      this.onRequestQuickSlice(0, end);
      this.runSeparation({ overrideRange: { startSec: 0, endSec: end } });
    });

    const onnxInput = this.root.querySelector('#stemOnnxFileInput');
    this.root.querySelector('#stemImportOnnxBtn')?.addEventListener('click', () => onnxInput?.click());
    onnxInput?.addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      try {
        await importLocalOnnxModelFile(f);
        await this._refreshCacheStatus();
        this._render();
      } catch (err) {
        window.alert(err.message);
      }
      onnxInput.value = '';
    });

    this.root.querySelector('#stemClearCacheBtn')?.addEventListener('click', async () => {
      await clearOnnxModelCache();
      await this._refreshCacheStatus();
      this._render();
    });

    this.root.querySelector('#stemAuditionBtn')?.addEventListener('click', () => {
      if (this.isAuditioning) this.stopAudition();
      else this.startAudition();
    });

    this.root.querySelector('#stemTranscribeGuitarBtn')?.addEventListener('click', () => {
      if (!this.result?.stems?.guitar) return;
      this.stopAudition();
      this.onTranscribeStem(this.result.stems.guitar, {
        label: '纯净吉他分轨',
        rangeUsed: this.result.rangeUsed,
      });
    });

    this.root.querySelector('#stemTranscribeMixBtn')?.addEventListener('click', () => {
      if (!this.result?.stems) return;
      this.stopAudition();
      const mixed = mixStemsToAudioBuffer(this.result.stems, this._getEffectiveGains());
      if (mixed) {
        this.onTranscribeStem(mixed, {
          label: '自定义分轨混音',
          rangeUsed: this.result.rangeUsed,
        });
      }
    });

    this.root.querySelectorAll('.stem-track-card').forEach((card) => {
      const id = card.dataset.stemId;
      card.querySelector('[data-stem-act="solo"]')?.addEventListener('click', () => {
        this.soloId = this.soloId === id ? null : id;
        this._applyLiveMixerGains();
        this._render();
      });
      card.querySelector('[data-stem-act="mute"]')?.addEventListener('click', () => {
        if (this.soloId) this.soloId = null;
        this.muted[id] = !this.muted[id];
        this._applyLiveMixerGains();
        this._render();
      });
      card.querySelector('[data-stem-act="vol"]')?.addEventListener('input', (e) => {
        this.gains[id] = Number(e.target.value) / 100;
        this._applyLiveMixerGains();
        const lbl = card.querySelector('.stem-track-eff');
        const eff = this._getEffectiveGains();
        if (lbl) lbl.textContent = `${Math.round((eff[id] ?? 0) * 100)}%`;
      });
      card.querySelector('[data-stem-act="wav"]')?.addEventListener('click', () => {
        const buf = this.result?.stems?.[id];
        if (!buf) return;
        const blob = encodeWavBlob(buf);
        this.onDownloadBlob(blob, `stem_${id}.wav`);
      });
    });
  }
}
