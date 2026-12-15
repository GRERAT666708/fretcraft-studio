/**
 * Pure-JS QuickTime (.mov) & ISO-BMFF (.mp4 / .m4v / .m4a) Audio Demuxer
 * Solves Chrome/Edge/Firefox/Safari AudioContext.decodeAudioData() failures on QuickTime .mov files
 * (e.g. iPhone HEVC+AAC .mov with moov-at-end, macOS QuickTime/Screen Recording lpcm/sowt/twos .mov).
 *
 * Supports:
 *  - AAC (`mp4a`, including QuickTime v1 `wave -> esds` nesting) -> wraps raw frames into ADTS AAC stream
 *  - Uncompressed QuickTime PCM (`lpcm` v2, `sowt`, `twos`, `in24`, `in32`, `fl32`, `raw `) -> direct Float32 PCM
 *  - MP3 (`.mp3` / `mp4a` MPEG-1 audio) -> raw concatenated MP3 frames
 */

const AAC_SAMPLE_RATES = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
];

function readFourCC(view, offset) {
  return (
    String.fromCharCode(view.getUint8(offset)) +
    String.fromCharCode(view.getUint8(offset + 1)) +
    String.fromCharCode(view.getUint8(offset + 2)) +
    String.fromCharCode(view.getUint8(offset + 3))
  );
}

function readUint64(view, offset) {
  const hi = view.getUint32(offset, false);
  const lo = view.getUint32(offset + 4, false);
  return hi * 4294967296 + lo;
}

/**
 * Iterate direct child ISO-BMFF / QuickTime boxes within [start, end)
 */
function iterBoxes(view, start, end) {
  const boxes = [];
  let pos = start;
  while (pos + 8 <= end) {
    let size = view.getUint32(pos, false);
    const type = readFourCC(view, pos + 4);
    let headerSize = 8;

    if (size === 1) {
      if (pos + 16 > end) break;
      size = readUint64(view, pos + 8);
      headerSize = 16;
    } else if (size === 0) {
      size = end - pos;
    }

    if (size < headerSize || pos + size > end + 8) break;
    const boxEnd = Math.min(end, pos + size);
    boxes.push({ type, start: pos, dataStart: pos + headerSize, end: boxEnd });
    pos = boxEnd;
  }
  return boxes;
}

function findBox(view, start, end, type) {
  return iterBoxes(view, start, end).find((b) => b.type === type) || null;
}

function findBoxRecursive(view, start, end, type, maxDepth = 3) {
  const boxes = iterBoxes(view, start, end);
  for (const b of boxes) {
    if (b.type === type) return b;
  }
  if (maxDepth <= 0) return null;
  for (const b of boxes) {
    if (b.type === 'wave' || b.type === 'mp4a' || b.type === 'stsd') {
      const inner = findBoxRecursive(view, b.dataStart, b.end, type, maxDepth - 1);
      if (inner) return inner;
    }
  }
  return null;
}

/**
 * Quick check whether buffer starts with an ISO-BMFF / QuickTime container box
 */
export function isIsoBmffBuffer(arrayBuffer) {
  if (!arrayBuffer || arrayBuffer.byteLength < 12) return false;
  const view = new DataView(arrayBuffer);
  const firstType = readFourCC(view, 4);
  return firstType === 'ftyp' || firstType === 'moov' || firstType === 'mdat' || firstType === 'wide' || firstType === 'free';
}

/**
 * Parse MPEG-4 `esds` FullBox to extract AudioSpecificConfig (objectType, freqIdx, channels)
 */
function parseEsds(view, dataStart, end) {
  let pos = dataStart + 4; // skip version(1) + flags(3)
  let objectTypeIndication = 0x40; // AAC
  let audioObjectType = 2; // AAC-LC
  let samplingFreqIndex = 4; // 44100 Hz
  let channelConfig = 2;

  function readDescriptorLen() {
    let len = 0;
    for (let i = 0; i < 4 && pos < end; i++) {
      const b = view.getUint8(pos++);
      len = (len << 7) | (b & 0x7f);
      if ((b & 0x80) === 0) break;
    }
    return len;
  }

  while (pos + 2 < end) {
    const tag = view.getUint8(pos++);
    const len = readDescriptorLen();
    if (tag === 0x03) {
      // ES_DescrTag
      if (pos + 3 > end) break;
      pos += 2; // ES_ID
      const flags = view.getUint8(pos++);
      if (flags & 0x80) pos += 2; // streamDependenceFlag
      if (flags & 0x40 && pos < end) pos += 1 + view.getUint8(pos); // URL_Flag
      if (flags & 0x20) pos += 2; // OCRstreamFlag
    } else if (tag === 0x04) {
      // DecoderConfigDescrTag
      if (pos + 13 > end) break;
      objectTypeIndication = view.getUint8(pos);
      pos += 13;
    } else if (tag === 0x05) {
      // DecSpecificInfoTag (AudioSpecificConfig)
      if (pos + 2 <= end) {
        const b0 = view.getUint8(pos);
        const b1 = view.getUint8(pos + 1);
        audioObjectType = (b0 >> 3) & 0x1f;
        samplingFreqIndex = ((b0 & 0x07) << 1) | ((b1 >> 7) & 0x01);
        channelConfig = (b1 >> 3) & 0x0f;
        // Handle HE-AAC (SBR=5, PS=29): ADTS profile header uses AAC-LC (2)
        if (audioObjectType === 5 || audioObjectType === 29) {
          audioObjectType = 2;
        }
      }
      break;
    } else {
      pos += len;
    }
  }

  return { objectTypeIndication, audioObjectType, samplingFreqIndex, channelConfig };
}

/**
 * Parse Sound Sample Description (`stsd`) for v0, v1 (with QuickTime `wave` nesting), and v2 (`lpcm`)
 */
function parseAudioStsd(view, dataStart, end) {
  if (dataStart + 16 > end) return null;
  const entryStart = dataStart + 8; // skip version/flags(4) + entryCount(4)
  const entrySize = view.getUint32(entryStart, false);
  const codec = readFourCC(view, entryStart + 4);
  const entryEnd = Math.min(end, entryStart + Math.max(28, entrySize));

  const soundStart = entryStart + 16; // after box header(8) + reserved(6) + dataRefIdx(2)
  if (soundStart + 20 > entryEnd) return null;

  const version = view.getUint16(soundStart, false);
  let channels = view.getUint16(soundStart + 8, false) || 2;
  let bitsPerSample = view.getUint16(soundStart + 10, false) || 16;
  let sampleRate = (view.getUint32(soundStart + 16, false) >>> 16) || 44100;
  let isFloat = codec === 'fl32' || codec === 'fl64';
  let isBigEndian = codec === 'twos';
  let isSigned = codec !== 'raw ';
  let childStart = soundStart + 20;

  if (version === 1) {
    childStart = soundStart + 36;
  } else if (version === 2 && soundStart + 56 <= entryEnd) {
    const sr64 = view.getFloat64(soundStart + 24, false);
    if (Number.isFinite(sr64) && sr64 >= 8000 && sr64 <= 192000) sampleRate = Math.round(sr64);
    const ch32 = view.getUint32(soundStart + 32, false);
    if (ch32 >= 1 && ch32 <= 8) channels = ch32;
    const bits32 = view.getUint32(soundStart + 40, false);
    if (bits32 >= 8 && bits32 <= 64) bitsPerSample = bits32;
    const lpcmFlags = view.getUint32(soundStart + 44, false);
    isFloat = Boolean(lpcmFlags & 1);
    isBigEndian = Boolean(lpcmFlags & 2);
    isSigned = Boolean(lpcmFlags & 4);
    childStart = soundStart + 56;
  }

  // Locate `esds` (directly under entry OR nested inside QuickTime `wave` / `mp4a` atoms)
  let esds = null;
  if (childStart + 8 <= entryEnd) {
    const foundEsds = findBoxRecursive(view, childStart, entryEnd, 'esds', 3);
    if (foundEsds) {
      esds = parseEsds(view, foundEsds.dataStart, foundEsds.end);
    }
  }

  return { codec, version, channels, bitsPerSample, sampleRate, isFloat, isBigEndian, isSigned, esds };
}

function parseStsc(view, dataStart, end) {
  const count = view.getUint32(dataStart + 4, false);
  const entries = [];
  let pos = dataStart + 8;
  for (let i = 0; i < count && pos + 12 <= end; i++) {
    entries.push({
      firstChunk: view.getUint32(pos, false),
      samplesPerChunk: view.getUint32(pos + 4, false),
      sampleDescIdx: view.getUint32(pos + 8, false),
    });
    pos += 12;
  }
  return entries;
}

function parseStsz(view, dataStart, end) {
  const fixedSize = view.getUint32(dataStart + 4, false);
  const sampleCount = view.getUint32(dataStart + 8, false);
  let sizes = null;
  if (fixedSize === 0) {
    sizes = new Uint32Array(sampleCount);
    let pos = dataStart + 12;
    for (let i = 0; i < sampleCount && pos + 4 <= end; i++) {
      sizes[i] = view.getUint32(pos, false);
      pos += 4;
    }
  }
  return { fixedSize, sampleCount, sizes };
}

function parseChunkOffsets(view, stbl) {
  const stco = findBox(view, stbl.dataStart, stbl.end, 'stco');
  if (stco) {
    const count = view.getUint32(stco.dataStart + 4, false);
    const offsets = new Float64Array(count);
    let pos = stco.dataStart + 8;
    for (let i = 0; i < count && pos + 4 <= stco.end; i++) {
      offsets[i] = view.getUint32(pos, false);
      pos += 4;
    }
    return offsets;
  }
  const co64 = findBox(view, stbl.dataStart, stbl.end, 'co64');
  if (co64) {
    const count = view.getUint32(co64.dataStart + 4, false);
    const offsets = new Float64Array(count);
    let pos = co64.dataStart + 8;
    for (let i = 0; i < count && pos + 8 <= co64.end; i++) {
      offsets[i] = readUint64(view, pos);
      pos += 8;
    }
    return offsets;
  }
  return new Float64Array(0);
}

/**
 * Find the first audio track (`hdlr` subtype === 'soun') inside `moov`
 */
function findAudioTrackInfo(view, byteLength) {
  const moov = findBox(view, 0, byteLength, 'moov');
  if (!moov) return null;

  const traks = iterBoxes(view, moov.dataStart, moov.end).filter((b) => b.type === 'trak');
  for (const trak of traks) {
    const mdia = findBox(view, trak.dataStart, trak.end, 'mdia');
    if (!mdia) continue;
    const hdlr = findBox(view, mdia.dataStart, mdia.end, 'hdlr');
    if (!hdlr || hdlr.dataStart + 12 > hdlr.end) continue;
    const handlerType = readFourCC(view, hdlr.dataStart + 8);
    if (handlerType !== 'soun') continue;

    const minf = findBox(view, mdia.dataStart, mdia.end, 'minf');
    if (!minf) continue;
    const stbl = findBox(view, minf.dataStart, minf.end, 'stbl');
    if (!stbl) continue;

    const stsdBox = findBox(view, stbl.dataStart, stbl.end, 'stsd');
    const stscBox = findBox(view, stbl.dataStart, stbl.end, 'stsc');
    const stszBox = findBox(view, stbl.dataStart, stbl.end, 'stsz');
    if (!stsdBox || !stscBox || !stszBox) continue;

    const audioMeta = parseAudioStsd(view, stsdBox.dataStart, stsdBox.end);
    if (!audioMeta) continue;

    const stsc = parseStsc(view, stscBox.dataStart, stscBox.end);
    const stsz = parseStsz(view, stszBox.dataStart, stszBox.end);
    const chunkOffsets = parseChunkOffsets(view, stbl);
    if (!chunkOffsets.length || !stsc.length) continue;

    return { audioMeta, stsc, stsz, chunkOffsets };
  }
  return null;
}

/**
 * Build ADTS-wrapped AAC ArrayBuffer from ISO-BMFF sample tables
 */
function buildAdtsAacBuffer(srcBytes, track) {
  const { audioMeta, stsc, stsz, chunkOffsets } = track;
  let profile = (audioMeta.esds?.audioObjectType || 2) - 1;
  if (profile < 0 || profile > 3) profile = 1; // AAC-LC
  let freqIdx = audioMeta.esds?.samplingFreqIndex;
  if (freqIdx == null || freqIdx > 12) {
    const found = AAC_SAMPLE_RATES.indexOf(audioMeta.sampleRate);
    freqIdx = found >= 0 ? found : 4;
  }
  const chCfg = Math.max(1, Math.min(7, audioMeta.esds?.channelConfig || audioMeta.channels || 2));

  // First pass: calculate exact total output byte size
  const sampleCount = stsz.sampleCount;
  let totalBytes = 0;
  for (let i = 0; i < sampleCount; i++) {
    const sz = stsz.sizes ? stsz.sizes[i] : stsz.fixedSize;
    if (sz > 0) totalBytes += sz + 7;
  }
  if (totalBytes <= 0) return null;

  const out = new Uint8Array(totalBytes);
  let outPos = 0;
  let sampleIdx = 0;

  for (let c = 0; c < chunkOffsets.length && sampleIdx < sampleCount; c++) {
    // Find stsc entry for 1-based chunk index (c + 1)
    let stscIdx = 0;
    while (stscIdx + 1 < stsc.length && stsc[stscIdx + 1].firstChunk <= c + 1) {
      stscIdx++;
    }
    const samplesInChunk = stsc[stscIdx].samplesPerChunk;
    let filePos = chunkOffsets[c];

    for (let s = 0; s < samplesInChunk && sampleIdx < sampleCount; s++, sampleIdx++) {
      const sz = stsz.sizes ? stsz.sizes[sampleIdx] : stsz.fixedSize;
      if (sz <= 0) continue;
      if (filePos + sz > srcBytes.byteLength) break;

      const fullLen = sz + 7;
      out[outPos] = 0xff;
      out[outPos + 1] = 0xf1;
      out[outPos + 2] = ((profile & 0x03) << 6) | ((freqIdx & 0x0f) << 2) | ((chCfg >> 2) & 0x01);
      out[outPos + 3] = ((chCfg & 0x03) << 6) | ((fullLen >> 11) & 0x03);
      out[outPos + 4] = (fullLen >> 3) & 0xff;
      out[outPos + 5] = ((fullLen & 0x07) << 5) | 0x1f;
      out[outPos + 6] = 0xfc;
      outPos += 7;

      out.set(srcBytes.subarray(filePos, filePos + sz), outPos);
      outPos += sz;
      filePos += sz;
    }
  }

  return outPos > 0 ? out.buffer.slice(0, outPos) : null;
}

/**
 * Directly decode uncompressed QuickTime PCM (`lpcm`, `sowt`, `twos`, `in24`, `in32`, `fl32`, `raw `)
 */
function decodeQuickTimePcm(view, track, audioCtx) {
  const { audioMeta, stsc, stsz, chunkOffsets } = track;
  const ch = Math.max(1, Math.min(2, audioMeta.channels || 2));
  const srcCh = Math.max(1, audioMeta.channels || 2);
  const bits = audioMeta.bitsPerSample || 16;
  const bytesPerSample = Math.max(1, Math.floor(bits / 8));
  const frameBytes = srcCh * bytesPerSample;
  const sampleRate = Math.max(8000, Math.min(192000, audioMeta.sampleRate || 44100));
  const isLE = !audioMeta.isBigEndian;

  // Compute total PCM frames across all chunks
  let totalFrames = 0;
  const chunkPlans = [];
  for (let c = 0; c < chunkOffsets.length; c++) {
    let stscIdx = 0;
    while (stscIdx + 1 < stsc.length && stsc[stscIdx + 1].firstChunk <= c + 1) {
      stscIdx++;
    }
    const count = stsc[stscIdx].samplesPerChunk;
    const offset = chunkOffsets[c];
    const availFrames = Math.floor(Math.max(0, view.byteLength - offset) / frameBytes);
    const frames = Math.min(count, availFrames);
    if (frames > 0) {
      chunkPlans.push({ offset, frames });
      totalFrames += frames;
    }
  }

  if (stsz.sampleCount > 0 && stsz.sampleCount < totalFrames) {
    totalFrames = stsz.sampleCount;
  }
  if (totalFrames <= 0) return null;

  const audioBuffer = audioCtx.createBuffer(ch, totalFrames, sampleRate);
  const outChannels = Array.from({ length: ch }, (_, idx) => audioBuffer.getChannelData(idx));

  let writeFrame = 0;
  for (const plan of chunkPlans) {
    let pos = plan.offset;
    for (let f = 0; f < plan.frames && writeFrame < totalFrames; f++, writeFrame++) {
      for (let c = 0; c < srcCh; c++) {
        let val = 0;
        if (audioMeta.isFloat && bits === 32) {
          val = view.getFloat32(pos, isLE);
        } else if (audioMeta.isFloat && bits === 64) {
          val = view.getFloat64(pos, isLE);
        } else if (bits === 16) {
          val = view.getInt16(pos, isLE) / 32768;
        } else if (bits === 24) {
          let b0 = view.getUint8(pos);
          let b1 = view.getUint8(pos + 1);
          let b2 = view.getUint8(pos + 2);
          let s24 = isLE ? b0 | (b1 << 8) | (b2 << 16) : (b0 << 16) | (b1 << 8) | b2;
          if (s24 & 0x800000) s24 |= ~0xffffff;
          val = s24 / 8388608;
        } else if (bits === 32) {
          val = view.getInt32(pos, isLE) / 2147483648;
        } else if (bits === 8) {
          val = audioMeta.isSigned ? view.getInt8(pos) / 128 : (view.getUint8(pos) - 128) / 128;
        }
        if (c < ch) {
          outChannels[c][writeFrame] = Math.max(-1, Math.min(1, val));
        }
        pos += bytesPerSample;
      }
    }
  }

  return audioBuffer;
}

/**
 * Demux & decode audio from a QuickTime .mov or ISO-BMFF .mp4 ArrayBuffer.
 * @returns {Promise<{ audioBuffer: AudioBuffer, codec: string } | null>}
 */
export async function demuxAndDecodeIsoBmffAudio(arrayBuffer, audioCtx) {
  if (!isIsoBmffBuffer(arrayBuffer)) return null;
  const view = new DataView(arrayBuffer);
  const track = findAudioTrackInfo(view, arrayBuffer.byteLength);
  if (!track) return null;

  const { codec, esds } = track.audioMeta;
  const pcmCodecs = new Set(['lpcm', 'sowt', 'twos', 'in24', 'in32', 'fl32', 'fl64', 'raw ']);

  if (pcmCodecs.has(codec)) {
    const audioBuffer = decodeQuickTimePcm(view, track, audioCtx);
    if (audioBuffer) return { audioBuffer, codec };
  }

  if (codec === 'mp4a') {
    const oti = esds?.objectTypeIndication ?? 0x40;
    const srcBytes = new Uint8Array(arrayBuffer);
    if (oti === 0x69 || oti === 0x6b) {
      // MPEG-1/2 MP3 inside MP4/MOV: concatenate raw frames
      const total = track.stsz.sizes
        ? track.stsz.sizes.reduce((a, b) => a + b, 0)
        : track.stsz.fixedSize * track.stsz.sampleCount;
      if (total > 0) {
        const out = new Uint8Array(total);
        let outPos = 0;
        let sIdx = 0;
        for (let c = 0; c < track.chunkOffsets.length && sIdx < track.stsz.sampleCount; c++) {
          let stscIdx = 0;
          while (stscIdx + 1 < track.stsc.length && track.stsc[stscIdx + 1].firstChunk <= c + 1) stscIdx++;
          let fPos = track.chunkOffsets[c];
          for (let s = 0; s < track.stsc[stscIdx].samplesPerChunk && sIdx < track.stsz.sampleCount; s++, sIdx++) {
            const sz = track.stsz.sizes ? track.stsz.sizes[sIdx] : track.stsz.fixedSize;
            if (fPos + sz > srcBytes.byteLength) break;
            out.set(srcBytes.subarray(fPos, fPos + sz), outPos);
            outPos += sz;
            fPos += sz;
          }
        }
        const audioBuffer = await audioCtx.decodeAudioData(out.buffer.slice(0, outPos));
        return { audioBuffer, codec: 'mp3-in-mov' };
      }
    } else {
      // Standard AAC -> wrap with ADTS headers and decode natively
      const adtsBuf = buildAdtsAacBuffer(srcBytes, track);
      if (adtsBuf) {
        const audioBuffer = await audioCtx.decodeAudioData(adtsBuf);
        return { audioBuffer, codec: 'aac-adts' };
      }
    }
  }

  return null;
}
