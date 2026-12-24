// This reader accepts the small, single-directory ZIP32 subset written by
// studio.media.zip_chunks. No filesystem extraction, network or third-party
// decoder. Ignore the singer, original lead, full mix and doubled gugak lead.
const MiB = 1024 * 1024;
const invalid = "소리이음 스튜디오에서 내보낸 전체 작업 ZIP을 선택하세요.";
const mismatch =
  "주선율이나 박자가 달라요. 같은 허밍으로 저장한 스튜디오 ZIP을 선택하세요.";
const limit = 128 * MiB;
const text = new TextDecoder("utf-8", { fatal: true });
export const groups = {
  strings: "현악",
  bass: "저음",
  winds: "목관",
  piano: "피아노",
  harp: "하프",
  drums: "타악",
  brass: "금관",
};
function check(valid) {
  if (!valid) throw Error(invalid);
}

const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let j = 0; j < 8; j++) i = i & 1 ? (i >>> 1) ^ 0xedb88320 : i >>> 1;
  return i;
});

async function unpack(file, item, signal) {
  const { at, size, packed, crc, name, method } = item;
  const header = new DataView(await file.slice(at, at + 30).arrayBuffer());
  const n = header.getUint16(26, true);
  const start = at + 30 + n;
  check(
    header.getUint32(0, true) === 0x04034b50 &&
      header.getUint16(8, true) === method &&
      !(header.getUint16(6, true) & 1) &&
      header.getUint16(28, true) === 0 &&
      n === name.length &&
      text.decode(await file.slice(at + 30, start).arrayBuffer()) === name,
  );
  let stream = file.slice(start, start + packed).stream();
  if (method === 8)
    stream = stream.pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const result = new Uint8Array(size);
  let written = 0,
    sum = 0xffffffff;
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      check(written + value.length <= size);
      result.set(value, written);
      written += value.length;
      for (let i = 0; i < value.length; i++)
        sum = crcTable[(sum ^ value[i]) & 255] ^ (sum >>> 8);
    }
    check(written === size && (sum ^ 0xffffffff) >>> 0 === crc);
    return result;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function directory(file) {
  if (file.size > limit)
    throw Error("스튜디오 ZIP은 128 MiB까지 열 수 있어요.");
  check(file.size >= 22);
  const end = new DataView(await file.slice(-22).arrayBuffer());
  const count = end.getUint16(10, true);
  const offset = end.getUint32(16, true);
  const bytes = end.getUint32(12, true);
  check(
    end.getUint32(0, true) === 0x06054b50 &&
      !end.getUint32(4, true) &&
      end.getUint16(8, true) === count &&
      !end.getUint16(20, true) &&
      count > 1 &&
      count <= 48 &&
      bytes <= 16384 &&
      offset + bytes === file.size - 22,
  );
  const data = new Uint8Array(
    await file.slice(offset, offset + bytes).arrayBuffer(),
  );
  const view = new DataView(data.buffer);
  const entries = new Map();
  let cursor = 0,
    last = 0;
  for (let i = 0; i < count; i++) {
    check(cursor + 46 <= bytes && view.getUint32(cursor, true) === 0x02014b50);
    const u16 = (d) => view.getUint16(cursor + d, true);
    const u32 = (d) => view.getUint32(cursor + d, true);
    const size = u32(24),
      packed = u32(20),
      n = u16(28),
      at = u32(42),
      method = u16(10);
    const name = text.decode(data.subarray(cursor + 46, cursor + 46 + n));
    check(
      n <= 160 &&
        name.length === n &&
        at >= last &&
        !u16(30) &&
        !u16(32) &&
        !u16(34) &&
        !(u16(8) & 1) &&
        (method === 8 || method === 0) &&
        !entries.has(name),
    );
    last = at + 30 + n + packed;
    check(last <= offset);
    entries.set(name, { name, at, size, packed, method, crc: u32(16) });
    cursor += 46 + n;
  }
  check(cursor === bytes);
  return entries;
}

// Only a common time translation is permitted here. Quantizing the old
// notation in the studio rounds onsets to a quarter of a beat. Individual
// stems must never be independently stretched to force a different piece.
export function matchLead(project, notes, bpm) {
  const source = project?.notes;
  check(project?.version === "sorieum-studio-1" && Array.isArray(source));
  if (
    source.length < 2 ||
    source.length !== notes.length ||
    project.tempo !== bpm
  )
    throw Error(mismatch);
  const step = 15000 / bpm;
  const shift = source[0]?.pitch - notes[0][2];
  const delta = notes
    .map(([at, , pitch], i) => {
      const event = source[i];
      if (
        !Number.isInteger(event?.at) ||
        event.at < 0 ||
        !Number.isInteger(event.pitch) ||
        event.pitch < 36 ||
        event.pitch > 88 ||
        shift % 12 !== 0 ||
        event.pitch - pitch !== shift
      )
        throw Error(mismatch);
      return at - event.at * step;
    })
    .sort((a, b) => a - b);
  const offset = delta[Math.floor(delta.length / 2)];
  if (
    Math.abs(offset) > 420 ||
    delta.some((d) => Math.abs(d - offset) > Math.min(170, step * 0.86))
  )
    throw Error(mismatch);
  return Math.round(offset * 44.1);
}

export async function studioArchive(file, state, signal) {
  try {
    signal.throwIfAborted();
    const entries = await directory(file);
    const header = entries.get("project.sorieum.json");
    check(header?.size > 0 && header.size <= 2 * MiB);
    const project = JSON.parse(text.decode(await unpack(file, header, signal)));
    const lead = state.band.layers[0];
    const offset = matchLead(project, state.meta.tracks[0], lead.score.bpm);
    const parts = [];
    const used = new Set();
    for (const item of entries.values()) {
      const name = /^stems\/\d{2}-([a-z]+)\.wav$/.exec(item.name)?.[1];
      if (!Object.hasOwn(groups, name)) continue;
      check(!used.has(name) && item.size > 44 && item.size <= 11 * MiB);
      used.add(name);
      const setting = project.mix?.[name];
      check(
        Number.isInteger(setting?.level) &&
          setting.level >= 0 &&
          setting.level <= 150 &&
          Number.isInteger(setting.pan) &&
          Math.abs(setting.pan) <= 100 &&
          typeof setting.mute === "boolean" &&
          typeof setting.solo === "boolean",
      );
      if (setting.mute || !setting.level) continue;
      parts.push({ name, setting, read: () => unpack(file, item, signal) });
    }
    if (!parts.length)
      throw Error(
        "ZIP에 켜진 반주 녹음이 없어요. 현악이나 피아노 등의 반주를 포함해 주세요.",
      );
    const solo = parts.some((p) => p.setting.solo);
    return { offset, parts: parts.filter((p) => !solo || p.setting.solo) };
  } catch (error) {
    signal.throwIfAborted();
    if (
      error instanceof RangeError ||
      error instanceof SyntaxError ||
      error instanceof TypeError
    )
      throw Error(invalid);
    throw error;
  }
}
