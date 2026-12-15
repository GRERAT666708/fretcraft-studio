/**
 * Standard MIDI File (SMF Format 0) Binary Exporter (.mid)
 * Zero external dependencies — encodes Tempo Meta Event, Acoustic Guitar Program Change,
 * and accurate note-on / note-off delta-time events.
 */

function encodeVarLen(value) {
  let v = Math.max(0, Math.floor(value));
  const bytes = [v & 0x7f];
  v >>= 7;
  while (v > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
    v >>= 7;
  }
  return bytes;
}

function uint32BE(val) {
  return [(val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff];
}

function uint16BE(val) {
  return [(val >>> 8) & 0xff, val & 0xff];
}

/**
 * Encode an arrangement into a valid Standard MIDI File Uint8Array
 * @param {object} arrangement
 * @param {{ title?: string }} [meta]
 * @returns {Uint8Array}
 */
export function exportMidiBytes(arrangement, meta = {}) {
  const ticksPerBeat = 480;
  const bpm = Math.max(40, Math.min(240, arrangement.bpm || 108));
  const tempoMicros = Math.round(60_000_000 / bpm);
  const secToTicks = (sec) => Math.max(0, Math.round((sec * bpm * ticksPerBeat) / 60));

  const events = [];
  const titleBytes = Array.from(new TextEncoder().encode(meta.title || 'FretCraft Guitar Tab'));
  // Track Name Meta Event
  events.push({ tick: 0, order: 0, bytes: [0xff, 0x03, ...encodeVarLen(titleBytes.length), ...titleBytes] });
  // Set Tempo Meta Event
  events.push({
    tick: 0,
    order: 1,
    bytes: [0xff, 0x51, 0x03, (tempoMicros >>> 16) & 0xff, (tempoMicros >>> 8) & 0xff, tempoMicros & 0xff],
  });
  // Program Change -> Channel 0: Acoustic Guitar (Steel = 25)
  events.push({ tick: 0, order: 2, bytes: [0xc0, 25] });

  for (const n of arrangement.notes || []) {
    const startTick = secToTicks(n.startTime || 0);
    const endTick = Math.max(startTick + 60, secToTicks((n.startTime || 0) + (n.duration || 0.35)));
    const pitch = Math.max(0, Math.min(127, Math.round(n.midi)));
    const vel = Math.max(25, Math.min(127, Math.round((n.velocity || 0.78) * 115)));

    events.push({ tick: startTick, order: 4, bytes: [0x90, pitch, vel] });
    events.push({ tick: endTick, order: 3, bytes: [0x80, pitch, 0] });
  }

  events.sort((a, b) => a.tick - b.tick || a.order - b.order);

  const trackData = [];
  let lastTick = 0;
  for (const ev of events) {
    const delta = Math.max(0, ev.tick - lastTick);
    lastTick = ev.tick;
    trackData.push(...encodeVarLen(delta), ...ev.bytes);
  }
  // End of Track Meta Event
  trackData.push(0x00, 0xff, 0x2f, 0x00);

  // Header chunk: MThd | len=6 | format=0 | tracks=1 | division=480
  const header = [
    0x4d, 0x54, 0x68, 0x64,
    ...uint32BE(6),
    ...uint16BE(0),
    ...uint16BE(1),
    ...uint16BE(ticksPerBeat),
  ];

  // Track chunk: MTrk | len | trackData
  const trackHeader = [0x4d, 0x54, 0x72, 0x6b, ...uint32BE(trackData.length)];

  return new Uint8Array([...header, ...trackHeader, ...trackData]);
}

export function exportMidiBlob(arrangement, meta = {}) {
  const bytes = exportMidiBytes(arrangement, meta);
  return new Blob([bytes], { type: 'audio/midi' });
}
