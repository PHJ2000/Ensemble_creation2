/** Manual edits replace a single orchestral desk in a single bar.
 * Empty arrays mean a written rest. Missing keys mean "let the arranger play".
 */
export function partNotes(data, name) {
  if (name === "lead") return data.song.notes;
  return data.events
    .filter(
      ([bus, patch]) => patch === name && bus !== "lead" && bus !== "harmony",
    )
    .map(([, , at, length, pitch, velocity]) => ({
      at,
      length,
      pitch,
      velocity,
    }));
}
export function patchBar(song, name, all, which, op) {
  const size = song.meter * 4;
  const items = all
    .filter((n) => Math.floor(n.at / size) === which)
    .map((n) => ({ ...n, at: n.at % size }));
  const bar = song.bars[which];
  if (!bar) throw Error("마디 범위를 확인해 주세요.");
  if (op === "restore") delete bar.parts[name];
  else bar.parts[name] = op === "silence" ? [] : items;
}
export function editPatch(song, name, notes, index, value) {
  const size = song.meter * 4;
  const line = notes.slice();
  const old = notes[index];
  if (old) line.splice(index, 1);
  if (value) {
    if (
      !Number.isInteger(value.at) ||
      value.at < 0 ||
      value.at >= song.bars.length * size
    )
      throw Error("음표 위치가 곡의 길이를 벗어났어요.");
    line.push(value);
  }
  line.sort((a, b) => a.at - b.at || a.pitch - b.pitch);
  const dirty = new Set(
    [old, value].filter(Boolean).map((n) => Math.floor(n.at / size)),
  );
  for (const pos of dirty) patchBar(song, name, line, pos, "write");
  return value ? line.indexOf(value) : Math.max(0, index - 1);
}
export function rollData(data, name, notes, patch) {
  return {
    ...data,
    part: name,
    range: patch?.range || [36, 88],
    song: {
      ...data.song,
      notes,
      lead: name === "lead" ? data.song.lead : name,
    },
  };
}
