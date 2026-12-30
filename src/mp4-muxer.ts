/** Pure-TypeScript ISO-BMFF remuxer: combines split DASH video and audio MP4 tracks into a fast-start MP4. */

const MOVIE_TIMESCALE = 1000;
const DEFAULT_VIDEO_MATRIX = new Uint8Array([
  0x00, 0x01, 0x00, 0x00, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0x00, 0x01, 0x00, 0x00, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0x40, 0x00, 0x00, 0x00,
]);

interface Mp4Box {
  type: string;
  offset: number;
  headerSize: number;
  size: number;
  payloadStart: number;
  end: number;
}

interface ElstEntry {
  segmentDuration: number;
  mediaTime: number;
  mediaRateInteger: number;
  mediaRateFraction: number;
}

interface TrexDefaults {
  trackId: number;
  defaultSampleDuration: number;
  defaultSampleSize: number;
  defaultSampleFlags: number;
}

interface ChunkInfo {
  startTimeSec: number;
  data: Uint8Array;
  sampleCount: number;
}

interface ExtractedTrack {
  handler: "vide" | "soun";
  movieTimescale: number;
  timescale: number;
  language: number;
  tkhdWidthFixed: number;
  tkhdHeightFixed: number;
  matrix: Uint8Array;
  hdlrBox: Uint8Array;
  mediaHeaderBox: Uint8Array;
  dinfBox: Uint8Array;
  stsdBox: Uint8Array;
  codec4cc: string;
  elstEntries: ElstEntry[];
  durations: number[];
  sizes: number[];
  compositionOffsets: number[];
  hasNegativeCtts: boolean;
  syncSamples: number[];
  chunks: ChunkInfo[];
  totalDuration: number;
}

function readAscii(bytes: Uint8Array, start: number, len: number): string {
  let out = "";
  for (let i = 0; i < len; i++) {
    out += String.fromCharCode(bytes[start + i]);
  }
  return out;
}

function writeAscii(target: Uint8Array, offset: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    target[offset + i] = str.charCodeAt(i) & 0xff;
  }
}

function readU24(view: DataView, offset: number): number {
  return (
    (view.getUint8(offset) << 16) |
    (view.getUint8(offset + 1) << 8) |
    view.getUint8(offset + 2)
  );
}

function readU64AsNumber(view: DataView, offset: number): number {
  const hi = view.getUint32(offset);
  const lo = view.getUint32(offset + 4);
  return hi * 0x1_0000_0000 + lo;
}

function readI64AsNumber(view: DataView, offset: number): number {
  const hi = view.getInt32(offset);
  const lo = view.getUint32(offset + 4);
  return hi * 0x1_0000_0000 + lo;
}

function isFourCcAscii(s: string): boolean {
  if (s.length !== 4) return false;
  for (let i = 0; i < 4; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c > 0x7e) return false;
  }
  return true;
}

function listBoxes(bytes: Uint8Array, view: DataView, start: number, end: number): Mp4Box[] {
  const boxes: Mp4Box[] = [];
  let off = start;
  while (off + 8 <= end) {
    let size = view.getUint32(off);
    const type = readAscii(bytes, off + 4, 4);
    let headerSize = 8;
    if (size === 1) {
      if (off + 16 > end) {
        throw new Error(`Truncated 64-bit box header for '${type}'.`);
      }
      size = readU64AsNumber(view, off + 8);
      headerSize = 16;
    } else if (size === 0) {
      size = end - off;
    }
    if (!Number.isSafeInteger(size) || size < headerSize || off + size > end) {
      throw new Error(`Invalid ISO-BMFF box '${type}' size (${size}) at offset ${off}.`);
    }
    boxes.push({
      type,
      offset: off,
      headerSize,
      size,
      payloadStart: off + headerSize,
      end: off + size,
    });
    off += size;
  }
  return boxes;
}

function findChild(boxes: Mp4Box[], type: string): Mp4Box | undefined {
  return boxes.find((b) => b.type === type);
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.byteLength;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

function makeBox(type: string, ...payloads: Uint8Array[]): Uint8Array {
  let payloadLen = 0;
  for (const p of payloads) payloadLen += p.byteLength;
  const total = 8 + payloadLen;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, total);
  writeAscii(out, 4, type);
  let off = 8;
  for (const p of payloads) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

function makeFullBox(type: string, version: number, flags: number, body: Uint8Array): Uint8Array {
  const header = new Uint8Array(4);
  header[0] = version & 0xff;
  header[1] = (flags >>> 16) & 0xff;
  header[2] = (flags >>> 8) & 0xff;
  header[3] = flags & 0xff;
  return makeBox(type, header, body);
}

function defaultDinfBox(): Uint8Array {
  const urlBox = makeFullBox("url ", 0, 1, new Uint8Array(0));
  const drefPayload = new Uint8Array(4 + urlBox.byteLength);
  new DataView(drefPayload.buffer).setUint32(0, 1);
  drefPayload.set(urlBox, 4);
  return makeBox("dinf", makeFullBox("dref", 0, 0, drefPayload));
}

function defaultVmhdBox(): Uint8Array {
  return makeFullBox("vmhd", 0, 1, new Uint8Array(8));
}

function defaultSmhdBox(): Uint8Array {
  return makeFullBox("smhd", 0, 0, new Uint8Array(4));
}

function parseTrexDefaults(bytes: Uint8Array, view: DataView, moovChildren: Mp4Box[]): Map<number, TrexDefaults> {
  const map = new Map<number, TrexDefaults>();
  const mvex = findChild(moovChildren, "mvex");
  if (!mvex) return map;
  for (const box of listBoxes(bytes, view, mvex.payloadStart, mvex.end)) {
    if (box.type !== "trex" || box.end - box.payloadStart < 24) continue;
    const trackId = view.getUint32(box.payloadStart + 4);
    map.set(trackId, {
      trackId,
      defaultSampleDuration: view.getUint32(box.payloadStart + 12),
      defaultSampleSize: view.getUint32(box.payloadStart + 16),
      defaultSampleFlags: view.getUint32(box.payloadStart + 20),
    });
  }
  return map;
}

function parseElst(view: DataView, box: Mp4Box): ElstEntry[] {
  const p = box.payloadStart;
  if (box.end - p < 8) return [];
  const version = view.getUint8(p);
  const count = view.getUint32(p + 4);
  const entries: ElstEntry[] = [];
  let off = p + 8;
  for (let i = 0; i < count; i++) {
    if (version === 1) {
      if (off + 20 > box.end) break;
      entries.push({
        segmentDuration: readU64AsNumber(view, off),
        mediaTime: readI64AsNumber(view, off + 8),
        mediaRateInteger: view.getInt16(off + 16),
        mediaRateFraction: view.getInt16(off + 18),
      });
      off += 20;
    } else {
      if (off + 12 > box.end) break;
      entries.push({
        segmentDuration: view.getUint32(off),
        mediaTime: view.getInt32(off + 4),
        mediaRateInteger: view.getInt16(off + 8),
        mediaRateFraction: view.getInt16(off + 10),
      });
      off += 12;
    }
  }
  return entries;
}

function parseNonFragmentedSamples(
  bytes: Uint8Array,
  view: DataView,
  stblChildren: Mp4Box[],
  timescale: number,
  isVideo: boolean,
): {
  durations: number[];
  sizes: number[];
  compositionOffsets: number[];
  hasNegativeCtts: boolean;
  syncSamples: number[];
  chunks: ChunkInfo[];
  totalDuration: number;
} {
  const sttsBox = findChild(stblChildren, "stts");
  const stscBox = findChild(stblChildren, "stsc");
  const stszBox = findChild(stblChildren, "stsz");
  const stcoBox = findChild(stblChildren, "stco");
  const co64Box = findChild(stblChildren, "co64");
  if (!sttsBox || !stscBox || !stszBox || (!stcoBox && !co64Box)) {
    throw new Error("Non-fragmented MP4 track is missing required sample tables.");
  }

  // stsz
  const stszP = stszBox.payloadStart;
  if (stszBox.end - stszP < 12) throw new Error("Truncated stsz box.");
  const fixedSize = view.getUint32(stszP + 4);
  const sampleCount = view.getUint32(stszP + 8);
  const sizes: number[] = [];
  if (fixedSize > 0) {
    for (let i = 0; i < sampleCount; i++) sizes.push(fixedSize);
  } else {
    if (stszP + 12 + sampleCount * 4 > stszBox.end) throw new Error("Truncated stsz entries.");
    for (let i = 0; i < sampleCount; i++) sizes.push(view.getUint32(stszP + 12 + i * 4));
  }

  // stts
  const sttsP = sttsBox.payloadStart;
  if (sttsBox.end - sttsP < 8) throw new Error("Truncated stts box.");
  const sttsCount = view.getUint32(sttsP + 4);
  const durations: number[] = [];
  let off = sttsP + 8;
  for (let i = 0; i < sttsCount; i++) {
    if (off + 8 > sttsBox.end) throw new Error("Truncated stts entries.");
    const runCount = view.getUint32(off);
    const delta = view.getUint32(off + 4);
    for (let j = 0; j < runCount && durations.length < sampleCount; j++) {
      durations.push(delta);
    }
    off += 8;
  }
  while (durations.length < sampleCount) {
    durations.push(durations[durations.length - 1] ?? 0);
  }

  // ctts (optional)
  const compositionOffsets: number[] = [];
  let hasNegativeCtts = false;
  const cttsBox = isVideo ? findChild(stblChildren, "ctts") : undefined;
  if (cttsBox && cttsBox.end - cttsBox.payloadStart >= 8) {
    const version = view.getUint8(cttsBox.payloadStart);
    const count = view.getUint32(cttsBox.payloadStart + 4);
    let cOff = cttsBox.payloadStart + 8;
    for (let i = 0; i < count; i++) {
      if (cOff + 8 > cttsBox.end) break;
      const runCount = view.getUint32(cOff);
      const val = version === 1 ? view.getInt32(cOff + 4) : view.getUint32(cOff + 4);
      if (val < 0) hasNegativeCtts = true;
      for (let j = 0; j < runCount && compositionOffsets.length < sampleCount; j++) {
        compositionOffsets.push(val);
      }
      cOff += 8;
    }
  }
  while (compositionOffsets.length < sampleCount) compositionOffsets.push(0);

  // stss (optional)
  const syncSamples: number[] = [];
  if (isVideo) {
    const stssBox = findChild(stblChildren, "stss");
    if (stssBox && stssBox.end - stssBox.payloadStart >= 8) {
      const count = view.getUint32(stssBox.payloadStart + 4);
      let sOff = stssBox.payloadStart + 8;
      for (let i = 0; i < count; i++) {
        if (sOff + 4 > stssBox.end) break;
        syncSamples.push(view.getUint32(sOff));
        sOff += 4;
      }
    }
  }

  // stco / co64
  const chunkOffsets: number[] = [];
  if (stcoBox) {
    const p = stcoBox.payloadStart;
    if (stcoBox.end - p < 8) throw new Error("Truncated stco box.");
    const count = view.getUint32(p + 4);
    if (p + 8 + count * 4 > stcoBox.end) throw new Error("Truncated stco entries.");
    for (let i = 0; i < count; i++) chunkOffsets.push(view.getUint32(p + 8 + i * 4));
  } else if (co64Box) {
    const p = co64Box.payloadStart;
    if (co64Box.end - p < 8) throw new Error("Truncated co64 box.");
    const count = view.getUint32(p + 4);
    if (p + 8 + count * 8 > co64Box.end) throw new Error("Truncated co64 entries.");
    for (let i = 0; i < count; i++) chunkOffsets.push(readU64AsNumber(view, p + 8 + i * 8));
  }

  // stsc
  const stscP = stscBox.payloadStart;
  if (stscBox.end - stscP < 8) throw new Error("Truncated stsc box.");
  const stscCount = view.getUint32(stscP + 4);
  const stscEntries: Array<{ firstChunk: number; samplesPerChunk: number }> = [];
  for (let i = 0; i < stscCount; i++) {
    const eOff = stscP + 8 + i * 12;
    if (eOff + 12 > stscBox.end) throw new Error("Truncated stsc entries.");
    stscEntries.push({
      firstChunk: view.getUint32(eOff),
      samplesPerChunk: view.getUint32(eOff + 4),
    });
  }

  const chunks: ChunkInfo[] = [];
  let sampleIdx = 0;
  let decodeTime = 0;
  let stscIdx = 0;

  for (let c = 0; c < chunkOffsets.length && sampleIdx < sampleCount; c++) {
    const chunkNumber1 = c + 1;
    while (stscIdx + 1 < stscEntries.length && chunkNumber1 >= stscEntries[stscIdx + 1].firstChunk) {
      stscIdx++;
    }
    const countInChunk = Math.min(stscEntries[stscIdx]?.samplesPerChunk ?? 0, sampleCount - sampleIdx);
    if (countInChunk <= 0) continue;

    let chunkLen = 0;
    const startDecode = decodeTime;
    for (let s = 0; s < countInChunk; s++) {
      chunkLen += sizes[sampleIdx + s];
      decodeTime += durations[sampleIdx + s];
    }

    const startOffset = chunkOffsets[c];
    if (startOffset < 0 || startOffset + chunkLen > bytes.byteLength) {
      throw new Error(`Sample chunk out of bounds (${startOffset}+${chunkLen} > ${bytes.byteLength}).`);
    }

    chunks.push({
      startTimeSec: startDecode / timescale,
      data: bytes.subarray(startOffset, startOffset + chunkLen),
      sampleCount: countInChunk,
    });
    sampleIdx += countInChunk;
  }

  return {
    durations,
    sizes,
    compositionOffsets,
    hasNegativeCtts,
    syncSamples,
    chunks,
    totalDuration: decodeTime,
  };
}

function parseFragmentedSamples(
  bytes: Uint8Array,
  view: DataView,
  moofs: Mp4Box[],
  trackId: number,
  trex: TrexDefaults | undefined,
  timescale: number,
  isVideo: boolean,
): {
  durations: number[];
  sizes: number[];
  compositionOffsets: number[];
  hasNegativeCtts: boolean;
  syncSamples: number[];
  chunks: ChunkInfo[];
  totalDuration: number;
} {
  const durations: number[] = [];
  const sizes: number[] = [];
  const compositionOffsets: number[] = [];
  let hasNegativeCtts = false;
  const syncSamples: number[] = [];
  const chunks: ChunkInfo[] = [];

  let cumulativeDecodeTime = 0;
  let globalSampleNumber = 0;

  for (const moof of moofs) {
    const moofChildren = listBoxes(bytes, view, moof.payloadStart, moof.end);
    const trafs = moofChildren.filter((b) => b.type === "traf");
    if (trafs.length === 0) continue;

    for (const traf of trafs) {
      const trafChildren = listBoxes(bytes, view, traf.payloadStart, traf.end);
      const tfhd = findChild(trafChildren, "tfhd");
      if (!tfhd || tfhd.end - tfhd.payloadStart < 8) continue;

      const tfhdFlags = readU24(view, tfhd.payloadStart + 1);
      const tfhdTrackId = view.getUint32(tfhd.payloadStart + 4);
      if (trafs.length > 1 && tfhdTrackId !== trackId) continue;

      let p = tfhd.payloadStart + 8;
      let baseDataOffset: number | undefined;
      if (tfhdFlags & 0x000001) {
        if (p + 8 > tfhd.end) throw new Error("Truncated tfhd base_data_offset.");
        baseDataOffset = readU64AsNumber(view, p);
        p += 8;
      }
      if (tfhdFlags & 0x000002) {
        if (p + 4 > tfhd.end) throw new Error("Truncated tfhd sample_description_index.");
        p += 4;
      }
      let defaultDuration = trex?.defaultSampleDuration ?? 0;
      if (tfhdFlags & 0x000008) {
        if (p + 4 > tfhd.end) throw new Error("Truncated tfhd default_sample_duration.");
        defaultDuration = view.getUint32(p);
        p += 4;
      }
      let defaultSize = trex?.defaultSampleSize ?? 0;
      if (tfhdFlags & 0x000010) {
        if (p + 4 > tfhd.end) throw new Error("Truncated tfhd default_sample_size.");
        defaultSize = view.getUint32(p);
        p += 4;
      }
      let defaultFlags = trex?.defaultSampleFlags ?? 0;
      if (tfhdFlags & 0x000020) {
        if (p + 4 > tfhd.end) throw new Error("Truncated tfhd default_sample_flags.");
        defaultFlags = view.getUint32(p);
      }

      // Per ISO 14496-12, anchor to explicit base_data_offset or moof offset.
      const implicitAnchor = baseDataOffset ?? moof.offset;

      const tfdt = findChild(trafChildren, "tfdt");
      let decodeTime = cumulativeDecodeTime;
      if (tfdt && tfdt.end - tfdt.payloadStart >= 8) {
        const v = view.getUint8(tfdt.payloadStart);
        decodeTime =
          v === 1
            ? readU64AsNumber(view, tfdt.payloadStart + 4)
            : view.getUint32(tfdt.payloadStart + 4);
      }

      let cursorOffset = implicitAnchor;
      const truns = trafChildren.filter((b) => b.type === "trun");
      for (const trun of truns) {
        const tp = trun.payloadStart;
        if (trun.end - tp < 8) throw new Error("Truncated trun header.");
        const trunVersion = view.getUint8(tp);
        const trunFlags = readU24(view, tp + 1);
        const sampleCount = view.getUint32(tp + 4);

        let cur = tp + 8;
        let dataStart = cursorOffset;
        if (trunFlags & 0x000001) {
          if (cur + 4 > trun.end) throw new Error("Truncated trun data_offset.");
          dataStart = implicitAnchor + view.getInt32(cur);
          cur += 4;
        }
        let firstSampleFlags: number | undefined;
        if (trunFlags & 0x000004) {
          if (cur + 4 > trun.end) throw new Error("Truncated trun first_sample_flags.");
          firstSampleFlags = view.getUint32(cur);
          cur += 4;
        }

        const chunkStartTime = decodeTime;
        let chunkLen = 0;

        for (let i = 0; i < sampleCount; i++) {
          let dur = defaultDuration;
          if (trunFlags & 0x000100) {
            if (cur + 4 > trun.end) throw new Error("Truncated trun sample_duration.");
            dur = view.getUint32(cur);
            cur += 4;
          }

          let sz = defaultSize;
          if (trunFlags & 0x000200) {
            if (cur + 4 > trun.end) throw new Error("Truncated trun sample_size.");
            sz = view.getUint32(cur);
            cur += 4;
          }

          let flags = i === 0 && firstSampleFlags !== undefined ? firstSampleFlags : defaultFlags;
          if (trunFlags & 0x000400) {
            if (cur + 4 > trun.end) throw new Error("Truncated trun sample_flags.");
            flags = view.getUint32(cur);
            cur += 4;
          }

          let cto = 0;
          if (trunFlags & 0x000800) {
            if (cur + 4 > trun.end) throw new Error("Truncated trun sample_composition_time_offset.");
            cto = trunVersion === 1 ? view.getInt32(cur) : view.getUint32(cur);
            if (cto < 0) hasNegativeCtts = true;
            cur += 4;
          }

          globalSampleNumber++;
          durations.push(dur);
          sizes.push(sz);
          compositionOffsets.push(cto);
          if (isVideo && (flags & 0x00010000) === 0) {
            syncSamples.push(globalSampleNumber);
          }

          decodeTime += dur;
          chunkLen += sz;
        }

        if (sampleCount > 0) {
          if (dataStart < 0 || dataStart + chunkLen > bytes.byteLength) {
            throw new Error(
              `Fragment chunk out of bounds (${dataStart}+${chunkLen} > ${bytes.byteLength}).`,
            );
          }
          chunks.push({
            startTimeSec: chunkStartTime / timescale,
            data: bytes.subarray(dataStart, dataStart + chunkLen),
            sampleCount,
          });
        }
        cursorOffset = dataStart + chunkLen;
      }

      cumulativeDecodeTime = decodeTime;
    }
  }

  return {
    durations,
    sizes,
    compositionOffsets,
    hasNegativeCtts,
    syncSamples,
    chunks,
    totalDuration: durations.reduce((acc, d) => acc + d, 0),
  };
}

function extractTrack(bytes: Uint8Array, expectedHandler: "vide" | "soun"): ExtractedTrack {
  if (bytes.byteLength < 16) {
    throw new Error(`MP4 stream too small (${bytes.byteLength} bytes).`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const topBoxes = listBoxes(bytes, view, 0, bytes.byteLength);
  const moov = findChild(topBoxes, "moov");
  if (!moov) {
    throw new Error(`Missing 'moov' box in ${expectedHandler} stream.`);
  }

  const moovChildren = listBoxes(bytes, view, moov.payloadStart, moov.end);
  const mvhd = findChild(moovChildren, "mvhd");
  let movieTimescale = MOVIE_TIMESCALE;
  if (mvhd && mvhd.end - mvhd.payloadStart >= 20) {
    const v = view.getUint8(mvhd.payloadStart);
    movieTimescale =
      v === 1 && mvhd.end - mvhd.payloadStart >= 28
        ? view.getUint32(mvhd.payloadStart + 20)
        : view.getUint32(mvhd.payloadStart + 12);
  }
  if (!movieTimescale || movieTimescale <= 0) movieTimescale = MOVIE_TIMESCALE;

  const trexMap = parseTrexDefaults(bytes, view, moovChildren);
  const traks = moovChildren.filter((b) => b.type === "trak");

  let matched:
    | {
        trackId: number;
        tkhdWidthFixed: number;
        tkhdHeightFixed: number;
        matrix: Uint8Array;
        timescale: number;
        language: number;
        hdlrBox: Uint8Array;
        mediaHeaderBox: Uint8Array;
        dinfBox: Uint8Array;
        stsdBox: Uint8Array;
        codec4cc: string;
        elstEntries: ElstEntry[];
        stblChildren: Mp4Box[];
      }
    | undefined;

  for (const trak of traks) {
    const trakChildren = listBoxes(bytes, view, trak.payloadStart, trak.end);
    const mdia = findChild(trakChildren, "mdia");
    const tkhd = findChild(trakChildren, "tkhd");
    if (!mdia || !tkhd) continue;

    const mdiaChildren = listBoxes(bytes, view, mdia.payloadStart, mdia.end);
    const hdlr = findChild(mdiaChildren, "hdlr");
    if (!hdlr || hdlr.end - hdlr.payloadStart < 12) continue;
    const handler = readAscii(bytes, hdlr.payloadStart + 8, 4);
    if (handler !== expectedHandler) continue;

    const mdhd = findChild(mdiaChildren, "mdhd");
    const minf = findChild(mdiaChildren, "minf");
    if (!mdhd || !minf) continue;

    const tkhdP = tkhd.payloadStart;
    const tkhdV = view.getUint8(tkhdP);
    if (tkhdV === 1 && tkhd.end - tkhdP < 96) continue;
    if (tkhdV !== 1 && tkhd.end - tkhdP < 84) continue;
    const trackId = tkhdV === 1 ? view.getUint32(tkhdP + 20) : view.getUint32(tkhdP + 12);
    const matrixOff = tkhdV === 1 ? tkhdP + 52 : tkhdP + 40;
    const widthOff = tkhdV === 1 ? tkhdP + 88 : tkhdP + 76;
    const matrix = bytes.slice(matrixOff, matrixOff + 36);
    const tkhdWidthFixed = view.getUint32(widthOff);
    const tkhdHeightFixed = view.getUint32(widthOff + 4);

    const mdhdP = mdhd.payloadStart;
    const mdhdV = view.getUint8(mdhdP);
    if (mdhdV === 1 && mdhd.end - mdhdP < 32) continue;
    if (mdhdV !== 1 && mdhd.end - mdhdP < 24) continue;
    const timescale = mdhdV === 1 ? view.getUint32(mdhdP + 20) : view.getUint32(mdhdP + 12);
    const language = mdhdV === 1 ? view.getUint16(mdhdP + 28) : view.getUint16(mdhdP + 20);

    const minfChildren = listBoxes(bytes, view, minf.payloadStart, minf.end);
    const stbl = findChild(minfChildren, "stbl");
    if (!stbl) continue;
    const stblChildren = listBoxes(bytes, view, stbl.payloadStart, stbl.end);
    const stsd = findChild(stblChildren, "stsd");
    if (!stsd || stsd.end - stsd.payloadStart < 16) continue;
    const codec4cc = readAscii(bytes, stsd.payloadStart + 12, 4);

    const edts = findChild(trakChildren, "edts");
    let elstEntries: ElstEntry[] = [];
    if (edts) {
      const elst = findChild(listBoxes(bytes, view, edts.payloadStart, edts.end), "elst");
      if (elst) elstEntries = parseElst(view, elst);
    }

    const mediaHeaderRaw =
      expectedHandler === "vide"
        ? findChild(minfChildren, "vmhd")
        : findChild(minfChildren, "smhd");
    const dinfRaw = findChild(minfChildren, "dinf");

    matched = {
      trackId,
      tkhdWidthFixed,
      tkhdHeightFixed,
      matrix: matrix.byteLength === 36 ? matrix : DEFAULT_VIDEO_MATRIX.slice(),
      timescale,
      language,
      hdlrBox: bytes.slice(hdlr.offset, hdlr.end),
      mediaHeaderBox: mediaHeaderRaw
        ? bytes.slice(mediaHeaderRaw.offset, mediaHeaderRaw.end)
        : expectedHandler === "vide"
          ? defaultVmhdBox()
          : defaultSmhdBox(),
      dinfBox: dinfRaw ? bytes.slice(dinfRaw.offset, dinfRaw.end) : defaultDinfBox(),
      stsdBox: bytes.slice(stsd.offset, stsd.end),
      codec4cc,
      elstEntries,
      stblChildren,
    };
    break;
  }

  if (!matched) {
    throw new Error(`Track with handler '${expectedHandler}' not found.`);
  }
  if (!matched.timescale || matched.timescale <= 0) {
    throw new Error(`Invalid timescale (${matched.timescale}) for '${expectedHandler}' track.`);
  }

  const moofs = topBoxes.filter((b) => b.type === "moof");
  const isVideo = expectedHandler === "vide";
  const samples =
    moofs.length > 0
      ? parseFragmentedSamples(
          bytes,
          view,
          moofs,
          matched.trackId,
          trexMap.get(matched.trackId),
          matched.timescale,
          isVideo,
        )
      : parseNonFragmentedSamples(bytes, view, matched.stblChildren, matched.timescale, isVideo);

  if (samples.sizes.length === 0 || samples.chunks.length === 0) {
    throw new Error(`Track '${expectedHandler}' contains no media samples.`);
  }

  return {
    handler: expectedHandler,
    movieTimescale,
    timescale: matched.timescale,
    language: matched.language,
    tkhdWidthFixed: matched.tkhdWidthFixed,
    tkhdHeightFixed: matched.tkhdHeightFixed,
    matrix: matched.matrix,
    hdlrBox: matched.hdlrBox,
    mediaHeaderBox: matched.mediaHeaderBox,
    dinfBox: matched.dinfBox,
    stsdBox: matched.stsdBox,
    codec4cc: matched.codec4cc,
    elstEntries: matched.elstEntries,
    ...samples,
  };
}

function buildFtypBox(videoCodec4cc: string): Uint8Array {
  const brands = ["isom", "iso2"];
  if (isFourCcAscii(videoCodec4cc) && !brands.includes(videoCodec4cc)) {
    brands.push(videoCodec4cc);
  }
  if (!brands.includes("mp41")) {
    brands.push("mp41");
  }
  const body = new Uint8Array(8 + brands.length * 4);
  const view = new DataView(body.buffer);
  writeAscii(body, 0, "isom");
  view.setUint32(4, 0x00000200);
  brands.forEach((b, i) => writeAscii(body, 8 + i * 4, b));
  return makeBox("ftyp", body);
}

function buildMvhdBox(durationMs: number): Uint8Array {
  const body = new Uint8Array(96);
  const view = new DataView(body.buffer);
  view.setUint32(8, MOVIE_TIMESCALE);
  view.setUint32(12, Math.max(0, Math.min(0xffffffff, Math.round(durationMs))));
  view.setUint32(16, 0x00010000); // rate = 1.0
  view.setUint16(20, 0x0100); // volume = 1.0
  body.set(DEFAULT_VIDEO_MATRIX, 32);
  view.setUint32(92, 3); // next_track_ID
  return makeFullBox("mvhd", 0, 0, body);
}

function buildTkhdBox(track: ExtractedTrack, trackId: number, durationMs: number): Uint8Array {
  const body = new Uint8Array(80);
  const view = new DataView(body.buffer);
  view.setUint32(8, trackId);
  view.setUint32(16, Math.max(0, Math.min(0xffffffff, Math.round(durationMs))));
  if (track.handler === "soun") {
    view.setUint16(32, 0x0100);
  }
  body.set(track.matrix, 36);
  view.setUint32(72, track.tkhdWidthFixed);
  view.setUint32(76, track.tkhdHeightFixed);
  return makeFullBox("tkhd", 0, 3, body);
}

function buildMdhdBox(timescale: number, duration: number, language: number): Uint8Array {
  const body = new Uint8Array(20);
  const view = new DataView(body.buffer);
  view.setUint32(8, timescale);
  view.setUint32(12, Math.max(0, Math.min(0xffffffff, Math.round(duration))));
  view.setUint16(16, language);
  return makeFullBox("mdhd", 0, 0, body);
}

function rewriteElstEntries(track: ExtractedTrack): {
  entries: ElstEntry[];
  effectiveDurationMs: number;
} {
  const rawDurationMs = Math.round((track.totalDuration / track.timescale) * MOVIE_TIMESCALE);
  if (track.elstEntries.length === 0) {
    return { entries: [], effectiveDurationMs: rawDurationMs };
  }
  const rewritten: ElstEntry[] = [];
  let sumMs = 0;
  for (const e of track.elstEntries) {
    let segMs: number;
    if (e.segmentDuration === 0) {
      // fMP4 sentinel meaning "remaining duration of track".
      const trim = e.mediaTime > 0 ? e.mediaTime : 0;
      const playable = Math.max(0, track.totalDuration - trim);
      segMs = Math.round((playable / track.timescale) * MOVIE_TIMESCALE);
    } else {
      segMs = Math.round((e.segmentDuration / track.movieTimescale) * MOVIE_TIMESCALE);
    }
    if (segMs <= 0) continue;
    sumMs += segMs;
    rewritten.push({
      segmentDuration: segMs,
      mediaTime: e.mediaTime,
      mediaRateInteger: e.mediaRateInteger || 1,
      mediaRateFraction: e.mediaRateFraction,
    });
  }
  return {
    entries: rewritten,
    effectiveDurationMs: sumMs > 0 ? sumMs : rawDurationMs,
  };
}

function buildEdtsBox(entries: ElstEntry[]): Uint8Array | null {
  if (entries.length === 0) return null;
  const body = new Uint8Array(4 + entries.length * 12);
  const view = new DataView(body.buffer);
  view.setUint32(0, entries.length);
  entries.forEach((e, i) => {
    const off = 4 + i * 12;
    view.setUint32(off, Math.max(0, Math.min(0xffffffff, Math.round(e.segmentDuration))));
    view.setInt32(off + 4, e.mediaTime);
    view.setInt16(off + 8, e.mediaRateInteger);
    view.setInt16(off + 10, e.mediaRateFraction);
  });
  return makeBox("edts", makeFullBox("elst", 0, 0, body));
}

function buildSttsBox(durations: number[]): Uint8Array {
  const runs: Array<{ count: number; delta: number }> = [];
  for (const d of durations) {
    const last = runs[runs.length - 1];
    if (last && last.delta === d) last.count++;
    else runs.push({ count: 1, delta: d });
  }
  const body = new Uint8Array(4 + runs.length * 8);
  const view = new DataView(body.buffer);
  view.setUint32(0, runs.length);
  runs.forEach((r, i) => {
    const off = 4 + i * 8;
    view.setUint32(off, r.count);
    view.setUint32(off + 4, r.delta);
  });
  return makeFullBox("stts", 0, 0, body);
}

function buildCttsBox(offsets: number[], useSignedV1: boolean): Uint8Array | null {
  if (!offsets.some((o) => o !== 0)) return null;
  const runs: Array<{ count: number; val: number }> = [];
  for (const o of offsets) {
    const last = runs[runs.length - 1];
    if (last && last.val === o) last.count++;
    else runs.push({ count: 1, val: o });
  }
  const body = new Uint8Array(4 + runs.length * 8);
  const view = new DataView(body.buffer);
  view.setUint32(0, runs.length);
  runs.forEach((r, i) => {
    const off = 4 + i * 8;
    view.setUint32(off, r.count);
    if (useSignedV1) view.setInt32(off + 4, r.val);
    else view.setUint32(off + 4, r.val);
  });
  return makeFullBox("ctts", useSignedV1 ? 1 : 0, 0, body);
}

function buildStssBox(syncSamples: number[], totalSamples: number): Uint8Array | null {
  if (syncSamples.length === 0 || syncSamples.length >= totalSamples) return null;
  const body = new Uint8Array(4 + syncSamples.length * 4);
  const view = new DataView(body.buffer);
  view.setUint32(0, syncSamples.length);
  syncSamples.forEach((s, i) => view.setUint32(4 + i * 4, s));
  return makeFullBox("stss", 0, 0, body);
}

function buildStscBox(chunks: ChunkInfo[]): Uint8Array {
  const runs: Array<{ firstChunk: number; samplesPerChunk: number }> = [];
  chunks.forEach((c, idx) => {
    const last = runs[runs.length - 1];
    if (!last || last.samplesPerChunk !== c.sampleCount) {
      runs.push({ firstChunk: idx + 1, samplesPerChunk: c.sampleCount });
    }
  });
  const body = new Uint8Array(4 + runs.length * 12);
  const view = new DataView(body.buffer);
  view.setUint32(0, runs.length);
  runs.forEach((r, i) => {
    const off = 4 + i * 12;
    view.setUint32(off, r.firstChunk);
    view.setUint32(off + 4, r.samplesPerChunk);
    view.setUint32(off + 8, 1); // sample_description_index
  });
  return makeFullBox("stsc", 0, 0, body);
}

function buildStszBox(sizes: number[]): Uint8Array {
  const first = sizes[0] ?? 0;
  const uniform = first > 0 && sizes.every((s) => s === first);
  if (uniform) {
    const body = new Uint8Array(8);
    const view = new DataView(body.buffer);
    view.setUint32(0, first);
    view.setUint32(4, sizes.length);
    return makeFullBox("stsz", 0, 0, body);
  }
  const body = new Uint8Array(8 + sizes.length * 4);
  const view = new DataView(body.buffer);
  view.setUint32(0, 0);
  view.setUint32(4, sizes.length);
  sizes.forEach((sz, i) => view.setUint32(8 + i * 4, sz));
  return makeFullBox("stsz", 0, 0, body);
}

function buildStcoBox(offsets: number[]): Uint8Array {
  const body = new Uint8Array(4 + offsets.length * 4);
  const view = new DataView(body.buffer);
  view.setUint32(0, offsets.length);
  offsets.forEach((off, i) => {
    if (off > 0xffffffff) {
      throw new Error(`MP4 chunk offset exceeds 32-bit stco limit (${off}).`);
    }
    view.setUint32(4 + i * 4, off);
  });
  return makeFullBox("stco", 0, 0, body);
}

function buildTrakBox(
  track: ExtractedTrack,
  trackId: number,
  elstEntries: ElstEntry[],
  durationMs: number,
  chunkOffsets: number[],
): Uint8Array {
  const stblParts: Uint8Array[] = [track.stsdBox, buildSttsBox(track.durations)];
  if (track.handler === "vide") {
    const ctts = buildCttsBox(track.compositionOffsets, track.hasNegativeCtts);
    if (ctts) stblParts.push(ctts);
    const stss = buildStssBox(track.syncSamples, track.sizes.length);
    if (stss) stblParts.push(stss);
  }
  stblParts.push(
    buildStscBox(track.chunks),
    buildStszBox(track.sizes),
    buildStcoBox(chunkOffsets),
  );

  const minf = makeBox(
    "minf",
    track.mediaHeaderBox,
    track.dinfBox,
    makeBox("stbl", ...stblParts),
  );
  const mdia = makeBox(
    "mdia",
    buildMdhdBox(track.timescale, track.totalDuration, track.language),
    track.hdlrBox,
    minf,
  );

  const trakParts: Uint8Array[] = [buildTkhdBox(track, trackId, durationMs)];
  const edts = buildEdtsBox(elstEntries);
  if (edts) trakParts.push(edts);
  trakParts.push(mdia);
  return makeBox("trak", ...trakParts);
}

/**
 * Remux separate DASH video and audio MP4 streams (fragmented or standard)
 * into a single fast-start MP4 (`ftyp` + `moov` + interleaved `mdat`).
 */
export function muxMp4Streams(videoBytes: Uint8Array, audioBytes: Uint8Array): Uint8Array {
  const video = extractTrack(videoBytes, "vide");
  const audio = extractTrack(audioBytes, "soun");

  const videoElst = rewriteElstEntries(video);
  const audioElst = rewriteElstEntries(audio);
  const movieDurationMs = Math.max(videoElst.effectiveDurationMs, audioElst.effectiveDurationMs);

  const interleaved: Array<{ track: "vide" | "soun"; chunk: ChunkInfo }> = [
    ...video.chunks.map((chunk) => ({ track: "vide" as const, chunk })),
    ...audio.chunks.map((chunk) => ({ track: "soun" as const, chunk })),
  ];
  interleaved.sort((a, b) => {
    const diff = a.chunk.startTimeSec - b.chunk.startTimeSec;
    if (Math.abs(diff) > 1e-6) return diff;
    return a.track === b.track ? 0 : a.track === "vide" ? -1 : 1;
  });

  const videoRelOffsets: number[] = [];
  const audioRelOffsets: number[] = [];
  let mdatPayloadLen = 0;
  for (const item of interleaved) {
    if (item.track === "vide") videoRelOffsets.push(mdatPayloadLen);
    else audioRelOffsets.push(mdatPayloadLen);
    mdatPayloadLen += item.chunk.data.byteLength;
  }

  const ftyp = buildFtypBox(video.codec4cc);
  const mvhd = buildMvhdBox(movieDurationMs);

  const placeholderMoov = makeBox(
    "moov",
    mvhd,
    buildTrakBox(video, 1, videoElst.entries, videoElst.effectiveDurationMs, videoRelOffsets.map(() => 0)),
    buildTrakBox(audio, 2, audioElst.entries, audioElst.effectiveDurationMs, audioRelOffsets.map(() => 0)),
  );

  const mdatHeaderSize = 8;
  const mdatDataStart = ftyp.byteLength + placeholderMoov.byteLength + mdatHeaderSize;
  const finalMoov = makeBox(
    "moov",
    mvhd,
    buildTrakBox(
      video,
      1,
      videoElst.entries,
      videoElst.effectiveDurationMs,
      videoRelOffsets.map((rel) => mdatDataStart + rel),
    ),
    buildTrakBox(
      audio,
      2,
      audioElst.entries,
      audioElst.effectiveDurationMs,
      audioRelOffsets.map((rel) => mdatDataStart + rel),
    ),
  );

  if (finalMoov.byteLength !== placeholderMoov.byteLength) {
    throw new Error("MP4 moov size changed between layout passes.");
  }

  const mdatTotal = mdatHeaderSize + mdatPayloadLen;
  if (mdatTotal > 0xffffffff) {
    throw new Error(`Muxed MP4 exceeds 32-bit mdat limit (${mdatTotal} bytes).`);
  }

  const totalSize = ftyp.byteLength + finalMoov.byteLength + mdatTotal;
  const out = new Uint8Array(totalSize);
  let pos = 0;
  out.set(ftyp, pos);
  pos += ftyp.byteLength;
  out.set(finalMoov, pos);
  pos += finalMoov.byteLength;

  const mdatView = new DataView(out.buffer, pos, 8);
  mdatView.setUint32(0, mdatTotal);
  writeAscii(out, pos + 4, "mdat");
  pos += 8;

  for (const item of interleaved) {
    out.set(item.chunk.data, pos);
    pos += item.chunk.data.byteLength;
  }

  return out;
}

export { concatBytes };
