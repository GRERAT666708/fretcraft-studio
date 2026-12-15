/**
 * Karplus-Strong Plucked String Guitar Synthesizer & Synchronized Playback Engine
 * Supports Acoustic Steel, Classical Nylon, and Clean Electric tones,
 * synchronized original audio/video playback, metronome, speed control, and A-B looping.
 */

export const GUITAR_TONES = {
  acoustic: {
    id: 'acoustic',
    label: '原声木吉他',
    damping: 0.9945,
    brightness: 0.72,
    pluckPos: 0.24,
    bodyFreq: 195,
    bodyGain: 3.5,
    lpfFreq: 4200,
    sustainSec: 2.2,
  },
  nylon: {
    id: 'nylon',
    label: '古典尼龙弦',
    damping: 0.992,
    brightness: 0.42,
    pluckPos: 0.35,
    bodyFreq: 165,
    bodyGain: 4.5,
    lpfFreq: 2300,
    sustainSec: 2.0,
  },
  electric: {
    id: 'electric',
    label: '清音电吉他',
    damping: 0.9968,
    brightness: 0.82,
    pluckPos: 0.16,
    bodyFreq: 2400,
    bodyGain: 3.0,
    lpfFreq: 5200,
    sustainSec: 2.6,
  },
};

export function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * Generate a realistic plucked string PCM waveform via Karplus-Strong algorithm
 * with pick-position comb filtering and lowpass string damping.
 */
export function synthesizePluckedStringPCM(midi, sampleRate = 44100, toneId = 'acoustic', durationSec = null) {
  const tone = GUITAR_TONES[toneId] || GUITAR_TONES.acoustic;
  const freq = midiToFreq(midi);
  const dur = durationSec || tone.sustainSec;
  const totalSamples = Math.max(1024, Math.floor(sampleRate * dur));
  const out = new Float32Array(totalSamples);

  const periodFloat = sampleRate / freq;
  const N = Math.max(2, Math.round(periodFloat));
  const ring = new Float32Array(N);

  // Deterministic pseudo-random excitation so repeated renders sound cohesive
  let seed = (midi * 2654435761) >>> 0;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  // Initial pink-ish filtered noise burst shaped by pluck position comb
  const pickDelay = Math.max(1, Math.min(N - 1, Math.round(N * tone.pluckPos)));
  const rawNoise = new Float32Array(N);
  let lp = 0;
  const brightAlpha = 0.25 + 0.7 * tone.brightness;
  for (let i = 0; i < N; i++) {
    const white = rand();
    lp = lp + brightAlpha * (white - lp);
    rawNoise[i] = lp;
  }
  // Remove DC offset and apply pick-position comb
  let mean = 0;
  for (let i = 0; i < N; i++) {
    ring[i] = rawNoise[i] - 0.65 * rawNoise[(i + pickDelay) % N];
    mean += ring[i];
  }
  mean /= N;
  let maxV = 0.001;
  for (let i = 0; i < N; i++) {
    ring[i] -= mean;
    if (Math.abs(ring[i]) > maxV) maxV = Math.abs(ring[i]);
  }
  for (let i = 0; i < N; i++) {
    ring[i] /= maxV;
  }

  // Slight pitch-dependent damping (higher notes decay faster like real guitar strings)
  const pitchFactor = Math.max(0, (midi - 40) / 48);
  const damp = tone.damping - pitchFactor * 0.0042;
  const blend = 0.5 + (1 - tone.brightness) * 0.2;

  let idx = 0;
  let prev = ring[N - 1];
  for (let i = 0; i < totalSamples; i++) {
    const cur = ring[idx];
    out[i] = cur;
    const next = damp * (blend * cur + (1 - blend) * prev);
    prev = cur;
    ring[idx] = next;
    idx++;
    if (idx >= N) idx = 0;
  }

  // Soft 2ms attack ramp and 40ms tail fade
  const attackLen = Math.min(totalSamples, Math.floor(sampleRate * 0.002));
  for (let i = 0; i < attackLen; i++) {
    out[i] *= i / attackLen;
  }
  const fadeLen = Math.min(totalSamples, Math.floor(sampleRate * 0.04));
  for (let i = 0; i < fadeLen; i++) {
    out[totalSamples - 1 - i] *= i / fadeLen;
  }

  return out;
}

/**
 * Synchronized Audio/Video + Guitar Synth Playback Controller
 */
export class PlaybackController {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.synthBus = null;
    this.origBus = null;
    this.bodyFilter = null;
    this.lpfFilter = null;
    this.bufferCache = new Map();

    this.tone = 'acoustic';
    this.mode = 'synth'; // 'synth' | 'original' | 'mix'
    this.playbackRate = 1.0;
    this.metronome = false;
    this.volume = 0.9;

    this.originalBuffer = null;
    this.videoEl = null;
    this.notes = []; // Array of { startTime, duration, midi, velocity, technique, bendSemitones }
    this.bpm = 110;
    this.beatsPerMeasure = 4;
    this.duration = 0;

    this.loopStart = null;
    this.loopEnd = null;

    this.isPlaying = false;
    this.playStartCtxTime = 0;
    this.playStartOffset = 0;
    this.currentTime = 0;

    this._timerId = null;
    this._rafId = null;
    this._scheduledUntil = 0;
    this._lastBeatIdx = -1;
    this._origSource = null;
    this._previewSource = null;
    this._activeSources = new Set();

    this.onTick = null;
    this.onStateChange = null;
    this.onPreviewStateChange = null;
  }

  async _ensureContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.volume;
      this.masterGain.connect(this.ctx.destination);

      this.synthBus = this.ctx.createGain();
      this.bodyFilter = this.ctx.createBiquadFilter();
      this.bodyFilter.type = 'peaking';
      this.bodyFilter.Q.value = 1.6;

      this.lpfFilter = this.ctx.createBiquadFilter();
      this.lpfFilter.type = 'lowpass';

      this.synthBus.connect(this.bodyFilter);
      this.bodyFilter.connect(this.lpfFilter);
      this.lpfFilter.connect(this.masterGain);

      this.origBus = this.ctx.createGain();
      this.origBus.connect(this.masterGain);

      this._applyToneFilters();
      this._applyModeGains();
    }
    if (this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch {
        // Ignore autoplay rejection if triggered outside gesture
      }
    }
  }

  setVolume(vol) {
    this.volume = Math.max(0, Math.min(1, Number(vol)));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.015);
    }
  }

  _applyToneFilters() {
    if (!this.bodyFilter || !this.lpfFilter) return;
    const t = GUITAR_TONES[this.tone] || GUITAR_TONES.acoustic;
    this.bodyFilter.frequency.value = t.bodyFreq;
    this.bodyFilter.gain.value = t.bodyGain;
    this.lpfFilter.frequency.value = t.lpfFreq;
  }

  _applyModeGains() {
    if (!this.synthBus || !this.origBus) return;
    if (this.mode === 'synth') {
      this.synthBus.gain.value = 1.0;
      this.origBus.gain.value = 0.0;
    } else if (this.mode === 'original') {
      this.synthBus.gain.value = 0.0;
      this.origBus.gain.value = 1.0;
    } else {
      // mix
      this.synthBus.gain.value = 0.85;
      this.origBus.gain.value = 0.42;
    }
  }

  setTone(toneId) {
    this.tone = GUITAR_TONES[toneId] ? toneId : 'acoustic';
    this._applyToneFilters();
  }

  setMode(mode) {
    this.mode = mode;
    this._applyModeGains();
  }

  setMetronome(enabled) {
    this.metronome = Boolean(enabled);
  }

  setPlaybackRate(rate) {
    const wasPlaying = this.isPlaying;
    const pos = this.getCurrentTime();
    this.playbackRate = Math.max(0.5, Math.min(1.5, rate));
    if (wasPlaying) {
      this.pause();
      this.play(pos);
    }
  }

  setLoop(start, end) {
    if (start != null && end != null && end - start > 0.25) {
      this.loopStart = start;
      this.loopEnd = end;
    } else {
      this.loopStart = null;
      this.loopEnd = null;
    }
  }

  setSourceData({ originalBuffer, videoEl, notes, bpm, beatsPerMeasure, duration }) {
    if (originalBuffer !== undefined) this.originalBuffer = originalBuffer;
    if (videoEl !== undefined) this.videoEl = videoEl;
    if (notes !== undefined) this.notes = notes;
    if (bpm !== undefined) this.bpm = bpm;
    if (beatsPerMeasure !== undefined) this.beatsPerMeasure = beatsPerMeasure;
    if (duration !== undefined) this.duration = duration;
  }

  _getNoteBuffer(midi) {
    const key = `${this.tone}:${midi}`;
    let buf = this.bufferCache.get(key);
    if (!buf) {
      const pcm = synthesizePluckedStringPCM(midi, this.ctx.sampleRate, this.tone);
      buf = this.ctx.createBuffer(1, pcm.length, this.ctx.sampleRate);
      buf.copyToChannel(pcm, 0);
      this.bufferCache.set(key, buf);
    }
    return buf;
  }

  /**
   * Preview a single guitar note immediately (e.g., when clicking a note on the TAB or Fretboard)
   */
  async previewNote(midi, velocity = 0.85, duration = 1.0) {
    await this._ensureContext();
    this._triggerGuitarNote(midi, this.ctx.currentTime + 0.01, duration, velocity, {}, true);
  }

  /**
   * Preview a chord strum (array of midi pitches)
   */
  async previewChord(midis) {
    await this._ensureContext();
    const now = this.ctx.currentTime + 0.015;
    midis.forEach((m, idx) => {
      this._triggerGuitarNote(m, now + idx * 0.026, 1.45, 0.78, {}, true);
    });
  }

  /**
   * Play a standalone AudioBuffer preview (e.g., Demo card quick audition)
   */
  async previewAudioBuffer(audioBuffer, id = null) {
    this.stopPreview();
    this.pause();
    await this._ensureContext();
    const src = this.ctx.createBufferSource();
    src.buffer = audioBuffer;
    const gain = this.ctx.createGain();
    gain.gain.value = 0.95;
    src.connect(gain);
    gain.connect(this.masterGain);
    this._previewSource = { src, gain, id };
    src.onended = () => {
      if (this._previewSource && this._previewSource.src === src) {
        this._previewSource = null;
        if (this.onPreviewStateChange) this.onPreviewStateChange(null);
      }
      gain.disconnect();
    };
    src.start(this.ctx.currentTime + 0.02);
    if (this.onPreviewStateChange) this.onPreviewStateChange(id);
  }

  stopPreview() {
    if (this._previewSource) {
      const { src, gain } = this._previewSource;
      this._previewSource = null;
      try { src.stop(); } catch {}
      try { src.disconnect(); gain.disconnect(); } catch {}
      if (this.onPreviewStateChange) this.onPreviewStateChange(null);
    }
  }

  _triggerGuitarNote(midi, when, duration, velocity = 0.75, opts = {}, bypassModeMute = false) {
    if (!this.ctx) return;
    const clampedMidi = Math.max(36, Math.min(92, Math.round(midi)));
    const buf = this._getNoteBuffer(clampedMidi);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;

    const gain = this.ctx.createGain();
    const amp = Math.max(0.14, Math.min(1.0, velocity)) * 0.44;
    const noteDur = Math.max(0.14, Math.min(buf.duration - 0.05, duration + 0.22));
    const endAt = when + noteDur;

    gain.gain.setValueAtTime(amp, when);
    gain.gain.setValueAtTime(amp, Math.max(when + 0.02, endAt - 0.06));
    gain.gain.exponentialRampToValueAtTime(0.0008, endAt);

    // Expressive pitch bend or slide modulation
    if (opts.technique === 'b' && opts.bendSemitones) {
      const ratio = Math.pow(2, Math.min(2, opts.bendSemitones) / 12);
      src.playbackRate.setValueAtTime(1.0, when);
      src.playbackRate.exponentialRampToValueAtTime(ratio, when + Math.min(0.18, noteDur * 0.45));
    } else if (opts.technique === 's') {
      src.playbackRate.setValueAtTime(0.944, when); // ~1 semitone glide-in
      src.playbackRate.exponentialRampToValueAtTime(1.0, when + Math.min(0.08, noteDur * 0.3));
    }

    src.connect(gain);
    // Interactive preview clicks always sound even if playback mode is currently 'original'
    gain.connect(bypassModeMute ? this.bodyFilter : this.synthBus);
    src.start(when);
    src.stop(endAt + 0.02);

    this._activeSources.add(src);
    src.onended = () => {
      this._activeSources.delete(src);
      src.disconnect();
      gain.disconnect();
    };
  }

  _triggerClick(when, isDownbeat) {
    if (!this.ctx) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.value = isDownbeat ? 1320 : 880;
    gain.gain.setValueAtTime(isDownbeat ? 0.22 : 0.13, when);
    gain.gain.exponentialRampToValueAtTime(0.001, when + 0.045);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(when);
    osc.stop(when + 0.05);
  }

  getCurrentTime() {
    if (!this.isPlaying || !this.ctx) return this.currentTime;
    const elapsed = (this.ctx.currentTime - this.playStartCtxTime) * this.playbackRate;
    return Math.min(this.duration, this.playStartOffset + elapsed);
  }

  async play(fromTime = null) {
    this.stopPreview();
    await this._ensureContext();
    if (this.isPlaying) this._stopSourcesOnly();

    let startPos = fromTime != null ? fromTime : this.currentTime;
    if (this.loopStart != null && this.loopEnd != null) {
      if (startPos < this.loopStart || startPos >= this.loopEnd) startPos = this.loopStart;
    } else if (startPos >= this.duration - 0.05) {
      startPos = 0;
    }

    this.isPlaying = true;
    this.playStartOffset = startPos;
    this.playStartCtxTime = this.ctx.currentTime + 0.04;
    this.currentTime = startPos;
    this._scheduledUntil = startPos - 0.015;
    this._lastBeatIdx = Math.floor((startPos * this.bpm) / 60) - 1;

    // Start original audio stream
    if (this.originalBuffer) {
      const origSrc = this.ctx.createBufferSource();
      origSrc.buffer = this.originalBuffer;
      origSrc.playbackRate.value = this.playbackRate;
      origSrc.connect(this.origBus);
      origSrc.start(this.playStartCtxTime, Math.max(0, startPos));
      this._origSource = origSrc;
    }

    // Sync muted video element if present
    if (this.videoEl && this.videoEl.src) {
      this.videoEl.muted = true;
      this.videoEl.playbackRate = this.playbackRate;
      this.videoEl.currentTime = startPos;
      this.videoEl.play().catch(() => {});
    }

    this._scheduleWindow();
    this._timerId = setInterval(() => this._scheduleWindow(), 28);
    this._startRaf();
    if (this.onStateChange) this.onStateChange(true);
  }

  _scheduleWindow() {
    if (!this.isPlaying || !this.ctx) return;
    const nowPos = this.getCurrentTime();
    const lookaheadSongSec = 0.16 * this.playbackRate;
    const endPos = this.loopEnd != null ? Math.min(this.duration, this.loopEnd) : this.duration;

    if (nowPos >= endPos - 0.02) {
      if (this.loopStart != null && this.loopEnd != null) {
        this.play(this.loopStart);
      } else {
        this.stop();
      }
      return;
    }

    const windowFrom = this._scheduledUntil;
    const windowTo = Math.min(endPos, nowPos + lookaheadSongSec);

    // Schedule guitar synth notes in (windowFrom, windowTo]
    if (this.mode !== 'original' && this.notes && this.notes.length) {
      for (let i = 0; i < this.notes.length; i++) {
        const n = this.notes[i];
        if (n.startTime > windowFrom && n.startTime <= windowTo) {
          const when = this.playStartCtxTime + (n.startTime - this.playStartOffset) / this.playbackRate;
          if (when >= this.ctx.currentTime - 0.02) {
            this._triggerGuitarNote(
              n.midi,
              Math.max(this.ctx.currentTime, when),
              (n.duration || 0.45) / this.playbackRate,
              n.velocity || 0.78,
              { technique: n.technique, bendSemitones: n.bendSemitones }
            );
          }
        }
      }
    }

    // Schedule metronome beats
    if (this.metronome && this.bpm > 0) {
      const beatSec = 60 / this.bpm;
      const maxBeat = Math.floor(windowTo / beatSec);
      for (let b = this._lastBeatIdx + 1; b <= maxBeat; b++) {
        const beatTime = b * beatSec;
        if (beatTime >= this.playStartOffset - 0.001 && beatTime <= windowTo) {
          const when = this.playStartCtxTime + (beatTime - this.playStartOffset) / this.playbackRate;
          if (when >= this.ctx.currentTime - 0.02) {
            this._triggerClick(Math.max(this.ctx.currentTime, when), b % this.beatsPerMeasure === 0);
          }
        }
        this._lastBeatIdx = b;
      }
    }

    this._scheduledUntil = windowTo;
  }

  _startRaf() {
    cancelAnimationFrame(this._rafId);
    const loop = () => {
      if (!this.isPlaying) return;
      this.currentTime = this.getCurrentTime();
      if (this.onTick) this.onTick(this.currentTime);
      this._rafId = requestAnimationFrame(loop);
    };
    this._rafId = requestAnimationFrame(loop);
  }

  _stopSourcesOnly() {
    clearInterval(this._timerId);
    cancelAnimationFrame(this._rafId);
    if (this._origSource) {
      try { this._origSource.stop(); } catch {}
      this._origSource.disconnect();
      this._origSource = null;
    }
    for (const s of this._activeSources) {
      try { s.stop(); } catch {}
    }
    this._activeSources.clear();
    if (this.videoEl) {
      this.videoEl.pause();
    }
  }

  pause() {
    if (!this.isPlaying) return;
    this.currentTime = this.getCurrentTime();
    this.isPlaying = false;
    this._stopSourcesOnly();
    if (this.onTick) this.onTick(this.currentTime);
    if (this.onStateChange) this.onStateChange(false);
  }

  stop() {
    this.isPlaying = false;
    this._stopSourcesOnly();
    this.currentTime = this.loopStart != null ? this.loopStart : 0;
    if (this.videoEl && this.videoEl.src) {
      this.videoEl.currentTime = this.currentTime;
    }
    if (this.onTick) this.onTick(this.currentTime);
    if (this.onStateChange) this.onStateChange(false);
  }

  seek(timeSec) {
    const clamped = Math.max(0, Math.min(this.duration || 0, timeSec));
    const wasPlaying = this.isPlaying;
    if (wasPlaying) {
      this.play(clamped);
    } else {
      this.currentTime = clamped;
      if (this.videoEl && this.videoEl.src) {
        this.videoEl.currentTime = clamped;
      }
      if (this.onTick) this.onTick(this.currentTime);
    }
  }
}
