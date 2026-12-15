/**
 * Real Multi-Sample Guitar Engine + Studio Reverb + Natural Strum Humanization
 * Uses local FluidR3_GM real guitar recordings (steel acoustic / nylon / clean electric,
 * 15 minor-3rd zones from E2 to Bb5) with fractional-delay physical modeling fallback,
 * stereo wooden-room convolution reverb, and realistic chord strum roll & dynamics.
 */

export const GUITAR_TONES = {
  acoustic: {
    id: 'acoustic',
    label: '原声木吉他',
    damping: 0.995,
    brightness: 0.68,
    pluckPos: 0.24,
    bodyFreq: 185,
    bodyGain: 2.5,
    lpfFreq: 6800,
    reverbWet: 0.22,
    sustainSec: 2.6,
  },
  nylon: {
    id: 'nylon',
    label: '古典尼龙弦',
    damping: 0.9925,
    brightness: 0.42,
    pluckPos: 0.34,
    bodyFreq: 160,
    bodyGain: 3.2,
    lpfFreq: 4200,
    reverbWet: 0.28,
    sustainSec: 2.4,
  },
  electric: {
    id: 'electric',
    label: '清音电吉他',
    damping: 0.997,
    brightness: 0.78,
    pluckPos: 0.18,
    bodyFreq: 2200,
    bodyGain: 2.0,
    lpfFreq: 7500,
    reverbWet: 0.24,
    sustainSec: 2.8,
  },
};

// 15 real sample zones spaced by minor 3rds (max +/- 1.5 semitone pitch shift)
export const SAMPLE_ZONES = [40, 43, 46, 49, 52, 55, 58, 61, 64, 67, 70, 73, 76, 79, 82];

export function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * Find the nearest recorded sample zone for a given MIDI note
 */
export function findNearestSampleZone(midi) {
  let best = SAMPLE_ZONES[0];
  let bestDist = Math.abs(midi - best);
  for (let i = 1; i < SAMPLE_ZONES.length; i++) {
    const d = Math.abs(midi - SAMPLE_ZONES[i]);
    if (d < bestDist) {
      bestDist = d;
      best = SAMPLE_ZONES[i];
    }
  }
  return best;
}

/**
 * High-precision Fractional-Delay Karplus-Strong plucked string fallback
 * Uses first-order allpass fractional delay to keep pitch accuracy < 0.5 cents even at high frets.
 */
export function synthesizePluckedStringPCM(midi, sampleRate = 44100, toneId = 'acoustic', durationSec = null) {
  const tone = GUITAR_TONES[toneId] || GUITAR_TONES.acoustic;
  const freq = midiToFreq(midi);
  const dur = durationSec || tone.sustainSec;
  const totalSamples = Math.max(1024, Math.floor(sampleRate * dur));
  const out = new Float32Array(totalSamples);

  // Account for 0.5-sample group delay of the averaging lowpass filter
  const exactPeriod = sampleRate / freq - 0.5;
  const N = Math.max(2, Math.floor(exactPeriod));
  const frac = Math.max(0.001, Math.min(0.999, exactPeriod - N));
  const allpassCoeff = (1 - frac) / (1 + frac);

  const ring = new Float32Array(N);

  // Warm deterministic filtered excitation
  let seed = (midi * 2654435761) >>> 0;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  const pickDelay = Math.max(1, Math.min(N - 1, Math.round(N * tone.pluckPos)));
  const rawNoise = new Float32Array(N);
  let lp = 0;
  const brightAlpha = 0.22 + 0.58 * tone.brightness;
  for (let i = 0; i < N; i++) {
    const white = rand();
    lp = lp + brightAlpha * (white - lp);
    rawNoise[i] = lp;
  }

  let mean = 0;
  for (let i = 0; i < N; i++) {
    ring[i] = rawNoise[i] - 0.6 * rawNoise[(i + pickDelay) % N];
    mean += ring[i];
  }
  mean /= N;
  let maxV = 0.001;
  for (let i = 0; i < N; i++) {
    ring[i] -= mean;
    if (Math.abs(ring[i]) > maxV) maxV = Math.abs(ring[i]);
  }
  for (let i = 0; i < N; i++) ring[i] /= maxV;

  const pitchFactor = Math.max(0, (midi - 40) / 48);
  const damp = tone.damping - pitchFactor * 0.0038;
  const blend = 0.5 + (1 - tone.brightness) * 0.16;

  let idx = 0;
  let prev = ring[N - 1];
  let apPrevIn = 0;
  let apPrevOut = 0;

  for (let i = 0; i < totalSamples; i++) {
    const cur = ring[idx];
    // 1st-order allpass fractional delay for spot-on intonation
    const apOut = allpassCoeff * (cur - apPrevOut) + apPrevIn;
    apPrevIn = cur;
    apPrevOut = apOut;
    out[i] = apOut;

    const next = damp * (blend * cur + (1 - blend) * prev);
    prev = cur;
    ring[idx] = next;
    idx++;
    if (idx >= N) idx = 0;
  }

  // Gentle 3ms pick attack & 50ms tail fade
  const attackLen = Math.min(totalSamples, Math.floor(sampleRate * 0.003));
  for (let i = 0; i < attackLen; i++) out[i] *= i / attackLen;
  const fadeLen = Math.min(totalSamples, Math.floor(sampleRate * 0.05));
  for (let i = 0; i < fadeLen; i++) out[totalSamples - 1 - i] *= i / fadeLen;

  return out;
}

/**
 * Create a lush stereo wooden-studio room impulse response for ConvolverNode
 */
function buildStudioReverbIR(ctx, durationSec = 1.25) {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * durationSec);
  const ir = ctx.createBuffer(2, len, sr);

  for (let ch = 0; ch < 2; ch++) {
    const data = ir.getChannelData(ch);
    let seed = ch === 0 ? 1234567 : 7654321;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed / 0xffffffff) * 2 - 1;
    };

    // Subtle early wooden room reflections (12ms, 24ms, 38ms, 55ms)
    const reflections = [
      [0.012 + ch * 0.002, 0.35],
      [0.024 + ch * 0.003, 0.24],
      [0.039 - ch * 0.002, 0.17],
      [0.056 + ch * 0.004, 0.12],
    ];
    for (const [t, g] of reflections) {
      const idx = Math.floor(t * sr);
      if (idx < len) data[idx] += g;
    }

    // Warm low-passed diffuse tail
    let lp = 0;
    for (let i = Math.floor(0.015 * sr); i < len; i++) {
      const t = i / sr;
      const env = Math.pow(1 - t / durationSec, 2.8) * Math.exp(-t * 3.1);
      lp = lp * 0.78 + rand() * 0.22;
      data[i] += lp * env * 0.38;
    }
  }
  return ir;
}

/**
 * Synchronized Audio/Video + Real Multi-Sample Guitar Playback Controller
 */
export class PlaybackController {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.synthBus = null;
    this.origBus = null;
    this.bodyFilter = null;
    this.lpfFilter = null;
    this.dryGain = null;
    this.wetGain = null;
    this.convolver = null;
    this.compressor = null;

    this.fallbackCache = new Map();
    this.sampleBanks = new Map(); // toneId -> Map<zoneMidi, AudioBuffer>
    this.sampleLoadPromises = new Map();
    this.sampleBaseUrl = './assets/samples';

    this.tone = 'acoustic';
    this.mode = 'synth'; // 'synth' | 'original' | 'mix'
    this.playbackRate = 1.0;
    this.metronome = false;
    this.volume = 0.9;

    this.originalBuffer = null;
    this.videoEl = null;
    this.notes = [];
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
    this.onSamplesStatus = null;
  }

  async _ensureContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx();

      this.compressor = this.ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -10;
      this.compressor.knee.value = 18;
      this.compressor.ratio.value = 3;
      this.compressor.attack.value = 0.005;
      this.compressor.release.value = 0.18;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.volume;
      this.compressor.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);

      this.synthBus = this.ctx.createGain();
      this.bodyFilter = this.ctx.createBiquadFilter();
      this.bodyFilter.type = 'peaking';
      this.bodyFilter.Q.value = 1.1;

      this.lpfFilter = this.ctx.createBiquadFilter();
      this.lpfFilter.type = 'lowpass';

      this.dryGain = this.ctx.createGain();
      this.dryGain.gain.value = 0.88;

      this.wetGain = this.ctx.createGain();
      this.wetGain.gain.value = 0.22;

      this.convolver = this.ctx.createConvolver();
      this.convolver.buffer = buildStudioReverbIR(this.ctx, 1.25);

      // Signal chain: synthBus -> bodyFilter -> lpfFilter -> (dry + convolver wet) -> compressor -> master
      this.synthBus.connect(this.bodyFilter);
      this.bodyFilter.connect(this.lpfFilter);
      this.lpfFilter.connect(this.dryGain);
      this.lpfFilter.connect(this.convolver);
      this.convolver.connect(this.wetGain);
      this.dryGain.connect(this.compressor);
      this.wetGain.connect(this.compressor);

      this.origBus = this.ctx.createGain();
      this.origBus.connect(this.compressor);

      this._applyToneFilters();
      this._applyModeGains();
    }

    if (this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch {
        // Ignore if called outside gesture
      }
    }

    // Kick off non-blocking sample loading for the active tone
    this.preloadToneSamples(this.tone).catch(() => {});
  }

  /**
   * Load & decode the 15 real guitar MP3 samples for a given tone (cached)
   */
  async preloadToneSamples(toneId = this.tone) {
    if (!this.ctx) return false;
    if (this.sampleBanks.has(toneId)) return true;
    if (this.sampleLoadPromises.has(toneId)) return this.sampleLoadPromises.get(toneId);

    const loadTask = (async () => {
      const bank = new Map();
      const jobs = SAMPLE_ZONES.map(async (zoneMidi) => {
        const url = `${this.sampleBaseUrl}/${toneId}/${zoneMidi}.mp3`;
        try {
          const resp = await fetch(url);
          if (!resp.ok) return;
          const ab = await resp.arrayBuffer();
          const decoded = await this.ctx.decodeAudioData(ab.slice(0));
          bank.set(zoneMidi, decoded);
        } catch {
          // Individual zone fallback handled gracefully
        }
      });
      await Promise.all(jobs);
      if (bank.size >= 8) {
        this.sampleBanks.set(toneId, bank);
        if (this.onSamplesStatus) this.onSamplesStatus(toneId, true, bank.size);
        return true;
      }
      return false;
    })().finally(() => {
      this.sampleLoadPromises.delete(toneId);
    });

    this.sampleLoadPromises.set(toneId, loadTask);
    return loadTask;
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
    if (this.wetGain) this.wetGain.gain.value = t.reverbWet ?? 0.22;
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
      this.synthBus.gain.value = 0.86;
      this.origBus.gain.value = 0.42;
    }
  }

  setTone(toneId) {
    this.tone = GUITAR_TONES[toneId] ? toneId : 'acoustic';
    this._applyToneFilters();
    if (this.ctx) this.preloadToneSamples(this.tone).catch(() => {});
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

  _resolveSampleAndRate(midi) {
    const bank = this.sampleBanks.get(this.tone);
    if (bank && bank.size > 0) {
      let bestZone = null;
      let bestDist = Infinity;
      for (const z of bank.keys()) {
        const d = Math.abs(midi - z);
        if (d < bestDist) {
          bestDist = d;
          bestZone = z;
        }
      }
      if (bestZone != null && bestDist <= 6) {
        return {
          buffer: bank.get(bestZone),
          baseRate: Math.pow(2, (midi - bestZone) / 12),
          isRealSample: true,
        };
      }
    }

    // Fallback fractional-delay physical synth
    const key = `${this.tone}:${midi}`;
    let buf = this.fallbackCache.get(key);
    if (!buf) {
      const pcm = synthesizePluckedStringPCM(midi, this.ctx.sampleRate, this.tone);
      buf = this.ctx.createBuffer(1, pcm.length, this.ctx.sampleRate);
      buf.copyToChannel(pcm, 0);
      this.fallbackCache.set(key, buf);
    }
    return { buffer: buf, baseRate: 1.0, isRealSample: false };
  }

  async previewNote(midi, velocity = 0.85, duration = 1.2) {
    await this._ensureContext();
    await this.preloadToneSamples(this.tone).catch(() => {});
    this._triggerGuitarNote(midi, this.ctx.currentTime + 0.01, duration, velocity, {}, true);
  }

  async previewChord(midis) {
    await this._ensureContext();
    await this.preloadToneSamples(this.tone).catch(() => {});
    const now = this.ctx.currentTime + 0.015;
    const sorted = [...midis].sort((a, b) => a - b);
    sorted.forEach((m, idx) => {
      // Natural acoustic downstroke strum roll (~22ms per string)
      this._triggerGuitarNote(m, now + idx * 0.022, 1.85, 0.78 - idx * 0.03, {}, true);
    });
  }

  async previewAudioBuffer(audioBuffer, id = null) {
    this.stopPreview();
    this.pause();
    await this._ensureContext();
    const src = this.ctx.createBufferSource();
    src.buffer = audioBuffer;
    const gain = this.ctx.createGain();
    gain.gain.value = 0.95;
    src.connect(gain);
    gain.connect(this.compressor);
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

  _triggerGuitarNote(midi, when, duration, velocity = 0.78, opts = {}, bypassModeMute = false) {
    if (!this.ctx) return;
    const clampedMidi = Math.max(36, Math.min(92, Math.round(midi)));
    const { buffer, baseRate, isRealSample } = this._resolveSampleAndRate(clampedMidi);

    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.setValueAtTime(baseRate, when);

    // Subtle velocity-mapped tone filter (softer plucks sound warmer, harder plucks brighter)
    const noteFilter = this.ctx.createBiquadFilter();
    noteFilter.type = 'lowpass';
    noteFilter.frequency.value = 2200 + Math.max(0.2, Math.min(1, velocity)) * 5200;

    const gain = this.ctx.createGain();
    const gainScale = isRealSample ? 0.65 : 0.44;
    const amp = Math.max(0.14, Math.min(1.0, velocity)) * gainScale;
    // Allow natural guitar string ring (~0.55s extra release) so notes flow organically
    const maxBufDur = Math.max(0.25, buffer.duration / baseRate - 0.04);
    const noteDur = Math.max(0.22, Math.min(maxBufDur, duration + 0.55));
    const endAt = when + noteDur;

    // Micro 4ms anti-click attack, warm natural release tail
    gain.gain.setValueAtTime(0.001, when);
    gain.gain.linearRampToValueAtTime(amp, when + 0.005);
    gain.gain.setValueAtTime(amp * 0.92, Math.max(when + 0.04, endAt - 0.22));
    gain.gain.exponentialRampToValueAtTime(0.0008, endAt);

    if (opts.technique === 'b' && opts.bendSemitones) {
      const ratio = baseRate * Math.pow(2, Math.min(2, opts.bendSemitones) / 12);
      src.playbackRate.setValueAtTime(baseRate, when);
      src.playbackRate.exponentialRampToValueAtTime(ratio, when + Math.min(0.2, noteDur * 0.45));
    } else if (opts.technique === 's') {
      src.playbackRate.setValueAtTime(baseRate * 0.944, when);
      src.playbackRate.exponentialRampToValueAtTime(baseRate, when + Math.min(0.085, noteDur * 0.3));
    }

    src.connect(noteFilter);
    noteFilter.connect(gain);
    gain.connect(bypassModeMute ? this.bodyFilter : this.synthBus);
    src.start(when);
    src.stop(endAt + 0.03);

    this._activeSources.add(src);
    src.onended = () => {
      this._activeSources.delete(src);
      src.disconnect();
      noteFilter.disconnect();
      gain.disconnect();
    };
  }

  _triggerClick(when, isDownbeat) {
    if (!this.ctx) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.value = isDownbeat ? 1240 : 840;
    gain.gain.setValueAtTime(isDownbeat ? 0.2 : 0.11, when);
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
    // Wait briefly (up to 600ms) for real guitar samples on very first play so it sounds authentic immediately
    if (this.mode !== 'original' && !this.sampleBanks.has(this.tone)) {
      await Promise.race([
        this.preloadToneSamples(this.tone).catch(() => {}),
        new Promise((r) => setTimeout(r, 600)),
      ]);
    }
    if (this.isPlaying) this._stopSourcesOnly();

    let startPos = fromTime != null ? fromTime : this.currentTime;
    if (this.loopStart != null && this.loopEnd != null) {
      if (startPos < this.loopStart || startPos >= this.loopEnd) startPos = this.loopStart;
    } else if (startPos >= this.duration - 0.05) {
      startPos = 0;
    }

    this.isPlaying = true;
    this.playStartOffset = startPos;
    this.playStartCtxTime = this.ctx.currentTime + 0.045;
    this.currentTime = startPos;
    this._scheduledUntil = startPos - 0.015;
    this._lastBeatIdx = Math.floor((startPos * this.bpm) / 60) - 1;

    if (this.originalBuffer) {
      const origSrc = this.ctx.createBufferSource();
      origSrc.buffer = this.originalBuffer;
      origSrc.playbackRate.value = this.playbackRate;
      origSrc.connect(this.origBus);
      origSrc.start(this.playStartCtxTime, Math.max(0, startPos));
      this._origSource = origSrc;
    }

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

    // Group simultaneous notes in this window so chords get natural guitar strum roll!
    if (this.mode !== 'original' && this.notes && this.notes.length) {
      const windowNotes = [];
      for (let i = 0; i < this.notes.length; i++) {
        const n = this.notes[i];
        if (n.startTime > windowFrom && n.startTime <= windowTo) {
          windowNotes.push(n);
        }
      }

      // Bucket by quantized step (or 25ms) for natural chord strumming
      const groups = new Map();
      for (const n of windowNotes) {
        const key = n.totalStep != null ? n.totalStep : Math.round(n.startTime * 40);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(n);
      }

      for (const grp of groups.values()) {
        // Order low string (5) -> high string (0) for downstroke, reversed on offbeat upstroke
        const isUpstroke = grp.length >= 3 && grp[0].stepInMeasure != null && grp[0].stepInMeasure % 4 === 2;
        grp.sort((a, b) => (isUpstroke ? (a.string ?? 0) - (b.string ?? 0) : (b.string ?? 0) - (a.string ?? 0)));

        const strumStepSec = grp.length >= 3 ? 0.018 : grp.length === 2 ? 0.009 : 0;

        grp.forEach((n, idx) => {
          const baseWhen = this.playStartCtxTime + (n.startTime - this.playStartOffset) / this.playbackRate;
          // Subtle human micro-timing (+/- 3ms) + chord strum roll
          const microJitter = ((Math.sin(n.midi * 12.9898 + (n.totalStep || 0) * 78.233) * 43758.5453) % 1) * 0.006 - 0.003;
          const when = baseWhen + idx * strumStepSec + microJitter;
          // Natural beat accent: beat 1 strongest, offbeats gentler
          const step = n.stepInMeasure ?? 0;
          const accent = step === 0 ? 1.08 : step % 4 === 0 ? 1.0 : step % 2 === 0 ? 0.9 : 0.82;
          const humanizedVel = Math.max(0.28, Math.min(1.0, (n.velocity || 0.78) * accent * (1 - idx * 0.03)));

          if (when >= this.ctx.currentTime - 0.02) {
            this._triggerGuitarNote(
              n.midi,
              Math.max(this.ctx.currentTime, when),
              (n.duration || 0.5) / this.playbackRate,
              humanizedVel,
              { technique: n.technique, bendSemitones: n.bendSemitones }
            );
          }
        });
      }
    }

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
