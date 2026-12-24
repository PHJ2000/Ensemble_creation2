// Pure, immutable layer operations. Only the band is serialized. Raw lead and
// overdub recordings stay in a parallel, in-memory list for auditioning.
export const BAND_VERSION = "sorieum-band-1";
export const keyOf = (i) => (i ? "t" + i : "lead");

export function levels(layers, guide = -1, voice = false, accompany = true) {
  const included = (p, i) =>
    p.role !== "empty" && (accompany || !!p.score) && i !== guide && !p.mute;
  const solo = layers.some((p, i) => p.solo && included(p, i));
  const mix = { hum: voice ? 72 : 0 },
    pan = {};
  layers.forEach((p, i) => {
    const enabled = included(p, i) && (!solo || p.solo);
    mix[keyOf(i)] = enabled ? p.gain : 0;
    pan[keyOf(i)] = p.pan;
  });
  return { mix, pan };
}

export function update(band, index, values) {
  const layers = band.layers.slice();
  layers[index] = { ...layers[index], ...values };
  return { ...band, layers };
}

export function addLayer(patch, role = "mirror", score = null) {
  return {
    patch,
    role,
    score,
    gain: 60,
    pan: 0,
    mute: false,
    solo: false,
    locked: role !== "take" && role !== "lead",
    offset: 0,
    sync: "raw",
  };
}

// Reserve the instruments from existing tracks and imported project files.
// Prefer a different voice for every raw recording, then reuse the least
// frequent patches in the order recommended for each take's range.
function assignTakes(takes, layers) {
  const counts = new Map();
  const reserve = (key) => counts.set(key, (counts.get(key) || 0) + 1);
  for (const layer of layers) reserve(layer.patch);
  for (const take of takes)
    if (!take.suggestions?.length) reserve(take.score.instrument);
  return takes.map((take) => {
    if (!take.suggestions?.length) return take;
    const instrument = [...take.suggestions].sort(
      (a, b) => (counts.get(a) || 0) - (counts.get(b) || 0),
    )[0];
    reserve(instrument);
    return { ...take, score: { ...take.score, instrument } };
  });
}

// Compute the new project in one operation so a failed import leaves the
// previous session and every raw recording untouched.
export function addTakes(state, files) {
  const takes = assignTakes(files, state?.band.layers || []);
  const { score } = takes[0];
  let band = state?.band ?? {
    version: BAND_VERSION,
    blend: true,
    space: score.space,
    title: score.title,
    layers: [{ ...addLayer(score.instrument, "lead", score), gain: 96 }],
  };
  for (const take of takes.slice(state ? 0 : 1)) {
    band = withTake(band, band.layers.length, take.score);
  }
  return {
    band,
    inputs: [...(state?.inputs || []), ...takes.map((t) => t.input)],
  };
}

export function withTake(band, index, score, edited = false) {
  const prev = band.layers[index];
  const sync = index && band.blend ? "follow" : "raw";
  if (!prev)
    return {
      ...band,
      layers: [
        ...band.layers,
        { ...addLayer(score.instrument, "take", score), auto_mix: true, sync },
      ],
    };
  const next =
    index || !prev.score ? score : { ...score, rhythm: prev.score.rhythm };
  return update(band, index, {
    score: next,
    role: index ? "take" : "lead",
    sync: edited ? prev.sync : sync,
    offset: edited ? prev.offset : 0,
  });
}

export function promote(state, index) {
  const { band } = state;
  const layers = [...band.layers],
    inputs = [...state.inputs];
  const next = layers[index],
    old = layers[0];
  if (!index || !next.score) throw Error("직접 넣은 허밍 트랙을 선택하세요.");
  layers[0] = {
    ...next,
    role: "lead",
    gain: old.gain,
    pan: old.pan,
    auto_mix: !!old.auto_mix,
    sync: "raw",
    offset: 0,
    score: { ...next.score, rhythm: old.score?.rhythm ?? next.score.rhythm },
  };
  layers[index] = {
    ...old,
    role: old.score ? "take" : "empty",
    gain: next.gain,
    pan: next.pan,
    auto_mix: !!next.auto_mix,
  };
  [inputs[0], inputs[index]] = [inputs[index], inputs[0]];
  return { band: { ...band, layers }, inputs };
}

export function retainedInputs(state) {
  return state.inputs.filter((_, i) => {
    const part = state.band.layers[i];
    return part.locked || part.score;
  });
}

export function changeInstrument(layer, patch, drum) {
  const role = layer.role === "beat" && !drum ? "mirror" : layer.role;
  return { patch, role, locked: layer.role !== "empty" };
}

export function fitInputs(inputs, count) {
  return Array.from({ length: count }, (_, i) => inputs[i] || null);
}

export function pending(state, saved, title) {
  return Boolean(
    state &&
    (title !== state.band.title || JSON.stringify(state.band) !== saved),
  );
}
