// A row exists independently of a performance. An unrecorded row has neither
// notes nor PCM. Putting a take on row N never shifts the other instruments.
import {
  addLayer,
  addTakes,
  BAND_VERSION,
  fitInputs,
  update,
  withTake,
} from "./band-state.js";

const order = [
  "gayageum",
  "haegeum",
  "daegeum",
  "geomungo",
  "janggu",
  "piri",
  "ajaeng",
  "jwago",
  "yanggeum",
  "danso",
  "jing",
  "kkwaenggwari",
  "gayageum25",
];

export const hasMelody = (band) => !!band.layers[0].score;
export const hasInput = (band) => band.layers.some((p) => !!p.score);
// At capacity, a file selection can *propose* an unlocked accompaniment
// for replacement. Never commit such a proposal without the mapping dialog.
export const replaceBacking = (band) =>
  band.accompany &&
  band.layers.length === 12 &&
  !band.layers.some((p) => p.role === "empty") &&
  band.layers.some((p) => !p.score && !p.locked);
export const canPlace = (band, p) =>
  p.role === "empty" ||
  (!p.score && !p.locked && (!band.accompany || replaceBacking(band)));
export const vacant = (band) =>
  band.layers.flatMap((p, i) => (canPlace(band, p) ? [i] : []));
export const playable = (state) =>
  state.meta.tracks.some((events) => events.length);
export const readyToFill = (band) =>
  hasMelody(band)
    ? band.layers.flatMap((p, i) => (p.role === "empty" ? [i] : []))
    : [];
export const rowId = (i) => String(i + 1).padStart(2, "0");

export function blank(patch, i) {
  return {
    ...addLayer(patch, "empty"),
    locked: false,
    auto_mix: true,
    gain: i ? 55 : 96,
  };
}

export function newSession(n = 5) {
  const layers = order.slice(0, n).map(blank);
  return {
    band: {
      accompany: true,
      blend: true,
      auto_rhythm: true,
      title: "나의 합주",
      version: BAND_VERSION,
      layers,
      foreground: true,
      space: 24,
    },
    inputs: fitInputs([], layers.length),
    meta: { duration: 0, credit: "", tracks: layers.map(() => []) },
  };
}

// Preserve all recorded parts, manually pinned layers and their slot numbers.
// Shrinking must never remove a recording or a manually pinned part.
export const protectedTail = (band, n) =>
  band.layers.slice(n).some((p) => p.score || p.locked);
export function sized(band, count) {
  if (!Number.isInteger(count) || count < 1 || count > 12)
    throw Error("악기는 1개부터 12개까지 고를 수 있어요.");
  if (protectedTail(band, count))
    throw Error(
      "소리가 있는 트랙은 지우지 않았어요. 필요 없는 악기만 설정에서 빼 주세요.",
    );
  const layers = band.layers.slice(0, count);
  const used = new Set(layers.map((p) => p.patch));
  for (const key of order) {
    if (layers.length === count) break;
    if (!used.has(key)) layers.push(blank(key, layers.length));
  }
  return { ...band, layers };
}

export function putTake(state, index, take, info) {
  const { band } = state;
  const inputs = [...state.inputs];
  const edited = !!band.layers[index].score && take.input === inputs[index];
  inputs[index] = take.input;
  // Use the destination's melodic voice for imported audio so opening the
  // solo editor plays the same instrument. Keep explicit project scores.
  const patch = band.layers[index].patch;
  const voice = info?.instruments[patch];
  const score =
    take.suggestions && voice?.group === "국악" && !voice.drum
      ? { ...take.score, instrument: patch }
      : take.score;
  const next = withTake(band, index, score, edited);
  if (
    !index &&
    !band.layers[0].score &&
    score.rhythm &&
    score.rhythm !== "none"
  )
    next.auto_rhythm = false;
  // A take played against the guide already includes intentional entrances.
  if (take.guided && !edited) next.layers[index].sync = "raw";
  if (!band.accompany && !band.layers[index].score)
    Object.assign(next.layers[index], { mute: false, solo: false });
  if (!hasInput(band) && band.title === "나의 합주")
    next.title = take.score.title || band.title;
  return { band: next, inputs };
}

export function clearTake(state, index) {
  const { band } = state;
  const layer = band.layers[index];
  if (!index && layer.score)
    throw Error(
      "주선율은 새 허밍으로 교체하거나 다른 악기를 주선율로 지정하세요.",
    );
  const inputs = [...state.inputs];
  inputs[index] = null;
  return {
    band: update(band, index, {
      ...blank(layer.patch, index),
      gain: layer.gain,
      pan: layer.pan,
      auto_mix: !!layer.auto_mix,
    }),
    inputs,
  };
}

// Keep track-local file drops separate from adding fresh recordings. A row
// drop is always atomic, including when the only free slot is the last one.
export function checkSingle(band, start, count) {
  if (
    !Number.isInteger(start) ||
    start < 0 ||
    start >= band.layers.length ||
    count !== 1
  )
    throw Error(
      "한 악기에는 허밍 하나만 넣어 주세요. 여러 파일은 ‘여러 파일 넣기’를 사용하세요.",
    );
}

// Fill waiting rows in order, appending additional recordings after them.
export function fillVacancies(state, files, info) {
  const free = vacant(state.band);
  let next = state;
  const count = Math.min(free.length, files.length);
  for (let i = 0; i < count; i++) next = putTake(next, free[i], files[i], info);
  if (count < files.length) next = addTakes(next, files.slice(count));
  return { ...next, index: free[0] ?? state.band.layers.length };
}
