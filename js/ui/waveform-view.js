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
    this._dragMode = 'new'; // 'new' | 'handleA' | 'handleB'
    this._dragStartTime = 0;
    this._dragMoved = false;

    this._bindEvents();
    this._resizeObserver = new ResizeObserver(() => {
      requestAnimationFrame(() => this.render());
    });
    this._resizeObserver.observe(canvas);
  }

  _hitTestHandle(clientX) {
    if (this.loopStart == null || this.loopEnd == null || !this.duration) return null;
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const x1 = (this.loopStart / this.duration) * rect.width;
    const x2 = (this.loopEnd / this.duration) * rect.width;
    const hitRadius = 22;
    const d1 = Math.abs(x - x1);
    const d2 = Math.abs(x - x2);
    if (d1 <= hitRadius && d1 <= d2) return 'handleA';
    if (d2 <= hitRadius) return 'handleB';
    return null;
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
      const hit = this._hitTestHandle(e.clientX);
      this._isDragging = true;
      this._dragMode = hit || 'new';
      this._dragMoved = Boolean(hit);
      this._dragStartTime = getTimeAtEvent(e);
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.duration) return;
      if (!this._isDragging) {
        const hit = this._hitTestHandle(e.clientX);
        this.canvas.style.cursor = hit ? 'ew-resize' : 'crosshair';
        return;
      }
      const t = getTimeAtEvent(e);
      if (this._dragMode === 'handleA') {
        const other = this.loopEnd ?? this.duration;
        this.loopStart = Math.min(t, other - 0.3);
        if (t > other - 0.3) {
          this.loopStart = other - 0.3;
        }
        this.loopStart = Math.max(0, this.loopStart);
        this._dragMoved = true;
        this.render();
      } else if (this._dragMode === 'handleB') {
        const other = this.loopStart ?? 0;
        this.loopEnd = Math.max(t, other + 0.3);
        this.loopEnd = Math.min(this.duration, this.loopEnd);
        this._dragMoved = true;
        this.render();
      } else if (Math.abs(t - this._dragStartTime) > this.duration * 0.015) {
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
      if (this._dragMoved && this.loopStart != null && this.loopEnd != null && this.loopEnd - this.loopStart > 0.3) {
        this.onLoopChange(this.loopStart, this.loopEnd);
      } else if (this._dragMode === 'new') {
        this.currentTime = t;
        this.onSeek(t);
      }
      this._dragMode = 'new';
      this.render();
    });

    this.canvas.addEventListener('pointercancel', () => {
      this._isDragging = false;
      this._dragMode = 'new';
    });

    // Double click clears A-B loop
    this.canvas.addEventListener('dblclick', () => {
      this.loopStart = null;
      this.loopEnd = null;
      this.onLoopChange(null, null);
      this.render();
    });
  }

  /**
   * Touch-friendly helper to pin point A or B directly at the current playhead time
   */
  setLoopEndpoint(which, timeSec = this.currentTime) {
    if (!this.duration) return;
    const t = Math.max(0, Math.min(this.duration, timeSec));
    if (which === 'a') {
      const end = this.loopEnd != null && this.loopEnd > t + 0.4 ? this.loopEnd : Math.min(this.duration, t + Math.min(12, this.duration * 0.35));
      this.loopStart = Math.min(t, Math.max(0, end - 0.4));
      this.loopEnd = Math.max(this.loopStart + 0.4, end);
    } else {
      const start = this.loopStart != null && this.loopStart < t - 0.4 ? this.loopStart : Math.max(0, t - Math.min(12, this.duration * 0.35));
      this.loopStart = Math.max(0, start);
      this.loopEnd = Math.max(this.loopStart + 0.4, t);
    }
    this.onLoopChange(this.loopStart, this.loopEnd);
    this.render();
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

    // Editorial light gallery canvas background
    ctx.fillStyle = '#faf9f5';
    ctx.fillRect(0, 0, w, h);

    // Subtle hairline center baseline
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    // A-B Loop highlight + Tactile Touch Handles
    if (this.loopStart != null && this.loopEnd != null && this.duration > 0) {
      const x1 = (this.loopStart / this.duration) * w;
      const x2 = (this.loopEnd / this.duration) * w;
      ctx.fillStyle = 'rgba(200, 90, 23, 0.13)';
      ctx.fillRect(x1, 0, x2 - x1, h);
      ctx.strokeStyle = 'rgba(200, 90, 23, 0.88)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x1, 0);
      ctx.lineTo(x1, h);
      ctx.moveTo(x2, 0);
      ctx.lineTo(x2, h);
      ctx.stroke();

      // Tactile draggable pill badges for A & B handles
      const drawHandle = (hx, label) => {
        const clampedX = Math.max(10, Math.min(w - 10, hx));
        ctx.fillStyle = '#c85a17';
        ctx.beginPath();
        ctx.roundRect(clampedX - 9, 2, 18, 17, 5);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 10px ui-monospace, SFMono-Regular, monospace';
        ctx.textAlign = 'center';
        ctx.fillText(label, clampedX, 14);
      };
      drawHandle(x1, 'A');
      drawHandle(x2, 'B');
    }

    if (this.peaks && this.peaks.length) {
      const n = this.peaks.length;
      const barW = w / n;
      const playX = this.duration > 0 ? (this.currentTime / this.duration) * w : 0;

      for (let i = 0; i < n; i++) {
        const x = i * barW;
        const amp = Math.max(0.035, this.peaks[i]);
        const barH = amp * (h * 0.8);
        const y = (h - barH) / 2;
        ctx.fillStyle = x <= playX ? '#c85a17' : '#cbd5e1';
        ctx.fillRect(x, y, Math.max(1.3, barW - 0.7), barH);
      }
    } else {
      ctx.fillStyle = '#848d9c';
      ctx.font = '12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('上传视频或点击上方演示曲目，自动提取并显示音频波形', w / 2, h / 2 + 4);
    }

    // Crisp editorial playhead cursor
    if (this.duration > 0) {
      const px = (this.currentTime / this.duration) * w;
      ctx.strokeStyle = '#14171f';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
      ctx.stroke();
    }

    ctx.restore();
  }
}
