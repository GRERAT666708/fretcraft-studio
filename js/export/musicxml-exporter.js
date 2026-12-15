/**
 * MusicXML 4.0 Guitar Tablature Exporter (.musicxml)
 * Generates standard MusicXML with TAB clef, string tunings, <technical><string>/<fret>,
 * and <harmony> chord symbols — directly importable in Guitar Pro 7/8 & MuseScore!
 */

import { getTuning } from '../guitar/tunings.js';
import { parseChordSymbol, transposeChordSymbol } from '../transcription/chord-detector.js';

const MIDI_TO_XML_PITCH = [
  { step: 'C', alter: 0 },
  { step: 'C', alter: 1 },
  { step: 'D', alter: 0 },
  { step: 'D', alter: 1 },
  { step: 'E', alter: 0 },
  { step: 'F', alter: 0 },
  { step: 'F', alter: 1 },
  { step: 'G', alter: 0 },
  { step: 'G', alter: 1 },
  { step: 'A', alter: 0 },
  { step: 'A', alter: 1 },
  { step: 'B', alter: 0 },
];

const CHORD_KIND_MAP = {
  '': 'major',
  m: 'minor',
  '7': 'dominant',
  maj7: 'major-seventh',
  m7: 'minor-seventh',
  sus2: 'suspended-second',
  sus4: 'suspended-fourth',
  '5': 'power',
  dim: 'diminished',
  add9: 'major',
};

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function midiToPitchXml(midi) {
  const m = Math.round(midi);
  const pc = ((m % 12) + 12) % 12;
  const octave = Math.floor(m / 12) - 1;
  const info = MIDI_TO_XML_PITCH[pc];
  return `<pitch><step>${info.step}</step>${info.alter ? `<alter>${info.alter}</alter>` : ''}<octave>${octave}</octave></pitch>`;
}

function durationStepsToType(steps) {
  if (steps >= 16) return 'whole';
  if (steps >= 8) return 'half';
  if (steps >= 4) return 'quarter';
  if (steps >= 2) return 'eighth';
  return '16th';
}

function renderHarmonyXml(chordName, capo) {
  const display = capo > 0 ? transposeChordSymbol(chordName, -capo) : chordName;
  const parsed = parseChordSymbol(display);
  if (!parsed) return '';
  const rootStep = parsed.rootName[0];
  const rootAlter = parsed.rootName.includes('#') ? 1 : parsed.rootName.includes('b') ? -1 : 0;
  const kind = CHORD_KIND_MAP[parsed.suffix] || 'major';
  return `      <harmony>
        <root><root-step>${rootStep}</root-step>${rootAlter ? `<root-alter>${rootAlter}</root-alter>` : ''}</root>
        <kind text="${escapeXml(parsed.suffix)}">${kind}</kind>
      </harmony>`;
}

export function exportMusicXml(arrangement, meta = {}) {
  const title = escapeXml(meta.title || 'FretCraft Guitar Tab');
  const tierLabel = escapeXml(arrangement.meta?.label || arrangement.tierId);
  const tuning = getTuning(arrangement.tuningId);
  const capo = arrangement.capo || 0;
  const bpm = arrangement.bpm || 108;
  const [beatsStr, beatTypeStr] = (arrangement.timeSignature || '4/4').split('/');
  const beats = Number(beatsStr) || 4;
  const beatType = Number(beatTypeStr) || 4;
  const divisions = 4; // 16th-note = 1 division

  // MusicXML staff-tuning lines are numbered 1 (lowest E6) to 6 (highest E1)
  const staffTuningsXml = [...tuning.openMidis]
    .reverse()
    .map((midi, idx) => {
      const m = midi + capo;
      const pc = ((m % 12) + 12) % 12;
      const oct = Math.floor(m / 12) - 1;
      const p = MIDI_TO_XML_PITCH[pc];
      return `          <staff-tuning line="${idx + 1}">
            <tuning-step>${p.step}</tuning-step>${p.alter ? `<tuning-alter>${p.alter}</tuning-alter>` : ''}
            <tuning-octave>${oct}</tuning-octave>
          </staff-tuning>`;
    })
    .join('\n');

  const measuresXml = (arrangement.measures || [])
    .map((m, mIdx) => {
      const stepsPerMeasure = m.stepsPerMeasure || 16;
      const parts = [];

      if (mIdx === 0) {
        parts.push(`      <attributes>
        <divisions>${divisions}</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>${beats}</beats><beat-type>${beatType}</beat-type></time>
        <clef><sign>TAB</sign><line>5</line></clef>
        <staff-details>
          <staff-lines>6</staff-lines>
${staffTuningsXml}
        </staff-details>
      </attributes>
      <direction placement="above">
        <direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${bpm}</per-minute></metronome></direction-type>
        <sound tempo="${bpm}"/>
      </direction>`);
      }

      // Group notes by stepInMeasure
      const stepMap = new Map();
      for (const n of m.notes || []) {
        const st = Math.max(0, Math.min(stepsPerMeasure - 1, n.stepInMeasure || 0));
        if (!stepMap.has(st)) stepMap.set(st, []);
        stepMap.get(st).push(n);
      }

      const chordAtStep = new Map();
      for (const ch of m.chords || []) {
        chordAtStep.set(ch.step || 0, ch.name);
      }

      const activeSteps = Array.from(new Set([...stepMap.keys(), ...chordAtStep.keys()])).sort((a, b) => a - b);
      let cursor = 0;

      for (let i = 0; i < activeSteps.length; i++) {
        const st = activeSteps[i];
        if (st > cursor) {
          const restDur = st - cursor;
          parts.push(
            `      <note><rest/><duration>${restDur}</duration><type>${durationStepsToType(restDur)}</type></note>`
          );
          cursor = st;
        }

        if (chordAtStep.has(st)) {
          parts.push(renderHarmonyXml(chordAtStep.get(st), capo));
        }

        const slice = stepMap.get(st);
        if (slice && slice.length) {
          const nextStep = i + 1 < activeSteps.length ? activeSteps[i + 1] : stepsPerMeasure;
          const dur = Math.max(1, Math.min(nextStep - st, stepsPerMeasure - st));
          const type = durationStepsToType(dur);

          slice.forEach((n, nIdx) => {
            const xmlString = (n.string != null ? n.string : 0) + 1; // 1 = high E, 6 = low E
            const techExtras =
              n.technique === 'b'
                ? `<bend><bend-alter>${n.bendSemitones || 1}</bend-alter></bend>`
                : n.technique === 'h'
                ? `<hammer-on type="start">H</hammer-on>`
                : n.technique === 'p'
                ? `<pull-off type="start">P</pull-off>`
                : '';

            parts.push(`      <note>
        ${nIdx > 0 ? '<chord/>' : ''}
        ${midiToPitchXml(n.midi)}
        <duration>${dur}</duration>
        <type>${type}</type>
        <notations>
          <technical>
            <string>${xmlString}</string>
            <fret>${n.fret ?? 0}</fret>
            ${techExtras}
          </technical>
        </notations>
      </note>`);
          });
          cursor = st + dur;
        }
      }

      if (cursor < stepsPerMeasure) {
        const rem = stepsPerMeasure - cursor;
        parts.push(
          `      <note><rest/><duration>${rem}</duration><type>${durationStepsToType(rem)}</type></note>`
        );
      }

      return `    <measure number="${mIdx + 1}">\n${parts.join('\n')}\n    </measure>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="4.0">
  <work>
    <work-title>${title} (${tierLabel})</work-title>
  </work>
  <identification>
    <creator type="arranger">FretCraft Studio</creator>
  </identification>
  <part-list>
    <score-part id="P1">
      <part-name>Acoustic Guitar (${escapeXml(tuning.shortLabel)})</part-name>
    </score-part>
  </part-list>
  <part id="P1">
${measuresXml}
  </part>
</score-partwise>`;
}
