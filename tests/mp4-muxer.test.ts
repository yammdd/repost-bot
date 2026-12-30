import { describe, expect, it } from "vitest";
import { muxMp4Streams } from "../src/mp4-muxer.js";
import {
  buildSyntheticFragmentedMp4,
  concatBytesFixture as concat,
  makeDinf,
  makeFtyp,
  makeHdlr,
  makeMdhd,
  makeMvhd,
  makeStsd,
  makeTkhd,
  mp4Box as box,
  mp4FullBox as fullBox,
} from "./helpers/mp4-fixture.js";

function readAscii(buf: Uint8Array, off: number, len: number): string {
  let out = "";
  for (let i = 0; i < len; i++) out += String.fromCharCode(buf[off + i]);
  return out;
}

function buildSyntheticStandardMp4(opts: {
  handler: "vide" | "soun";
  codec: string;
  timescale: number;
  width?: number;
  height?: number;
  sampleDur: number;
  samples: Uint8Array[];
}): Uint8Array {
  const mdatPayload = concat(opts.samples);
  const ftyp = makeFtyp("isom", ["isom", "mp41"]);
  const sttsBody = new Uint8Array(12);
  const sttsV = new DataView(sttsBody.buffer);
  sttsV.setUint32(0, 1);
  sttsV.setUint32(4, opts.samples.length);
  sttsV.setUint32(8, opts.sampleDur);

  const stscBody = new Uint8Array(16);
  const stscV = new DataView(stscBody.buffer);
  stscV.setUint32(0, 1);
  stscV.setUint32(4, 1);
  stscV.setUint32(8, opts.samples.length);
  stscV.setUint32(12, 1);

  const stszBody = new Uint8Array(8 + opts.samples.length * 4);
  const stszV = new DataView(stszBody.buffer);
  stszV.setUint32(4, opts.samples.length);
  opts.samples.forEach((s, i) => stszV.setUint32(8 + i * 4, s.byteLength));

  const buildMoov = (chunkOffset: number) => {
    const stcoBody = new Uint8Array(8);
    const stcoV = new DataView(stcoBody.buffer);
    stcoV.setUint32(0, 1);
    stcoV.setUint32(4, chunkOffset);
    const stbl = box(
      "stbl",
      makeStsd(opts.codec),
      fullBox("stts", 0, 0, sttsBody),
      fullBox("stsc", 0, 0, stscBody),
      fullBox("stsz", 0, 0, stszBody),
      fullBox("stco", 0, 0, stcoBody),
    );
    const isVideo = opts.handler === "vide";
    const minf = box(
      "minf",
      isVideo ? fullBox("vmhd", 0, 1, new Uint8Array(8)) : fullBox("smhd", 0, 0, new Uint8Array(4)),
      makeDinf(),
      stbl,
    );
    const mdia = box(
      "mdia",
      makeMdhd(opts.timescale, opts.samples.length * opts.sampleDur),
      makeHdlr(opts.handler),
      minf,
    );
    return box(
      "moov",
      makeMvhd(opts.timescale, opts.samples.length * opts.sampleDur),
      box("trak", makeTkhd(1, opts.width ?? 0, opts.height ?? 0), mdia),
    );
  };

  const ph = buildMoov(0);
  const finalMoov = buildMoov(ftyp.byteLength + ph.byteLength + 8);
  return concat([ftyp, finalMoov, box("mdat", mdatPayload)]);
}

function parseTopLevel(bytes: Uint8Array): Array<{ type: string; offset: number; size: number }> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: Array<{ type: string; offset: number; size: number }> = [];
  let off = 0;
  while (off + 8 <= bytes.byteLength) {
    const size = view.getUint32(off);
    const type = readAscii(bytes, off + 4, 4);
    out.push({ type, offset: off, size });
    off += size;
  }
  return out;
}

function findBoxes(bytes: Uint8Array, start: number, end: number): Map<string, Array<{ offset: number; size: number }>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const map = new Map<string, Array<{ offset: number; size: number }>>();
  let off = start;
  while (off + 8 <= end) {
    const size = view.getUint32(off);
    const type = readAscii(bytes, off + 4, 4);
    const list = map.get(type) ?? [];
    list.push({ offset: off, size });
    map.set(type, list);
    off += size;
  }
  return map;
}

function extractTrackPayloadsFromMuxed(bytes: Uint8Array, trakIndex: number): {
  trackId: number;
  width: number;
  height: number;
  matrix: Uint8Array;
  codec: string;
  elstSegDur?: number;
  elstMediaTime?: number;
  stss?: number[];
  ctts?: { version: number; entries: Array<{ count: number; val: number }> };
  samples: Uint8Array[];
} {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const top = findBoxes(bytes, 0, bytes.byteLength);
  const moov = top.get("moov")![0];
  const moovKids = findBoxes(bytes, moov.offset + 8, moov.offset + moov.size);
  const trak = moovKids.get("trak")![trakIndex];
  const trakKids = findBoxes(bytes, trak.offset + 8, trak.offset + trak.size);
  const tkhd = trakKids.get("tkhd")![0];
  const tkhdP = tkhd.offset + 12;
  const trackId = view.getUint32(tkhdP + 8);
  const matrix = bytes.slice(tkhdP + 36, tkhdP + 72);
  const width = view.getUint32(tkhdP + 72) >>> 16;
  const height = view.getUint32(tkhdP + 76) >>> 16;

  let elstSegDur: number | undefined;
  let elstMediaTime: number | undefined;
  const edts = trakKids.get("edts")?.[0];
  if (edts) {
    const elst = findBoxes(bytes, edts.offset + 8, edts.offset + edts.size).get("elst")?.[0];
    if (elst) {
      elstSegDur = view.getUint32(elst.offset + 16);
      elstMediaTime = view.getInt32(elst.offset + 20);
    }
  }

  const mdia = trakKids.get("mdia")![0];
  const mdiaKids = findBoxes(bytes, mdia.offset + 8, mdia.offset + mdia.size);
  const minf = mdiaKids.get("minf")![0];
  const minfKids = findBoxes(bytes, minf.offset + 8, minf.offset + minf.size);
  const stbl = minfKids.get("stbl")![0];
  const stblKids = findBoxes(bytes, stbl.offset + 8, stbl.offset + stbl.size);

  const stsd = stblKids.get("stsd")![0];
  const codec = readAscii(bytes, stsd.offset + 20, 4);

  let stss: number[] | undefined;
  const stssBox = stblKids.get("stss")?.[0];
  if (stssBox) {
    const cnt = view.getUint32(stssBox.offset + 12);
    stss = [];
    for (let i = 0; i < cnt; i++) stss.push(view.getUint32(stssBox.offset + 16 + i * 4));
  }

  let ctts: { version: number; entries: Array<{ count: number; val: number }> } | undefined;
  const cttsBox = stblKids.get("ctts")?.[0];
  if (cttsBox) {
    const ver = view.getUint8(cttsBox.offset + 8);
    const cnt = view.getUint32(cttsBox.offset + 12);
    const entries: Array<{ count: number; val: number }> = [];
    for (let i = 0; i < cnt; i++) {
      const eOff = cttsBox.offset + 16 + i * 8;
      entries.push({
        count: view.getUint32(eOff),
        val: ver === 1 ? view.getInt32(eOff + 4) : view.getUint32(eOff + 4),
      });
    }
    ctts = { version: ver, entries };
  }

  const stsz = stblKids.get("stsz")![0];
  const fixedSz = view.getUint32(stsz.offset + 12);
  const sampleCount = view.getUint32(stsz.offset + 16);
  const sizes: number[] = [];
  for (let i = 0; i < sampleCount; i++) {
    sizes.push(fixedSz > 0 ? fixedSz : view.getUint32(stsz.offset + 20 + i * 4));
  }

  const stco = stblKids.get("stco")![0];
  const chunkCount = view.getUint32(stco.offset + 12);
  const offsets: number[] = [];
  for (let i = 0; i < chunkCount; i++) offsets.push(view.getUint32(stco.offset + 16 + i * 4));

  const stsc = stblKids.get("stsc")![0];
  const stscCount = view.getUint32(stsc.offset + 12);
  const stscEntries: Array<{ first: number; spc: number }> = [];
  for (let i = 0; i < stscCount; i++) {
    const eOff = stsc.offset + 16 + i * 12;
    stscEntries.push({ first: view.getUint32(eOff), spc: view.getUint32(eOff + 4) });
  }

  const samples: Uint8Array[] = [];
  let sIdx = 0;
  let stscIdx = 0;
  for (let c = 0; c < chunkCount; c++) {
    while (stscIdx + 1 < stscEntries.length && c + 1 >= stscEntries[stscIdx + 1].first) {
      stscIdx++;
    }
    let pos = offsets[c];
    for (let k = 0; k < stscEntries[stscIdx].spc && sIdx < sampleCount; k++, sIdx++) {
      samples.push(bytes.slice(pos, pos + sizes[sIdx]));
      pos += sizes[sIdx];
    }
  }

  return { trackId, width, height, matrix, codec, elstSegDur, elstMediaTime, stss, ctts, samples };
}

describe("Pure-TS ISO-BMFF MP4 remuxer", () => {
  it("muxes fragmented AV1 video and AAC audio with rewritten elst, stss, matrix, and exact payloads", () => {
    const rot90Matrix = new Uint8Array([
      0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0,
      0xff, 0xff, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0x40, 0, 0, 0,
    ]);
    const v1 = new Uint8Array([1, 2, 3, 4]);
    const v2 = new Uint8Array([5, 6, 7]);
    const v3 = new Uint8Array([8, 9, 10, 11, 12]);
    const v4 = new Uint8Array([13, 14]);
    const a1 = new Uint8Array([0xa1, 0xa2, 0xa3]);
    const a2 = new Uint8Array([0xb1, 0xb2]);
    const a3 = new Uint8Array([0xc1, 0xc2, 0xc3, 0xc4]);

    const vid = buildSyntheticFragmentedMp4({
      handler: "vide",
      codec: "av01",
      timescale: 15360,
      width: 1708,
      height: 960,
      matrix: rot90Matrix,
      defDur: 512,
      defFlags: 0x10000,
      fragments: [
        { tfdt: 0, firstFlags: 0, samples: [v1, v2] },
        { tfdt: 1024, firstFlags: 0, samples: [v3, v4] },
      ],
    });
    const aud = buildSyntheticFragmentedMp4({
      handler: "soun",
      codec: "mp4a",
      timescale: 44100,
      defDur: 2048,
      elst: { segDur: 0, mediaTime: 5058 },
      fragments: [
        { tfdt: 0, samples: [a1, a2] },
        { tfdt: 4096, samples: [a3] },
      ],
    });

    const muxed = muxMp4Streams(vid, aud);
    const top = parseTopLevel(muxed);
    expect(top.map((b) => b.type)).toEqual(["ftyp", "moov", "mdat"]);
    expect(readAscii(muxed, 8, 28)).toContain("av01");

    const vTrack = extractTrackPayloadsFromMuxed(muxed, 0);
    expect(vTrack.trackId).toBe(1);
    expect(vTrack.width).toBe(1708);
    expect(vTrack.height).toBe(960);
    expect(vTrack.matrix).toEqual(rot90Matrix);
    expect(vTrack.codec).toBe("av01");
    expect(vTrack.stss).toEqual([1, 3]);
    expect(vTrack.samples).toEqual([v1, v2, v3, v4]);

    const aTrack = extractTrackPayloadsFromMuxed(muxed, 1);
    expect(aTrack.trackId).toBe(2);
    expect(aTrack.codec).toBe("mp4a");
    expect(aTrack.elstMediaTime).toBe(5058);
    expect(aTrack.elstSegDur).toBeGreaterThan(0);
    expect(aTrack.samples).toEqual([a1, a2, a3]);
  });

  it("emits signed v1 ctts when fragmented video has negative composition offsets", () => {
    const vid = buildSyntheticFragmentedMp4({
      handler: "vide",
      codec: "avc1",
      timescale: 30000,
      width: 1920,
      height: 1080,
      defDur: 1000,
      defFlags: 0x10000,
      fragments: [
        {
          tfdt: 0,
          firstFlags: 0,
          samples: [new Uint8Array([1, 2]), new Uint8Array([3, 4]), new Uint8Array([5, 6])],
          cttsVersion: 1,
          ctts: [0, 2000, -1000],
        },
      ],
    });
    const aud = buildSyntheticFragmentedMp4({
      handler: "soun",
      codec: "mp4a",
      timescale: 48000,
      defDur: 1024,
      fragments: [{ tfdt: 0, samples: [new Uint8Array([9, 8, 7])] }],
    });

    const muxed = muxMp4Streams(vid, aud);
    const vTrack = extractTrackPayloadsFromMuxed(muxed, 0);
    expect(vTrack.codec).toBe("avc1");
    expect(vTrack.ctts).toEqual({
      version: 1,
      entries: [
        { count: 1, val: 0 },
        { count: 1, val: 2000 },
        { count: 1, val: -1000 },
      ],
    });
  });

  it("muxes non-fragmented MP4 video and audio streams cleanly", () => {
    const v1 = new Uint8Array([10, 20, 30]);
    const v2 = new Uint8Array([40, 50]);
    const a1 = new Uint8Array([60, 70, 80, 90]);
    const vid = buildSyntheticStandardMp4({
      handler: "vide",
      codec: "avc1",
      timescale: 90000,
      width: 1280,
      height: 720,
      sampleDur: 3000,
      samples: [v1, v2],
    });
    const aud = buildSyntheticStandardMp4({
      handler: "soun",
      codec: "mp4a",
      timescale: 48000,
      sampleDur: 1024,
      samples: [a1],
    });

    const muxed = muxMp4Streams(vid, aud);
    expect(parseTopLevel(muxed).map((b) => b.type)).toEqual(["ftyp", "moov", "mdat"]);
    expect(extractTrackPayloadsFromMuxed(muxed, 0).samples).toEqual([v1, v2]);
    expect(extractTrackPayloadsFromMuxed(muxed, 1).samples).toEqual([a1]);
  });

  it("throws cleanly on truncated or invalid MP4 buffers", () => {
    const garbage = new Uint8Array([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70]);
    expect(() => muxMp4Streams(garbage, garbage)).toThrow();
    expect(() => muxMp4Streams(new Uint8Array(4), new Uint8Array(4))).toThrow();
  });
});
