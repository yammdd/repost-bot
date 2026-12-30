function writeAscii(buf: Uint8Array, off: number, text: string): void {
  for (let i = 0; i < text.length; i++) buf[off + i] = text.charCodeAt(i);
}

export function concatBytesFixture(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, p) => acc + p.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

export function mp4Box(type: string, ...payloads: Uint8Array[]): Uint8Array {
  const body = concatBytesFixture(payloads);
  const out = new Uint8Array(8 + body.byteLength);
  new DataView(out.buffer).setUint32(0, out.byteLength);
  writeAscii(out, 4, type);
  out.set(body, 8);
  return out;
}

export function mp4FullBox(
  type: string,
  version: number,
  flags: number,
  body: Uint8Array,
): Uint8Array {
  const hdr = new Uint8Array([
    version,
    (flags >>> 16) & 0xff,
    (flags >>> 8) & 0xff,
    flags & 0xff,
  ]);
  return mp4Box(type, hdr, body);
}

export function makeFtyp(major: string, compat: string[]): Uint8Array {
  const body = new Uint8Array(8 + compat.length * 4);
  writeAscii(body, 0, major);
  new DataView(body.buffer).setUint32(4, 0x200);
  compat.forEach((c, i) => writeAscii(body, 8 + i * 4, c));
  return mp4Box("ftyp", body);
}

export function makeMvhd(timescale: number, duration = 0): Uint8Array {
  const body = new Uint8Array(96);
  const v = new DataView(body.buffer);
  v.setUint32(8, timescale);
  v.setUint32(12, duration);
  v.setUint32(16, 0x00010000);
  v.setUint16(20, 0x0100);
  v.setUint32(92, 2);
  return mp4FullBox("mvhd", 0, 0, body);
}

export function makeTkhd(
  trackId: number,
  width: number,
  height: number,
  matrix?: Uint8Array,
): Uint8Array {
  const body = new Uint8Array(80);
  const v = new DataView(body.buffer);
  v.setUint32(8, trackId);
  const mat =
    matrix ??
    new Uint8Array([
      0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0x40, 0, 0, 0,
    ]);
  body.set(mat, 36);
  v.setUint32(72, width << 16);
  v.setUint32(76, height << 16);
  return mp4FullBox("tkhd", 0, 3, body);
}

function makeElstV0(segDur: number, mediaTime: number): Uint8Array {
  const body = new Uint8Array(16);
  const v = new DataView(body.buffer);
  v.setUint32(0, 1);
  v.setUint32(4, segDur);
  v.setInt32(8, mediaTime);
  v.setInt16(12, 1);
  v.setInt16(14, 0);
  return mp4Box("edts", mp4FullBox("elst", 0, 0, body));
}

export function makeMdhd(timescale: number, duration = 0): Uint8Array {
  const body = new Uint8Array(20);
  const v = new DataView(body.buffer);
  v.setUint32(8, timescale);
  v.setUint32(12, duration);
  return mp4FullBox("mdhd", 0, 0, body);
}

export function makeHdlr(handler: "vide" | "soun"): Uint8Array {
  const body = new Uint8Array(21);
  writeAscii(body, 4, handler);
  return mp4FullBox("hdlr", 0, 0, body);
}

export function makeDinf(): Uint8Array {
  const url = mp4FullBox("url ", 0, 1, new Uint8Array(0));
  const dref = new Uint8Array(4 + url.byteLength);
  new DataView(dref.buffer).setUint32(0, 1);
  dref.set(url, 4);
  return mp4Box("dinf", mp4FullBox("dref", 0, 0, dref));
}

export function makeStsd(codec4cc: string): Uint8Array {
  // Minimal sample entry payload matching ISO-BMFF layout so stsd+20 holds codec4cc.
  const entry = new Uint8Array(24);
  new DataView(entry.buffer).setUint32(0, entry.byteLength);
  writeAscii(entry, 4, codec4cc);
  const body = new Uint8Array(4 + entry.byteLength);
  new DataView(body.buffer).setUint32(0, 1);
  body.set(entry, 4);
  return mp4FullBox("stsd", 0, 0, body);
}

function makeTrex(trackId: number, defDur: number, defFlags: number): Uint8Array {
  const body = new Uint8Array(20);
  const v = new DataView(body.buffer);
  v.setUint32(0, trackId);
  v.setUint32(4, 1);
  v.setUint32(8, defDur);
  v.setUint32(12, 0);
  v.setUint32(16, defFlags);
  return mp4FullBox("trex", 0, 0, body);
}

export function buildSyntheticFragmentedMp4(opts: {
  handler: "vide" | "soun";
  codec: string;
  timescale: number;
  width?: number;
  height?: number;
  matrix?: Uint8Array;
  defDur: number;
  defFlags?: number;
  elst?: { segDur: number; mediaTime: number };
  fragments: Array<{
    tfdt: number;
    firstFlags?: number;
    samples: Uint8Array[];
    ctts?: number[];
    cttsVersion?: 0 | 1;
  }>;
}): Uint8Array {
  const isVideo = opts.handler === "vide";
  const stbl = mp4Box(
    "stbl",
    makeStsd(opts.codec),
    mp4FullBox("stts", 0, 0, new Uint8Array(4)),
    mp4FullBox("stsc", 0, 0, new Uint8Array(4)),
    mp4FullBox("stsz", 0, 0, new Uint8Array(8)),
    mp4FullBox("stco", 0, 0, new Uint8Array(4)),
  );
  const minf = mp4Box(
    "minf",
    isVideo
      ? mp4FullBox("vmhd", 0, 1, new Uint8Array(8))
      : mp4FullBox("smhd", 0, 0, new Uint8Array(4)),
    makeDinf(),
    stbl,
  );
  const mdia = mp4Box("mdia", makeMdhd(opts.timescale), makeHdlr(opts.handler), minf);
  const trakParts = [makeTkhd(1, opts.width ?? 0, opts.height ?? 0, opts.matrix)];
  if (opts.elst) trakParts.push(makeElstV0(opts.elst.segDur, opts.elst.mediaTime));
  trakParts.push(mdia);
  const moov = mp4Box(
    "moov",
    makeMvhd(opts.timescale),
    mp4Box("trak", ...trakParts),
    mp4Box("mvex", makeTrex(1, opts.defDur, opts.defFlags ?? 0)),
  );

  const chunks: Uint8Array[] = [makeFtyp("mp41", ["iso8", "isom", "dash"]), moov];
  opts.fragments.forEach((frag, idx) => {
    const tfhdBody = new Uint8Array(4);
    new DataView(tfhdBody.buffer).setUint32(0, 1);
    const tfhd = mp4FullBox("tfhd", 0, 0x020000, tfhdBody);

    const tfdtBody = new Uint8Array(4);
    new DataView(tfdtBody.buffer).setUint32(0, frag.tfdt);
    const tfdt = mp4FullBox("tfdt", 0, 0, tfdtBody);

    const hasFirstFlags = frag.firstFlags !== undefined;
    const hasCtts = Boolean(frag.ctts && frag.ctts.length === frag.samples.length);
    const trunFlags =
      0x000001 | 0x000200 | (hasFirstFlags ? 0x000004 : 0) | (hasCtts ? 0x000800 : 0);
    const trunHeaderLen = 8 + 4 + (hasFirstFlags ? 4 : 0);
    const perSampleLen = 4 + (hasCtts ? 4 : 0);
    const trunBody = new Uint8Array(trunHeaderLen + frag.samples.length * perSampleLen);
    const tv = new DataView(trunBody.buffer);
    tv.setUint32(0, frag.samples.length);
    let off = 8;
    if (hasFirstFlags) {
      tv.setUint32(off, frag.firstFlags!);
      off += 4;
    }
    frag.samples.forEach((s, si) => {
      tv.setUint32(off, s.byteLength);
      off += 4;
      if (hasCtts) {
        if (frag.cttsVersion === 1) tv.setInt32(off, frag.ctts![si]);
        else tv.setUint32(off, frag.ctts![si]);
        off += 4;
      }
    });
    const mfhdBody = new Uint8Array(4);
    new DataView(mfhdBody.buffer).setUint32(0, idx + 1);
    const mfhd = mp4FullBox("mfhd", 0, 0, mfhdBody);

    const trunSize = 12 + trunBody.byteLength;
    const trafSize = 8 + tfhd.byteLength + tfdt.byteLength + trunSize;
    const moofSize = 8 + mfhd.byteLength + trafSize;
    tv.setInt32(4, moofSize + 8);
    const trun = mp4FullBox("trun", frag.cttsVersion ?? 0, trunFlags, trunBody);
    const moof = mp4Box("moof", mfhd, mp4Box("traf", tfhd, tfdt, trun));
    const mdat = mp4Box("mdat", ...frag.samples);
    chunks.push(moof, mdat);
  });

  return concatBytesFixture(chunks);
}
