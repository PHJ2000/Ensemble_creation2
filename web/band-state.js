// Pure, immutable layer operations. Only the band is serialized. Raw lead and
// overdub recordings stay in a parallel, in-memory list for auditioning.
export const BAND_VERSION = "sorieum-band-1";
export const keyOf = (i) => (i ? "t" + i : "lead");

export function levels(layers, guide = -1, voice = false) {
  const solo = layers.some((p, i) => p.solo && !p.mute && i !== guide);
  const mix = { hum: voice ? 72 : 0 },
    pan = {};
  layers.forEach((p, i) => {
    const enabled = i !== guide && !p.mute && (!solo || p.solo);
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
    locked: true,
    offset: 0,
    sync: "raw",
  };
}

export function withTake(band, index, score, edited = false) {
  const prev = band.layers[index];
  if (!prev)
    return {
      ...band,
      layers: [...band.layers, addLayer(score.instrument, "take", score)],
    };
  const next = index ? score : { ...score, rhythm: prev.score.rhythm };
  return update(band, index, {
    score: next,
    role: index ? "take" : "lead",
    sync: edited ? prev.sync : "raw",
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
    pan: 0,
    sync: "raw",
    offset: 0,
    score: { ...next.score, rhythm: old.score.rhythm },
  };
  layers[index] = { ...old, role: "take", gain: next.gain, pan: next.pan };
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
  return { patch, role, locked: true };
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
