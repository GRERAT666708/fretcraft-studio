/**
 * Interactive High-DPI Waveform Canvas with Playhead & Drag A-B Loop Selection
 */

export class WaveformView {
  constructor(canvas, { onSeek, onLoopChange } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onSeek = onSeek || (() => {});
    this.onLoopChange = onLoopChange || (() => {});

    this.peaks = null;
    this.duration = 0;
    this.currentTime = 0;
    this.loopStart = null;
    this.loopEnd = null;

    this._isDragging = false;
    this._dragStartTime = 0;
    this._dragMoved = false;

    this._bindEvents();
    this._resizeObserver = new ResizeObserver(() => {
      requestAnimationFrame(() => this.render());
    });
    this._resizeObserver.observe(canvas);
  }

  _bindEvents() {
    const getTimeAtEvent = (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
      return (x / Math.max(1, rect.width)) * this.duration;
    };

    this.canvas.addEventListener('pointerdown', (e) => {
      if (!this.duration) return;
      this.canvas.setPointerCapture(e.pointerId);
      this._isDragging = true;
      this._dragMoved = false;
      this._dragStartTime = getTimeAtEvent(e);
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (!this._isDragging || !this.duration) return;
      const t = getTimeAtEvent(e);
      if (Math.abs(t - this._dragStartTime) > this.duration * 0.015) {
        this._dragMoved = true;
        this.loopStart = Math.min(this._dragStartTime, t);
        this.loopEnd = Math.max(this._dragStartTime, t);
        this.render();
      }
    });

    this.canvas.addEventListener('pointerup', (e) => {
      if (!this._isDragging || !this.duration) return;
      this._isDragging = false;
      const t = getTimeAtEvent(e);
      if (this._dragMoved && this.loopEnd - this.loopStart > 0.3) {
        this.onLoopChange(this.loopStart, this.loopEnd);
      } else {
        this.currentTime = t;
        this.onSeek(t);
      }
      this.render();
    });

    // Double click clears A-B loop
    this.canvas.addEventListener('dblclick', () => {
      this.loopStart = null;
      this.loopEnd = null;
      this.onLoopChange(null, null);
      this.render();
    });
  }

  setData(peaks, duration) {
    this.peaks = peaks;
    this.duration = duration;
    this.currentTime = 0;
    this.loopStart = null;
    this.loopEnd = null;
    this.render();
  }

  setCurrentTime(t) {
    this.currentTime = t;
    this.render();
  }

  setLoop(start, end) {
    this.loopStart = start;
    this.loopEnd = end;
    this.render();
  }

  render() {
    const canvas = this.canvas;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(200, Math.floor(rect.width));
    const h = Math.max(64, Math.floor(rect.height));

    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }

    const ctx = this.ctx;
    ctx.save();
    ctx.scale(dpr, dpr);

    // Studio background
    ctx.fillStyle = '#0c0f16';
    ctx.fillRect(0, 0, w, h);

    // Subtle center baseline
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    // A-B Loop highlight
    if (this.loopStart != null && this.loopEnd != null && this.duration > 0) {
      const x1 = (this.loopStart / this.duration) * w;
      const x2 = (this.loopEnd / this.duration) * w;
      ctx.fillStyle = 'rgba(245, 158, 11, 0.18)';
      ctx.fillRect(x1, 0, x2 - x1, h);
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.85)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x1, 0);
      ctx.lineTo(x1, h);
      ctx.moveTo(x2, 0);
      ctx.lineTo(x2, h);
      ctx.stroke();
    }

    if (this.peaks && this.peaks.length) {
      const n = this.peaks.length;
      const barW = w / n;
      const playX = this.duration > 0 ? (this.currentTime / this.duration) * w : 0;

      for (let i = 0; i < n; i++) {
        const x = i * barW;
        const amp = Math.max(0.03, this.peaks[i]);
        const barH = amp * (h * 0.82);
        const y = (h - barH) / 2;
        ctx.fillStyle = x <= playX ? '#f59e0b' : '#3b4a66';
        ctx.fillRect(x, y, Math.max(1.2, barW - 0.6), barH);
      }
    } else {
      ctx.fillStyle = '#64748b';
      ctx.font = '12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('上传视频或点击上方演示曲目，自动提取并显示音频波形', w / 2, h / 2 + 4);
    }

    // Playhead cursor
    if (this.duration > 0) {
      const px = (this.currentTime / this.duration) * w;
      ctx.strokeStyle = '#fef3c7';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
      ctx.stroke();
    }

    ctx.restore();
  }
}
