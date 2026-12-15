/**
 * Inline Interactive Tab Note Editor
 * Allows clicking any note on the TAB to:
 * - Move note to another string keeping the EXACT same pitch (同音换弦)
 * - Adjust fret +/- 1 (with live pitch update)
 * - Toggle guitar technique (无 / h / p / s / b)
 * - Delete false ghost notes
 * - Undo edits (Ctrl/Cmd+Z)
 */

import { getCandidatePositionsForMidi, midiToNoteName } from '../guitar/tunings.js';
import { analyzeDifficulty } from '../guitar/difficulty-analyzer.js';

export class TabEditor {
  constructor(toolbarEl, { onArrangementMutated, onPreviewNote, onDeselect } = {}) {
    this.el = toolbarEl;
    this.onArrangementMutated = onArrangementMutated || (() => {});
    this.onPreviewNote = onPreviewNote || (() => {});
    this.onDeselect = onDeselect || (() => {});

    this.arrangement = null;
    this.selectedNoteId = null;
    this.undoStack = []; // snapshots of arrangement.notes

    this._bindKeyboard();
    this.render();
  }

  setArrangement(arrangement, { resetUndo = false } = {}) {
    this.arrangement = arrangement;
    if (resetUndo) this.undoStack = [];
    if (this.selectedNoteId && !this._findNote(this.selectedNoteId)) {
      this.selectedNoteId = null;
    }
    this.render();
  }

  selectNote(noteId) {
    this.selectedNoteId = noteId;
    this.render();
  }

  clearSelection() {
    this.selectedNoteId = null;
    this.render();
    this.onDeselect();
  }

  _findNote(noteId) {
    if (!this.arrangement || !noteId) return null;
    return this.arrangement.notes.find((n) => n.id === noteId) || null;
  }

  _pushUndo() {
    if (!this.arrangement) return;
    const snap = this.arrangement.notes.map((n) => ({ ...n }));
    this.undoStack.push(snap);
    if (this.undoStack.length > 40) this.undoStack.shift();
  }

  _commitMutation(previewNote = null) {
    const arr = this.arrangement;
    if (!arr) return;
    arr.notes.sort((a, b) => a.startTime - b.startTime || a.string - b.string);
    // Sync measures & slices
    for (const m of arr.measures) {
      m.notes = arr.notes.filter((n) => n.measureIndex === m.index);
    }
    // Rebuild slice summaries for updated difficulty stats
    const sliceMap = new Map();
    for (const n of arr.notes) {
      const k = n.totalStep != null ? n.totalStep : Math.round(n.startTime * 28);
      if (!sliceMap.has(k)) sliceMap.set(k, []);
      sliceMap.get(k).push(n);
    }
    arr.slices = Array.from(sliceMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([key, sNotes]) => {
        const frets = sNotes.filter((x) => x.fret > 0).map((x) => x.fret);
        const minF = frets.length ? Math.min(...frets) : 0;
        const maxF = frets.length ? Math.max(...frets) : 0;
        return {
          key,
          startTime: sNotes[0].startTime,
          handPos: frets.length ? (minF + maxF) / 2 : 1.5,
          span: frets.length > 1 ? maxF - minF : 0,
          minFret: minF,
          maxFret: maxF,
          needsBarre: frets.length >= 4 && frets.filter((f) => f === minF).length >= 2,
          notes: sNotes,
        };
      });
    arr.difficulty = analyzeDifficulty({
      notes: arr.notes,
      slices: arr.slices,
      measures: arr.measures,
      bpm: arr.bpm,
    });

    if (previewNote) {
      this.onPreviewNote(previewNote.midi, previewNote.string, previewNote.fret);
    }
    this.render();
    this.onArrangementMutated(arr, this.selectedNoteId);
  }

  /**
   * Move selected note to another playable string keeping the EXACT same pitch
   * @param {-1 | 1} direction -1 = thinner/higher string (string index -), +1 = thicker/lower string (string index +)
   */
  shiftStringSamePitch(direction) {
    const note = this._findNote(this.selectedNoteId);
    if (!note || !this.arrangement) return false;

    const cands = getCandidatePositionsForMidi(note.midi, this.arrangement.openMidis, 22);
    // Avoid colliding with another note in the same slice on that string
    const usedStrings = new Set(
      this.arrangement.notes
        .filter((x) => x.id !== note.id && x.totalStep === note.totalStep)
        .map((x) => x.string)
    );
    const valid = cands
      .filter((c) => !usedStrings.has(c.string))
      .sort((a, b) => a.string - b.string);

    const curIdx = valid.findIndex((c) => c.string === note.string);
    const target = valid[curIdx + direction];
    if (!target) return false;

    this._pushUndo();
    note.string = target.string;
    note.fret = target.fret;
    this._commitMutation(note);
    return true;
  }

  /**
   * Adjust fret by delta (-1 or +1) updating MIDI pitch accordingly
   */
  adjustFret(delta) {
    const note = this._findNote(this.selectedNoteId);
    if (!note || !this.arrangement) return false;
    const nextFret = note.fret + delta;
    if (nextFret < 0 || nextFret > 22) return false;

    this._pushUndo();
    note.fret = nextFret;
    note.midi = this.arrangement.openMidis[note.string] + nextFret;
    this._commitMutation(note);
    return true;
  }

  setTechnique(tech) {
    const note = this._findNote(this.selectedNoteId);
    if (!note) return false;
    this._pushUndo();
    note.technique = tech || '';
    note.bendSemitones = tech === 'b' ? 1 : 0;
    this._commitMutation(note);
    return true;
  }

  deleteSelectedNote() {
    const note = this._findNote(this.selectedNoteId);
    if (!note || !this.arrangement) return false;
    this._pushUndo();
    this.arrangement.notes = this.arrangement.notes.filter((n) => n.id !== note.id);
    this.selectedNoteId = null;
    this._commitMutation(null);
    return true;
  }

  undo() {
    if (!this.undoStack.length || !this.arrangement) return false;
    this.arrangement.notes = this.undoStack.pop();
    if (this.selectedNoteId && !this._findNote(this.selectedNoteId)) {
      this.selectedNoteId = null;
    }
    this._commitMutation(null);
    return true;
  }

  _bindKeyboard() {
    window.addEventListener('keydown', (e) => {
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        if (this.undoStack.length) {
          e.preventDefault();
          this.undo();
        }
        return;
      }
      if (!this.selectedNoteId) return;
      if (e.key === 'Escape') {
        this.clearSelection();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        this.deleteSelectedNote();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        this.shiftStringSamePitch(-1);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        this.shiftStringSamePitch(1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        this.adjustFret(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        this.adjustFret(1);
      }
    });
  }

  render() {
    if (!this.el) return;
    const note = this._findNote(this.selectedNoteId);

    if (!note) {
      this.el.classList.add('is-idle');
      this.el.innerHTML = `
        <span class="editor-idle-hint">点击六线谱任意品位数字即可手动微调（同音换弦 / 改品 / 删错音）</span>
        ${
          this.undoStack.length
            ? `<button type="button" class="fb-btn" id="edUndoBtn"><svg class="ico ico-sm" viewBox="0 0 24 24"><polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/></svg> 撤销 (${this.undoStack.length})</button>`
            : ''
        }
      `;
      const undoBtn = this.el.querySelector('#edUndoBtn');
      if (undoBtn) undoBtn.addEventListener('click', () => this.undo());
      return;
    }

    this.el.classList.remove('is-idle');
    const cands = getCandidatePositionsForMidi(note.midi, this.arrangement.openMidis, 22);
    const used = new Set(
      this.arrangement.notes
        .filter((x) => x.id !== note.id && x.totalStep === note.totalStep)
        .map((x) => x.string)
    );
    const valid = cands.filter((c) => !used.has(c.string)).sort((a, b) => a.string - b.string);
    const curIdx = valid.findIndex((c) => c.string === note.string);
    const canUp = curIdx > 0;
    const canDown = curIdx >= 0 && curIdx < valid.length - 1;

    this.el.innerHTML = `
      <div class="editor-active-bar">
        <span class="editor-note-badge">
          已选：第 ${(note.measureIndex || 0) + 1} 小节 · ${note.string + 1}弦 ${note.fret}品 (${midiToNoteName(note.midi)})
        </span>
        <div class="editor-btn-group">
          <button type="button" class="fb-btn" id="edStrUp" ${canUp ? '' : 'disabled'} title="同音高换到更细的高音弦 (↑)">↑ 同音换高弦</button>
          <button type="button" class="fb-btn" id="edStrDown" ${canDown ? '' : 'disabled'} title="同音高换到更粗的低音弦 (↓)">↓ 同音换低弦</button>
          <button type="button" class="fb-btn" id="edFretMinus" ${note.fret <= 0 ? 'disabled' : ''} title="降半音 / 减一品 (←)">品 -1</button>
          <button type="button" class="fb-btn" id="edFretPlus" ${note.fret >= 22 ? 'disabled' : ''} title="升半音 / 加一品 (→)">品 +1</button>
          <select id="edTechSelect" class="select-ctrl" style="padding:3px 7px; font-size:11.5px;" title="修改演奏技巧">
            <option value="" ${!note.technique ? 'selected' : ''}>无技巧</option>
            <option value="h" ${note.technique === 'h' ? 'selected' : ''}>h 击弦</option>
            <option value="p" ${note.technique === 'p' ? 'selected' : ''}>p 勾弦</option>
            <option value="s" ${note.technique === 's' ? 'selected' : ''}>s 滑音</option>
            <option value="b" ${note.technique === 'b' ? 'selected' : ''}>b 推弦</option>
          </select>
          <button type="button" class="fb-btn danger" id="edDelete" title="删除此错音 (Delete)"><svg class="ico ico-sm" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg> 删除错音</button>
          ${this.undoStack.length ? `<button type="button" class="fb-btn" id="edUndoBtn"><svg class="ico ico-sm" viewBox="0 0 24 24"><polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/></svg> 撤销 (${this.undoStack.length})</button>` : ''}
          <button type="button" class="fb-btn" id="edClose">完成</button>
        </div>
      </div>
    `;

    this.el.querySelector('#edStrUp')?.addEventListener('click', () => this.shiftStringSamePitch(-1));
    this.el.querySelector('#edStrDown')?.addEventListener('click', () => this.shiftStringSamePitch(1));
    this.el.querySelector('#edFretMinus')?.addEventListener('click', () => this.adjustFret(-1));
    this.el.querySelector('#edFretPlus')?.addEventListener('click', () => this.adjustFret(1));
    this.el.querySelector('#edTechSelect')?.addEventListener('change', (e) => this.setTechnique(e.target.value));
    this.el.querySelector('#edDelete')?.addEventListener('click', () => this.deleteSelectedNote());
    this.el.querySelector('#edUndoBtn')?.addEventListener('click', () => this.undo());
    this.el.querySelector('#edClose')?.addEventListener('click', () => this.clearSelection());
  }
}
