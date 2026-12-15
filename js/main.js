/**
 * FretCraft Studio — Main Application Controller
 * Coordinates video/audio extraction, DSP preprocessing, local Basic Pitch / DSP transcription,
 * rhythm & chord analysis, 3-tier arrangement generation, playback, and multi-format export.
 */

import {
  extractAudioFromFile,
  encodeWavBlob,
  computeWaveformPeaks,
  sliceAudioBuffer,
} from './audio/video-audio-extractor.js';
import {
  PREPROCESS_PRESETS,
  preprocessForTranscription,
} from './audio/preprocessor.js';
import { PlaybackController } from './audio/guitar-synth.js';
import { DEMO_TRACKS, generateDemoAudioBuffer } from './audio/demo-generator.js';

import {
  isBasicPitchRuntimeAvailable,
  loadBasicPitchModel,
  transcribeWithBasicPitch,
  detectMusicalKey,
} from './transcription/basic-pitch-engine.js';
import { transcribeWithDSP } from './transcription/dsp-engine.js';
import { quantizeToMeasures } from './transcription/beat-tracker.js';
import { detectChordsForMeasures } from './transcription/chord-detector.js';

import { getTuning } from './guitar/tunings.js';
import { generateThreeTierArrangements } from './guitar/arranger.js';

import { WaveformView } from './ui/waveform-view.js';
import { renderChordStrip } from './ui/chord-diagram.js';
import { TabRenderer } from './ui/tab-renderer.js';
import { renderDifficultyDashboard } from './ui/difficulty-panel.js';
import { FretboardView } from './ui/fretboard-view.js';
import { TabEditor } from './ui/tab-editor.js';
import { LibraryDrawer } from './ui/library-drawer.js';
import { StemMixerConsole } from './ui/stem-mixer.js';

import {
  loadUserPrefs,
  saveUserPrefs,
  saveProjectToLibrary,
  getProjectById,
  exportProjectJsonBlob,
  parseProjectJson,
  encodeShareToken,
  decodeShareToken,
} from './storage/project-store.js';

import { exportAsciiTab } from './export/ascii-tab.js';
import { exportMidiBlob } from './export/midi-exporter.js';
import { exportMusicXml } from './export/musicxml-exporter.js';

const $ = (id) => document.getElementById(id);

const SVG_ICONS = {
  play: `<svg class="ico ico-sm ico-fill" viewBox="0 0 24 24"><polygon points="6 4 20 12 6 20 6 4"/></svg>`,
  pause: `<svg class="ico ico-sm ico-fill" viewBox="0 0 24 24"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>`,
  stop: `<svg class="ico ico-sm ico-fill" viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="1.5"/></svg>`,
  sun: `<svg class="ico ico-sm" viewBox="0 0 24 24"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>`,
  moon: `<svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`,
  music: `<svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`,
};

const PITCH_RANGE_PRESETS = {
  full: { minMidi: 38, maxMidi: 88, label: 'E2–E6' },
  noBass: { minMidi: 45, maxMidi: 88, label: 'A2–E6' },
  midHigh: { minMidi: 50, maxMidi: 88, label: 'D3–E6' },
  chords: { minMidi: 38, maxMidi: 72, label: 'E2–C5' },
};

const state = {
  projectId: null,
  projectCreatedAt: null,
  title: '',
  duration: 0,
  audioBuffer: null,
  wavBlob: null,
  _audioDirty: false,
  isVideo: false,
  mediaUrl: null,
  rawNotes: [],
  detectedKey: null,
  usedEngine: 'basic-pitch',
  quantized: null,
  arrangements: null,
  originalDifficulty: null,
  activeTier: 'master',
  tuningId: 'standard',
  capo: 0,
  bpmOverride: null,
  timeSignature: '4/4',
  preset: 'solo',
  // Waveform selection & trimmed transcription range
  selectionStart: null,
  selectionEnd: null,
  transcribedRange: null, // null = full track, or { startSec, endSec }
  isBusy: false,
};

let playback;
let waveformView;
let tabRenderer;
let fretboardView;
let tabEditor;
let libraryDrawer;
let stemMixer;
let userPrefs = loadUserPrefs();
let autosaveTimer = null;
let wakeLockSentinel = null;
let isMusicStandMode = false;
const demoAudioCache = new Map();
let activePreviewDemoId = null;

function getTrackDuration() {
  if (state.audioBuffer && state.audioBuffer.duration) return state.audioBuffer.duration;
  return state.duration || 0;
}

function setAutosaveStatus(text, visible = true) {
  const pill = $('autosavePill');
  if (!pill) return;
  if (!visible) {
    pill.classList.add('hidden');
    return;
  }
  pill.textContent = text;
  pill.classList.remove('hidden');
}

async function persistCurrentProject({ immediate = false, toastInDrawer = false } = {}) {
  if (!state.arrangements) return null;
  const doSave = async () => {
    try {
      setAutosaveStatus('正在保存...');
      const saved = await saveProjectToLibrary(state, {
        includeAudio: userPrefs.saveAudioInLibrary,
      });
      state.projectId = saved.id;
      state.projectCreatedAt = saved.createdAt;
      state._audioDirty = false;
      setAutosaveStatus('已自动保存');
      libraryDrawer?.setContext({
        activeProjectId: state.projectId,
        hasActiveWork: Boolean(state.arrangements),
        saveAudioEnabled: userPrefs.saveAudioInLibrary,
      });
      await libraryDrawer?.refresh();
      if (toastInDrawer) libraryDrawer?.showToast(`已保存「${saved.title}」到本地曲库`);
      return saved;
    } catch (err) {
      console.warn('Auto-save failed:', err);
      setAutosaveStatus('本地保存受限');
      return null;
    }
  };

  clearTimeout(autosaveTimer);
  if (immediate) return doSave();
  autosaveTimer = setTimeout(doSave, 1100);
  return null;
}

function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function showError(msg) {
  const el = $('errorBanner');
  if (!msg) {
    el.classList.add('hidden');
    el.textContent = '';
  } else {
    el.textContent = msg;
    el.classList.remove('hidden');
  }
}

function setProgress(pct, stage, visible = true) {
  const wrap = $('progressWrap');
  if (!visible) {
    wrap.classList.add('hidden');
    return;
  }
  wrap.classList.remove('hidden');
  $('progressStage').textContent = stage;
  $('progressPct').textContent = `${Math.round(pct)}%`;
  $('progressFill').style.width = `${Math.max(0, Math.min(100, pct))}%`;
}

function setEngineStatus(status, text) {
  const dot = $('engineDot');
  dot.className = `engine-dot ${status}`;
  $('engineStatusText').textContent = text;
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 500);
}

function safeFileBase(name) {
  return (name || 'fretcraft_tab').replace(/\.[^/.]+$/, '').replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '_');
}

function getActiveArrangement() {
  return state.arrangements ? state.arrangements[state.activeTier] : null;
}

function renderDemoCards() {
  const container = $('demoButtonsContainer');
  container.innerHTML = DEMO_TRACKS.map(
    (d) => `
    <div class="demo-card-wrap">
      <button type="button" class="demo-card" data-demo-id="${d.id}">
        <div>
          <div class="demo-card-title">${d.title}</div>
          <div class="demo-card-sub">${d.subtitle}</div>
        </div>
        <span class="tier-pill sm ${d.badgeClass}">${d.badge}</span>
      </button>
      <button type="button" class="demo-audition-btn" data-preview-demo="${d.id}" title="立即试听这段吉他原音">${SVG_ICONS.play} 试听</button>
    </div>`
  ).join('');

  container.querySelectorAll('.demo-card').forEach((btn) => {
    btn.addEventListener('click', () => handleDemoTrack(btn.dataset.demoId));
  });

  container.querySelectorAll('.demo-audition-btn').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = btn.dataset.previewDemo;
      if (activePreviewDemoId === id) {
        playback.stopPreview();
        return;
      }
      btn.textContent = '...';
      try {
        let cached = demoAudioCache.get(id);
        if (!cached) {
          cached = await generateDemoAudioBuffer(id);
          demoAudioCache.set(id, cached);
        }
        await playback.previewAudioBuffer(cached.audioBuffer, id);
      } catch (err) {
        console.error(err);
        btn.innerHTML = `${SVG_ICONS.play} 试听`;
      }
    });
  });
}

function updateDemoPreviewButtons(playingId) {
  activePreviewDemoId = playingId;
  document.querySelectorAll('.demo-audition-btn').forEach((btn) => {
    const isPlaying = btn.dataset.previewDemo === playingId;
    btn.classList.toggle('is-playing', isPlaying);
    btn.innerHTML = isPlaying ? `${SVG_ICONS.stop} 停止` : `${SVG_ICONS.play} 试听`;
  });
}

function applyPreset(presetId) {
  const p = PREPROCESS_PRESETS[presetId] || PREPROCESS_PRESETS.solo;
  state.preset = p.id;
  $('optBandpass').checked = p.bandpass;
  $('optVocal').checked = p.vocalRemoval;
  $('optHpss').checked = p.hpss;

  $('presetGroup').querySelectorAll('.preset-btn').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.preset === p.id);
  });
}

/**
 * Rebuild beat quantization, chords, 3-tier arrangements, and re-render UI
 * (fast operation when user changes Tuning, Capo, BPM, or Time Signature — no need to re-run neural net!)
 */
function rebuildArrangementsAndRender() {
  const totalDur = getTrackDuration();
  if (!totalDur && !state.rawNotes.length) return;

  const rangeStart = state.transcribedRange ? state.transcribedRange.startSec : 0;
  const rangeEnd = state.transcribedRange ? state.transcribedRange.endSec : Math.max(4, totalDur);

  const quantized = quantizeToMeasures(state.rawNotes, Math.max(4, totalDur), {
    bpm: state.bpmOverride,
    timeSignature: state.timeSignature,
    clipStartSec: rangeStart,
    clipEndSec: rangeEnd,
  });
  detectChordsForMeasures(quantized.measures);

  const result = generateThreeTierArrangements(quantized, {
    tuningId: state.tuningId,
    capo: state.capo,
  });

  state.quantized = quantized;
  state.originalDifficulty = result.originalDifficulty;
  state.arrangements = result.tiers;

  $('bpmInput').value = quantized.bpm;
  $('workbenchPanel').classList.remove('hidden');
  $('stickyPlayerBar').classList.remove('hidden');
  $('musicStandTopBtn')?.classList.remove('hidden');
  $('toggleImportBtn')?.classList.remove('hidden');
  document.body.classList.add('has-sticky-player');
  $('printTopBtn').disabled = false;

  renderActiveTierView();
}

function renderActiveTierView() {
  const arr = getActiveArrangement();
  if (!arr) return;

  // Update segmented tier switcher UI (main + sticky player)
  $('tierSegmented').querySelectorAll('.tier-tab-btn').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.tier === state.activeTier);
  });
  $('stickyTierGroup').querySelectorAll('.sticky-pill-btn').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.stickyTier === state.activeTier);
  });

  $('exportTierName').textContent = arr.meta.label;

  // Update print & music-stand headers
  const tuning = getTuning(arr.tuningId);
  $('printTitle').textContent = `${state.title} — ${arr.meta.label}`;
  $('printMeta').textContent = `BPM: ${arr.bpm} | 拍号: ${arr.timeSignature} | 调弦: ${tuning.label} | 变调夹: ${arr.capo ? `Capo ${arr.capo}` : '无'} | 综合难度: ${arr.difficulty.overallScore}分 (${arr.difficulty.tier.label})`;
  const standTitle = $('standTrackTitle');
  if (standTitle) {
    standTitle.textContent = `${state.title || '吉他谱'} · ${arr.meta.label} (${arr.bpm} BPM${arr.capo ? ` · Capo ${arr.capo}` : ''})`;
  }

  // Difficulty Dashboard
  renderDifficultyDashboard($('difficultyDashboard'), {
    originalDifficulty: state.originalDifficulty,
    activeArrangement: arr,
    onJumpMeasure: (mIdx) => {
      const m = arr.measures[mIdx];
      if (m) {
        tabRenderer.scrollToMeasure(mIdx);
        playback.seek(m.startTime);
        waveformView.setCurrentTime(m.startTime);
      }
    },
    onApplyCapo: (capoVal) => {
      state.capo = capoVal;
      $('capoSelect').value = String(capoVal);
      rebuildArrangementsAndRender();
    },
  });

  // Chord diagrams strip
  renderChordStrip($('chordStrip'), arr, {
    onChordClick: (midis) => playback.previewChord(midis),
  });

  // Live Interactive Fretboard & Inline Note Editor
  fretboardView.setArrangement(arr);
  fretboardView.updateAtTime(playback.getCurrentTime(), playback.isPlaying);
  tabEditor.setArrangement(arr);
  tabRenderer.setSelectedNoteId(tabEditor.selectedNoteId);

  if (state.detectedKey) {
    $('detectedKeyBadge').textContent = `调性：${state.detectedKey.label}`;
  }

  // Interactive SVG TAB
  tabRenderer.render(arr);
  tabRenderer.updatePlayhead(playback.getCurrentTime(), playback.isPlaying);

  // Sync playback engine with current arrangement notes
  playback.setSourceData({
    originalBuffer: state.audioBuffer,
    videoEl: state.isVideo ? $('videoPreview') : null,
    notes: arr.notes,
    bpm: arr.bpm,
    beatsPerMeasure: arr.beatsPerMeasure,
    duration: getTrackDuration(),
  });

  const exportWavBtn = $('exportWavBtn');
  if (exportWavBtn) exportWavBtn.disabled = !state.audioBuffer;
  libraryDrawer?.setContext({
    activeProjectId: state.projectId,
    hasActiveWork: Boolean(state.arrangements),
    saveAudioEnabled: userPrefs.saveAudioInLibrary,
  });

  updateTimeReadout(playback.getCurrentTime());
}

function updateTimeReadout(cur) {
  const total = getTrackDuration();
  const text = `${formatTime(cur)} / ${formatTime(total)}`;
  const mainReadout = $('timeReadout');
  if (mainReadout) mainReadout.textContent = text;
  $('stickyTimeReadout').textContent = text;
  const pct = total > 0 ? Math.max(0, Math.min(100, (cur / total) * 100)) : 0;
  $('stickyScrubberFill').style.width = `${pct.toFixed(2)}%`;
}

function syncPlayModeUI(mode) {
  const sel = $('playModeSelect');
  if (sel) sel.value = mode;
  playback.setMode(mode);
  $('stickyModeGroup').querySelectorAll('.sticky-pill-btn').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.stickyMode === mode);
  });
}

function switchActiveTier(tierId) {
  if (!state.arrangements || !state.arrangements[tierId]) return;
  state.activeTier = tierId;
  const wasPlaying = playback.isPlaying;
  const curPos = playback.getCurrentTime();
  if (wasPlaying) playback.pause();
  renderActiveTierView();
  if (wasPlaying) playback.play(curPos);
  persistCurrentProject();
}

function getSensitivityConfig() {
  const val = Number($('sensitivityRange').value) || 55; // 10..95
  const norm = (val - 10) / 85; // 0 (conservative) .. 1 (sensitive)
  const onsetThreshold = Number((0.68 - norm * 0.4).toFixed(3)); // 0.68 .. 0.28
  const frameThreshold = Number((0.39 - norm * 0.2).toFixed(3)); // 0.39 .. 0.19
  const dspSensitivity = Number((0.25 + norm * 0.6).toFixed(2));
  const pitchPreset = PITCH_RANGE_PRESETS[$('pitchRangeSelect').value] || PITCH_RANGE_PRESETS.full;
  const minNoteLenFrames = Number($('minNoteSelect').value) || 5;
  return { val, onsetThreshold, frameThreshold, dspSensitivity, pitchPreset, minNoteLenFrames };
}

function updateSensitivityLabel() {
  const val = Number($('sensitivityRange').value) || 55;
  const tag = val < 38 ? '保守' : val > 70 ? '灵敏' : '标准';
  $('sensitivityLabel').textContent = `${tag} (${val})`;
}

function updateClipScopeUI() {
  const badge = $('clipScopeBadge');
  const fullBtn = $('transcribeFullBtn');
  if (state.transcribedRange) {
    const { startSec, endSec } = state.transcribedRange;
    badge.textContent = `选区 ${formatTime(startSec)} → ${formatTime(endSec)}`;
    badge.className = 'tier-pill sm beginner';
    fullBtn.classList.remove('hidden');
  } else {
    badge.textContent = '全曲';
    badge.className = 'tier-pill sm intermediate';
    fullBtn.classList.add('hidden');
  }
}

/**
 * Run preprocessing + transcription pipeline on currently loaded AudioBuffer
 * @param {{ range?: { startSec: number, endSec: number } | null }} [opts]
 */
async function runTranscriptionPipeline(opts = {}) {
  if (!state.audioBuffer || state.isBusy) return;
  state.isBusy = true;
  showError('');
  playback.stop();
  stemMixer?.stopAudition();

  const reBtn = $('reanalyzeBtn');
  const rangeBtn = $('transcribeRangeBtn');
  reBtn.disabled = true;
  rangeBtn.disabled = true;

  if (opts.range !== undefined) {
    state.transcribedRange = opts.range;
  }
  updateClipScopeUI();

  try {
    const customStemBuf = opts.overrideAudioBuffer || null;
    const preOpts = customStemBuf
      ? { bandpass: true, vocalRemoval: false, hpss: false }
      : {
          bandpass: $('optBandpass').checked,
          vocalRemoval: $('optVocal').checked,
          hpss: $('optHpss').checked,
        };
    const sens = getSensitivityConfig();

    const activeRange = state.transcribedRange;
    const rangeStart = activeRange ? activeRange.startSec : 0;
    const rangeEnd = activeRange ? activeRange.endSec : state.audioBuffer.duration;
    const workingBuffer = customStemBuf
      ? customStemBuf
      : activeRange
        ? sliceAudioBuffer(state.audioBuffer, rangeStart, rangeEnd)
        : state.audioBuffer;

    setProgress(
      8,
      customStemBuf
        ? `正在使用「${opts.sourceLabel || '纯净吉他分轨'}」进行高精度预处理...`
        : activeRange
          ? `正在截取选区 (${formatTime(rangeStart)}→${formatTime(rangeEnd)}) 并预处理...`
          : '正在预处理音频...'
    );
    const pre = await preprocessForTranscription(workingBuffer, preOpts, (p, stage) => {
      setProgress(5 + p * 0.28, stage);
    });

    const preTags = [];
    if (customStemBuf) preTags.push(opts.sourceLabel || '纯净吉他分轨');
    if (pre.appliedBandpass) preTags.push('吉他带通');
    if (pre.appliedVocalRemoval) preTags.push('立体声抑人声');
    if (pre.appliedHpss) preTags.push('HPSS抑鼓');
    preTags.push(`音域 ${sens.pitchPreset.label}`);
    $('preprocessMetaInfo').textContent = `参数：${preTags.join(' + ')}`;

    const chosenEngine = $('engineSelect').value;
    let transcription;

    if (chosenEngine === 'basic-pitch' && isBasicPitchRuntimeAvailable()) {
      try {
        transcription = await transcribeWithBasicPitch(
          pre.samples,
          {
            onsetThreshold: preOpts.hpss ? Math.max(0.28, sens.onsetThreshold - 0.04) : sens.onsetThreshold,
            frameThreshold: sens.frameThreshold,
            minNoteLenFrames: sens.minNoteLenFrames,
            minMidi: sens.pitchPreset.minMidi,
            maxMidi: sens.pitchPreset.maxMidi,
            inferOnsets: sens.val > 72,
          },
          (p, stage) => setProgress(35 + p * 0.56, stage)
        );
      } catch (mlErr) {
        console.warn('Basic Pitch fallback to DSP:', mlErr);
        setEngineStatus('fallback', 'Basic Pitch 回退至纯 DSP 引擎');
        transcription = await transcribeWithDSP(
          pre.samples,
          {
            sensitivity: sens.dspSensitivity,
            minMidi: sens.pitchPreset.minMidi,
            maxMidi: sens.pitchPreset.maxMidi,
          },
          (p, stage) => setProgress(35 + p * 0.56, stage)
        );
      }
    } else {
      transcription = await transcribeWithDSP(
        pre.samples,
        {
          sensitivity: sens.dspSensitivity,
          minMidi: sens.pitchPreset.minMidi,
          maxMidi: sens.pitchPreset.maxMidi,
        },
        (p, stage) => setProgress(35 + p * 0.56, stage)
      );
    }

    // Shift clipped timestamps back into the original full media timeline
    state.rawNotes =
      rangeStart > 0
        ? transcription.notes.map((n) => ({
            ...n,
            startTime: n.startTime + rangeStart,
            endTime: n.endTime + rangeStart,
          }))
        : transcription.notes;
    state.usedEngine = transcription.engine;
    state.detectedKey = transcription.detectedKey || detectMusicalKey(state.rawNotes);

    if (!state.rawNotes.length) {
      showError('当前参数下未检测到清晰吉他音符，请尝试调高「起音灵敏度」、放宽「音域过滤」或切换至「纯 DSP 引擎」重新扒谱。');
    }

    setProgress(95, '正在计算 Viterbi 吉他把位与三档难度改编...');
    rebuildArrangementsAndRender();
    // Auto-save fresh transcription draft to IndexedDB song library
    await persistCurrentProject({ immediate: true });

    // Auto-align playback loop and playhead to trimmed range if active
    if (activeRange) {
      playback.setLoop(rangeStart, rangeEnd);
      waveformView.setLoop(rangeStart, rangeEnd);
      playback.seek(rangeStart);
      waveformView.setCurrentTime(rangeStart);
    }

    setProgress(
      100,
      `扒谱完成（${transcription.engine === 'basic-pitch' ? 'Basic Pitch AI' : 'DSP 极速引擎'} · 识别 ${state.rawNotes.length} 个音符）`
    );

    setTimeout(() => setProgress(0, '', false), 1400);
  } catch (err) {
    console.error(err);
    showError(err?.message || '处理音频时发生未知错误');
    setProgress(0, '', false);
  } finally {
    state.isBusy = false;
    reBtn.disabled = false;
    rangeBtn.disabled = !(state.selectionStart != null && state.selectionEnd != null);
  }
}

function loadAudioIntoMediaDeck({ audioBuffer, title, isVideo = false, mediaUrl = null, tone = null, suggestedBpm = null, keepProjectId = false }) {
  if (state.mediaUrl && state.mediaUrl !== mediaUrl) {
    URL.revokeObjectURL(state.mediaUrl);
  }

  if (!keepProjectId) {
    state.projectId = null;
    state.projectCreatedAt = null;
  }
  state.title = title;
  state.audioBuffer = audioBuffer;
  state.duration = audioBuffer ? audioBuffer.duration : 0;
  state._audioDirty = true;
  state.wavBlob = null; // lazily encoded on download
  state.isVideo = isVideo;
  state.mediaUrl = mediaUrl;
  state.bpmOverride = suggestedBpm;
  state.activeTier = 'master';

  if (tone) {
    $('toneSelect').value = tone;
    playback.setTone(tone);
  }

  $('mediaPanel').classList.remove('hidden');
  $('stickyPlayerBar').classList.remove('hidden');
  $('toggleImportBtn')?.classList.remove('hidden');
  document.body.classList.add('has-sticky-player');
  $('trackTitleHeading').textContent = `${isVideo ? '视频已分离音轨' : '已加载音频'}：${title}`;
  $('audioMetaInfo').textContent = `时长 ${formatTime(audioBuffer.duration)} · ${audioBuffer.sampleRate} Hz · ${audioBuffer.numberOfChannels === 2 ? '立体声' : '单声道'}`;

  // Allow immediate original-audio audition even before transcription finishes
  playback.setSourceData({
    originalBuffer: audioBuffer,
    videoEl: isVideo ? $('videoPreview') : null,
    duration: audioBuffer.duration,
  });
  updateTimeReadout(0);

  const videoBox = $('videoPreviewBox');
  const videoEl = $('videoPreview');
  if (isVideo && mediaUrl) {
    videoEl.src = mediaUrl;
    videoBox.classList.remove('hidden');
  } else {
    videoEl.removeAttribute('src');
    videoEl.load();
    videoBox.classList.add('hidden');
  }

  const peaks = computeWaveformPeaks(audioBuffer, 640);
  waveformView.setData(peaks, audioBuffer.duration);
  playback.setLoop(null, null);
  state.selectionStart = null;
  state.selectionEnd = null;
  state.transcribedRange = null;
  updateClipScopeUI();
  $('clearLoopBtn').disabled = true;
  $('transcribeRangeBtn').disabled = true;
  $('reanalyzeBtn').disabled = false;
  stemMixer?.setSource(audioBuffer, null, { clearResults: true });
}

/**
 * Load a saved project (from IndexedDB, imported .fretcraft.json, or #fc=... share link)
 */
async function loadProjectIntoWorkbench(record) {
  if (!record) return;
  showError('');
  playback.stop();
  stemMixer?.stopAudition();

  state.projectId = record.id || null;
  state.projectCreatedAt = record.createdAt || Date.now();
  state.title = record.title || '未命名吉他谱';
  state.duration = record.duration || 16;
  state.tuningId = record.tuningId || 'standard';
  state.capo = Number(record.capo || 0);
  state.bpmOverride = record.bpmOverride || record.bpm || null;
  state.timeSignature = record.timeSignature || '4/4';
  state.activeTier = record.activeTier || 'master';
  state.preset = record.preset || 'solo';
  state.detectedKey = record.detectedKey || null;
  state.usedEngine = record.usedEngine || 'basic-pitch';
  state.transcribedRange = record.transcribedRange ? { ...record.transcribedRange } : null;
  state.rawNotes = Array.isArray(record.rawNotes) ? record.rawNotes : [];
  state._audioDirty = false;

  $('tuningSelect').value = state.tuningId;
  $('capoSelect').value = String(state.capo);
  $('timeSigSelect').value = state.timeSignature;
  applyPreset(state.preset);

  // Decode attached compact WAV audio if present in IndexedDB record
  let decodedBuf = null;
  if (record.audioBlob) {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioCtx();
      const ab = await record.audioBlob.arrayBuffer();
      decodedBuf = await ctx.decodeAudioData(ab.slice(0));
      await ctx.close();
    } catch (err) {
      console.warn('Stored audio decode failed, opening tab-only mode:', err);
    }
  }

  if (decodedBuf) {
    loadAudioIntoMediaDeck({
      audioBuffer: decodedBuf,
      title: state.title,
      isVideo: false,
      mediaUrl: null,
      suggestedBpm: state.bpmOverride,
      keepProjectId: true,
    });
    state._audioDirty = false;
    state.activeTier = record.activeTier || 'master';
    state.transcribedRange = record.transcribedRange ? { ...record.transcribedRange } : null;
    updateClipScopeUI();
  } else {
    state.audioBuffer = null;
    state.wavBlob = null;
    state.isVideo = false;
    $('mediaPanel').classList.add('hidden');
    $('reanalyzeBtn').disabled = true;
    stemMixer?.setSource(null, null, { clearResults: true });
    // Tab-only mode defaults to real-sample synthesized guitar playback
    syncPlayModeUI('synth');
  }

  if (record.arrangements && record.arrangements[state.activeTier]) {
    state.quantized = record.quantized || null;
    state.arrangements = record.arrangements;
    state.originalDifficulty = record.originalDifficulty || record.arrangements.master?.difficulty || null;
    $('bpmInput').value = record.bpm || state.quantized?.bpm || record.arrangements[state.activeTier].bpm || 100;
    $('workbenchPanel').classList.remove('hidden');
    $('stickyPlayerBar').classList.remove('hidden');
    $('musicStandTopBtn')?.classList.remove('hidden');
    $('toggleImportBtn')?.classList.remove('hidden');
    document.body.classList.add('has-sticky-player');
    $('printTopBtn').disabled = false;
    renderActiveTierView();
  } else {
    rebuildArrangementsAndRender();
  }

  if (record.isSharedLink) {
    setAutosaveStatus('已载入分享谱');
  } else {
    setAutosaveStatus('已载入曲库工程');
  }
}

/* ==========================================================================
   Music Stand Focus Mode + Screen Wake Lock
   ========================================================================== */
async function acquireWakeLock() {
  if (!('wakeLock' in navigator) || !isMusicStandMode) return;
  try {
    wakeLockSentinel = await navigator.wakeLock.request('screen');
    $('standWakeBadge')?.classList.remove('hidden');
    wakeLockSentinel.addEventListener('release', () => {
      if (!isMusicStandMode) $('standWakeBadge')?.classList.add('hidden');
    });
  } catch {
    $('standWakeBadge')?.classList.add('hidden');
  }
}

async function releaseWakeLock() {
  if (wakeLockSentinel) {
    try {
      await wakeLockSentinel.release();
    } catch {
      // ignore
    }
    wakeLockSentinel = null;
  }
  $('standWakeBadge')?.classList.add('hidden');
}

function setMusicStandMode(enabled) {
  isMusicStandMode = Boolean(enabled);
  document.body.classList.toggle('music-stand-mode', isMusicStandMode);
  $('stickyStandBtn')?.classList.toggle('is-active', isMusicStandMode);
  if (isMusicStandMode) {
    acquireWakeLock();
  } else {
    releaseWakeLock();
  }
  // Re-layout TAB cleanly for full-bleed viewport width
  requestAnimationFrame(() => {
    const arr = getActiveArrangement();
    if (arr) {
      tabRenderer.render(arr);
      tabRenderer.updatePlayhead(playback.getCurrentTime(), playback.isPlaying);
    }
  });
}

async function handleUploadedFile(file) {
  if (!file || state.isBusy) return;
  showError('');
  playback.stop();

  try {
    setProgress(5, '正在读取文件并分离音频...');
    const extracted = await extractAudioFromFile(file, (p, stage) => {
      setProgress(p * 0.25, stage);
    });
    loadAudioIntoMediaDeck({
      audioBuffer: extracted.audioBuffer,
      title: extracted.fileName,
      isVideo: extracted.isVideo,
      mediaUrl: extracted.mediaUrl,
      suggestedBpm: null,
    });
    await runTranscriptionPipeline();
  } catch (err) {
    console.error(err);
    showError(err?.message || '文件解码失败');
    setProgress(0, '', false);
  }
}

async function handleDemoTrack(demoId) {
  if (state.isBusy) return;
  showError('');
  playback.stop();
  applyPreset('solo');

  try {
    setProgress(8, '正在生成内置演示吉他音频...');
    let cached = demoAudioCache.get(demoId);
    if (!cached) {
      cached = await generateDemoAudioBuffer(demoId);
      demoAudioCache.set(demoId, cached);
    }
    const { audioBuffer, demo } = cached;
    loadAudioIntoMediaDeck({
      audioBuffer,
      title: demo.title,
      isVideo: false,
      mediaUrl: null,
      tone: demo.tone,
      suggestedBpm: demo.bpm,
    });
    await runTranscriptionPipeline();
  } catch (err) {
    console.error(err);
    showError(err?.message || '生成演示音频失败');
    setProgress(0, '', false);
  }
}

function getOrEncodeWav() {
  if (!state.audioBuffer) return null;
  if (!state.wavBlob) {
    state.wavBlob = encodeWavBlob(state.audioBuffer);
  }
  return state.wavBlob;
}

function bindEvents() {
  const dropzone = $('dropzone');
  const fileInput = $('fileInput');

  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });
  fileInput.addEventListener('change', () => {
    if (fileInput.files && fileInput.files[0]) {
      handleUploadedFile(fileInput.files[0]);
      fileInput.value = '';
    }
  });

  ['dragenter', 'dragover'].forEach((evt) => {
    dropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropzone.classList.add('is-dragover');
    });
  });
  ['dragleave', 'drop'].forEach((evt) => {
    dropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropzone.classList.remove('is-dragover');
    });
  });
  dropzone.addEventListener('drop', (e) => {
    const f = e.dataTransfer?.files?.[0];
    if (f) handleUploadedFile(f);
  });

  // Preprocessing presets
  $('presetGroup').querySelectorAll('.preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => applyPreset(btn.dataset.preset));
  });

  $('reanalyzeBtn').addEventListener('click', () => {
    state.bpmOverride = null;
    runTranscriptionPipeline();
  });

  $('sensitivityRange').addEventListener('input', updateSensitivityLabel);

  $('transcribeRangeBtn').addEventListener('click', () => {
    if (state.selectionStart == null || state.selectionEnd == null) return;
    state.bpmOverride = null;
    runTranscriptionPipeline({
      range: { startSec: state.selectionStart, endSec: state.selectionEnd },
    });
  });

  $('transcribeFullBtn').addEventListener('click', () => {
    state.bpmOverride = null;
    state.selectionStart = null;
    state.selectionEnd = null;
    playback.setLoop(null, null);
    waveformView.setLoop(null, null);
    $('clearLoopBtn').disabled = true;
    $('transcribeRangeBtn').disabled = true;
    $('loopStatusLabel').textContent = '提示：点击波形跳转，拖拽框选 A-B 区间可循环或「仅扒选区」';
    runTranscriptionPipeline({ range: null });
  });

  // Collapsible Advanced Drawer & Import Panel focus toggle
  const advBtn = $('advancedToggleBtn');
  const advDrawer = $('advancedDrawer');
  advBtn?.addEventListener('click', () => {
    const isHidden = advDrawer.classList.toggle('hidden');
    advBtn.setAttribute('aria-expanded', String(!isHidden));
    advBtn.classList.toggle('is-active', !isHidden);
  });

  const toggleImportBtn = $('toggleImportBtn');
  toggleImportBtn?.addEventListener('click', () => {
    const collapsed = $('importPanel').classList.toggle('hidden');
    const txt = $('toggleImportText');
    if (txt) txt.textContent = collapsed ? '展开导入区' : '收起导入区';
  });

  // Tier switcher (main + sticky bottom bar)
  $('tierSegmented').querySelectorAll('.tier-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchActiveTier(btn.dataset.tier));
  });
  $('stickyTierGroup').querySelectorAll('.sticky-pill-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchActiveTier(btn.dataset.stickyTier));
  });

  // Playback controls (sticky frosted bar + waveform quick audition)
  const togglePlayPause = () => {
    if (playback.isPlaying) playback.pause();
    else playback.play();
  };
  $('playPauseBtn')?.addEventListener('click', togglePlayPause);
  $('stickyPlayBtn').addEventListener('click', togglePlayPause);
  $('stopBtn')?.addEventListener('click', () => playback.stop());
  $('stickyStopBtn').addEventListener('click', () => playback.stop());

  $('quickPlayOrigBtn').addEventListener('click', () => {
    if (!state.audioBuffer) return;
    if (playback.isPlaying && playback.mode === 'original') {
      playback.pause();
    } else {
      syncPlayModeUI('original');
      playback.play(state.selectionStart != null ? state.selectionStart : playback.getCurrentTime());
    }
  });

  $('playModeSelect')?.addEventListener('change', (e) => syncPlayModeUI(e.target.value));
  $('stickyModeGroup').querySelectorAll('.sticky-pill-btn').forEach((btn) => {
    btn.addEventListener('click', () => syncPlayModeUI(btn.dataset.stickyMode));
  });

  $('stickyScrubber').addEventListener('click', (e) => {
    const total = getTrackDuration();
    if (!total) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const t = frac * total;
    playback.seek(t);
    waveformView.setCurrentTime(t);
    tabRenderer.updatePlayhead(t, playback.isPlaying);
    fretboardView.updateAtTime(t, playback.isPlaying);
    updateTimeReadout(t);
  });

  // Mobile quick speed cycler (0.5x -> 0.75x -> 1.0x -> 1.25x)
  const SPEED_STEPS = [0.5, 0.75, 1, 1.25];
  $('stickySpeedBtn')?.addEventListener('click', () => {
    const cur = parseFloat($('speedSelect').value) || 1;
    const idx = SPEED_STEPS.indexOf(cur);
    const next = SPEED_STEPS[(idx + 1) % SPEED_STEPS.length];
    $('speedSelect').value = String(next);
    playback.setPlaybackRate(next);
    $('stickySpeedBtn').textContent = `${next}x`;
  });

  // Music Stand Focus Mode toggles
  $('musicStandTopBtn')?.addEventListener('click', () => setMusicStandMode(!isMusicStandMode));
  $('stickyStandBtn')?.addEventListener('click', () => setMusicStandMode(!isMusicStandMode));
  $('exitMusicStandBtn')?.addEventListener('click', () => setMusicStandMode(false));
  $('standToggleFbBtn')?.addEventListener('click', () => {
    const nextCollapsed = !fretboardView.isCollapsed;
    fretboardView.setCollapsed(nextCollapsed);
    $('standToggleFbBtn').textContent = nextCollapsed ? '展开指板' : '折叠指板';
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && isMusicStandMode) {
      acquireWakeLock();
    }
  });

  // Waveform touch-friendly A/B pin buttons
  $('pinLoopABtn')?.addEventListener('click', () => {
    waveformView.setLoopEndpoint('a', playback.getCurrentTime());
  });
  $('pinLoopBBtn')?.addEventListener('click', () => {
    waveformView.setLoopEndpoint('b', playback.getCurrentTime());
  });

  // Open Local Song Library Drawer
  $('openLibraryBtn')?.addEventListener('click', () => libraryDrawer?.open());

  $('stickyVolume').addEventListener('input', (e) => {
    playback.setVolume(Number(e.target.value) / 100);
  });

  // TAB Sheet Theme (Paper-White default vs Dark) & Zoom
  $('sheetThemeBtn').addEventListener('click', () => {
    const next = tabRenderer.sheetTheme === 'light' ? 'dark' : 'light';
    tabRenderer.setSheetTheme(next);
    const btn = $('sheetThemeBtn');
    btn.innerHTML = next === 'light' ? `${SVG_ICONS.sun} 纸质亮谱` : `${SVG_ICONS.moon} 暗色谱`;
    btn.classList.toggle('is-active', next === 'light');
  });

  $('tabZoomSelect').addEventListener('change', (e) => {
    tabRenderer.setZoom(parseFloat(e.target.value));
    tabRenderer.updatePlayhead(playback.getCurrentTime(), playback.isPlaying);
  });
  $('toneSelect').addEventListener('change', (e) => playback.setTone(e.target.value));
  $('speedSelect').addEventListener('change', (e) => {
    const v = parseFloat(e.target.value) || 1;
    playback.setPlaybackRate(v);
    const spBtn = $('stickySpeedBtn');
    if (spBtn) spBtn.textContent = `${v}x`;
  });
  $('metronomeCheck').addEventListener('change', (e) => playback.setMetronome(e.target.checked));

  $('clearLoopBtn').addEventListener('click', () => {
    state.selectionStart = null;
    state.selectionEnd = null;
    playback.setLoop(null, null);
    waveformView.setLoop(null, null);
    stemMixer?.setSource(state.audioBuffer, null);
    $('clearLoopBtn').disabled = true;
    $('transcribeRangeBtn').disabled = true;
    $('loopStatusLabel').textContent = '提示：点击波形跳转，拖拽框选 A-B 区间可循环或「仅扒选区」';
  });

  // Guitar neck & rhythm params
  $('tuningSelect').addEventListener('change', (e) => {
    state.tuningId = e.target.value;
    rebuildArrangementsAndRender();
    persistCurrentProject();
  });
  $('capoSelect').addEventListener('change', (e) => {
    state.capo = Number(e.target.value) || 0;
    rebuildArrangementsAndRender();
    persistCurrentProject();
  });
  $('bpmInput').addEventListener('change', (e) => {
    const v = Number(e.target.value);
    if (v >= 40 && v <= 240) {
      state.bpmOverride = v;
      rebuildArrangementsAndRender();
      persistCurrentProject();
    }
  });
  $('timeSigSelect').addEventListener('change', (e) => {
    state.timeSignature = e.target.value;
    rebuildArrangementsAndRender();
    persistCurrentProject();
  });

  // Exports (.fretcraft.json, Share Link, WAV, ASCII, MIDI, MusicXML, PDF)
  $('exportProjectBtn')?.addEventListener('click', () => {
    if (!state.arrangements) return;
    const blob = exportProjectJsonBlob(state);
    triggerDownload(blob, `${safeFileBase(state.title)}.fretcraft.json`);
  });

  const handleCopyShareLink = async () => {
    if (!state.arrangements) return;
    try {
      const { token, truncated, totalNotes } = await encodeShareToken(state);
      const base = `${window.location.origin}${window.location.pathname}`;
      const shareUrl = `${base}#fc=${token}`;
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl);
      } else {
        window.prompt('复制以下吉他谱分享链接：', shareUrl);
      }
      const msg = truncated
        ? `已复制分享链接（谱面较长已截取前 420/${totalNotes} 音符；完整备份请用 .fretcraft.json）`
        : '已复制轻量吉他谱分享链接，打开即可直接试听看谱';
      setAutosaveStatus('已复制分享链接');
      libraryDrawer?.showToast(msg);
      const btn = $('copyShareLinkBtn');
      if (btn) {
        const orig = btn.textContent;
        btn.textContent = '已复制链接';
        setTimeout(() => {
          btn.textContent = orig;
        }, 2000);
      }
    } catch (err) {
      showError(err?.message || '生成分享链接失败');
    }
  };
  $('copyShareLinkBtn')?.addEventListener('click', handleCopyShareLink);
  const downloadWav = () => {
    const blob = getOrEncodeWav();
    if (blob) triggerDownload(blob, `${safeFileBase(state.title)}_audio.wav`);
  };
  $('downloadWavTopBtn').addEventListener('click', downloadWav);
  $('exportWavBtn').addEventListener('click', downloadWav);

  $('exportAsciiBtn').addEventListener('click', () => {
    const arr = getActiveArrangement();
    if (!arr) return;
    const text = exportAsciiTab(arr, { title: state.title });
    triggerDownload(
      new Blob([text], { type: 'text/plain;charset=utf-8' }),
      `${safeFileBase(state.title)}_${arr.tierId}.txt`
    );
  });

  $('exportMidiBtn').addEventListener('click', () => {
    const arr = getActiveArrangement();
    if (!arr) return;
    const blob = exportMidiBlob(arr, { title: `${state.title} (${arr.meta.label})` });
    triggerDownload(blob, `${safeFileBase(state.title)}_${arr.tierId}.mid`);
  });

  $('exportXmlBtn').addEventListener('click', () => {
    const arr = getActiveArrangement();
    if (!arr) return;
    const xml = exportMusicXml(arr, { title: state.title });
    triggerDownload(
      new Blob([xml], { type: 'application/vnd.recordare.musicxml+xml;charset=utf-8' }),
      `${safeFileBase(state.title)}_${arr.tierId}.musicxml`
    );
  });

  const doPrint = () => window.print();
  $('exportPrintBtn').addEventListener('click', doPrint);
  $('printTopBtn').addEventListener('click', doPrint);

  // Spacebar toggles play/pause when not typing in an input
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && state.arrangements && !['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(document.activeElement?.tagName)) {
      e.preventDefault();
      if (playback.isPlaying) playback.pause();
      else playback.play();
    }
  });

  // Re-layout SVG TAB on resize
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      const arr = getActiveArrangement();
      if (arr) {
        tabRenderer.render(arr);
        tabRenderer.updatePlayhead(playback.getCurrentTime(), playback.isPlaying);
      }
    }, 180);
  });
}

async function initModelWarmup() {
  if (!isBasicPitchRuntimeAvailable()) {
    setEngineStatus('fallback', 'TF.js 未就绪 · 使用纯 DSP 极速引擎');
    $('engineSelect').value = 'dsp';
    return;
  }
  try {
    await loadBasicPitchModel('./models/basic-pitch/model.json');
    setEngineStatus('ready', 'Basic Pitch 本地 AI 已就绪');
  } catch (err) {
    console.warn('Model warmup failed:', err);
    setEngineStatus('fallback', '本地模型加载失败 · 自动使用纯 DSP 引擎');
    $('engineSelect').value = 'dsp';
  }
}

function bootstrap() {
  playback = new PlaybackController();
  playback.onTick = (t) => {
    waveformView.setCurrentTime(t);
    tabRenderer.updatePlayhead(t, playback.isPlaying);
    fretboardView.updateAtTime(t, playback.isPlaying);
    updateTimeReadout(t);
  };
  playback.onStateChange = (playing) => {
    const mainBtn = $('playPauseBtn');
    if (mainBtn) mainBtn.innerHTML = playing ? `${SVG_ICONS.pause} 暂停` : `${SVG_ICONS.play} 试听播放`;
    $('stickyPlayBtn').innerHTML = playing ? `${SVG_ICONS.pause} 暂停试听` : `${SVG_ICONS.play} 一键试听`;
    $('quickPlayOrigBtn').innerHTML =
      playing && playback.mode === 'original' ? `${SVG_ICONS.pause} 暂停原音` : `${SVG_ICONS.play} 试听原音`;
  };
  playback.onPreviewStateChange = (demoId) => {
    updateDemoPreviewButtons(demoId);
  };
  playback.onSamplesStatus = (toneId, ready) => {
    const badge = $('sampleStatusBadge');
    if (ready && badge) {
      badge.classList.remove('hidden');
      badge.innerHTML = `${SVG_ICONS.music} 真实${toneId === 'nylon' ? '尼龙' : toneId === 'electric' ? '电吉他' : '木吉他'}采样已加载`;
    }
  };

  waveformView = new WaveformView($('waveformCanvas'), {
    onSeek: (t) => {
      playback.seek(t);
      tabRenderer.updatePlayhead(t, playback.isPlaying);
      fretboardView.updateAtTime(t, playback.isPlaying);
      updateTimeReadout(t);
    },
    onLoopChange: (start, end) => {
      playback.setLoop(start, end);
      const hasLoop = start != null && end != null;
      state.selectionStart = hasLoop ? start : null;
      state.selectionEnd = hasLoop ? end : null;
      stemMixer?.setSource(state.audioBuffer, hasLoop ? { startSec: start, endSec: end } : null);
      $('clearLoopBtn').disabled = !hasLoop;
      $('transcribeRangeBtn').disabled = !hasLoop || state.isBusy;
      $('loopStatusLabel').textContent = hasLoop
        ? `已框选 ${formatTime(start)} → ${formatTime(end)}（可点击「仅扒当前选区」或展开 4 轨音轨分离）`
        : '提示：点击波形跳转，拖拽框选 A-B 区间可循环或「仅扒选区」';
    },
  });

  // Initialize Local Song Library Slide-Over Drawer
  libraryDrawer = new LibraryDrawer($('libraryDrawerRoot'), {
    onCountChange: (count) => {
      const badge = $('libraryCountBadge');
      if (badge) badge.textContent = String(count);
    },
    onOpenProject: async (id) => {
      const record = await getProjectById(id);
      if (record) await loadProjectIntoWorkbench(record);
    },
    onSaveCurrent: () => persistCurrentProject({ immediate: true, toastInDrawer: true }),
    onImportJson: async (file) => {
      try {
        const text = await file.text();
        const parsed = parseProjectJson(text);
        await loadProjectIntoWorkbench(parsed);
        await persistCurrentProject({ immediate: true, toastInDrawer: true });
        libraryDrawer.close();
      } catch (err) {
        showError(err?.message || '导入工程文件失败');
      }
    },
    onExportJson: async (id) => {
      const rec = await getProjectById(id);
      if (!rec) return;
      const blob = exportProjectJsonBlob(rec);
      triggerDownload(blob, `${safeFileBase(rec.title)}.fretcraft.json`);
    },
    onShareLink: () => $('copyShareLinkBtn')?.click(),
    onToggleSaveAudio: (enabled) => {
      userPrefs = saveUserPrefs({ saveAudioInLibrary: enabled });
    },
    onRenameCurrent: (newTitle) => {
      state.title = newTitle;
      $('trackTitleHeading').textContent = `已加载音频：${newTitle}`;
      renderActiveTierView();
    },
  });
  libraryDrawer.setContext({
    activeProjectId: null,
    hasActiveWork: false,
    saveAudioEnabled: userPrefs.saveAudioInLibrary,
  });
  libraryDrawer.refresh();

  // Initialize Hybrid 4-Stem Separation & Mixer Console
  stemMixer = new StemMixerConsole($('stemMixerHost'), {
    onStopMainPlayback: () => playback.stop(),
    onDownloadBlob: (blob, suffix) => {
      triggerDownload(blob, `${safeFileBase(state.title)}_${suffix}`);
    },
    onRequestQuickSlice: (startSec, endSec) => {
      state.selectionStart = startSec;
      state.selectionEnd = endSec;
      playback.setLoop(startSec, endSec);
      waveformView.setLoop(startSec, endSec);
      $('clearLoopBtn').disabled = false;
      $('transcribeRangeBtn').disabled = false;
    },
    onTranscribeStem: (stemBuf, { label, rangeUsed }) => {
      state.bpmOverride = null;
      runTranscriptionPipeline({
        overrideAudioBuffer: stemBuf,
        sourceLabel: label,
        range: rangeUsed || null,
      });
    },
  });

  fretboardView = new FretboardView($('fretboardContainer'), {
    onFretPluck: (midi) => {
      playback.previewNote(midi);
    },
  });

  tabEditor = new TabEditor($('tabEditorBar'), {
    onArrangementMutated: (arr, selectedId) => {
      if (state.activeTier === 'master') {
        state.originalDifficulty = arr.difficulty;
      }
      tabRenderer.setSelectedNoteId(selectedId);
      renderActiveTierView();
      persistCurrentProject();
    },
    onPreviewNote: (midi, strIdx, fret) => {
      playback.previewNote(midi);
      if (Number.isInteger(strIdx) && Number.isInteger(fret)) {
        fretboardView.flashManualNote(strIdx, fret, midi);
      }
    },
    onDeselect: () => {
      tabRenderer.setSelectedNoteId(null);
    },
  });

  tabRenderer = new TabRenderer($('tabCanvas'), {
    onSeekMeasure: (timeSec) => {
      tabEditor.clearSelection();
      playback.seek(timeSec);
      waveformView.setCurrentTime(timeSec);
      tabRenderer.updatePlayhead(timeSec, playback.isPlaying);
      fretboardView.updateAtTime(timeSec, playback.isPlaying);
      updateTimeReadout(timeSec);
    },
    onNoteClick: (midi, timeSec, strIdx, fret, noteId) => {
      tabEditor.selectNote(noteId);
      playback.previewNote(midi);
      if (Number.isInteger(strIdx) && Number.isInteger(fret)) {
        fretboardView.flashManualNote(strIdx, fret, midi);
      }
      if (!playback.isPlaying) {
        playback.seek(timeSec);
        waveformView.setCurrentTime(timeSec);
        tabRenderer.updatePlayhead(timeSec, false);
      }
    },
  });

  renderDemoCards();
  updateSensitivityLabel();
  bindEvents();
  initModelWarmup();
  checkUrlShareHash();
}

async function checkUrlShareHash() {
  const hash = window.location.hash || '';
  if (!hash.startsWith('#fc=')) return;
  try {
    const shared = await decodeShareToken(hash.slice(4));
    await loadProjectIntoWorkbench(shared);
  } catch (err) {
    console.warn('Share hash decode error:', err);
    showError(err?.message || '分享链接解析失败');
  }
}

bootstrap();
