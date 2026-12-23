// Notes use milliseconds and the playhead uses seconds. The editor owns its
// history. Each command mutates just the notes of the active score.
import { clamp } from "./music-display.js";

const MAX_NOTES = 240;
const MIN_INSERT = 60;

export function trimBounds(score) {
  const first = score.notes[0],
    last = score.notes.at(-1);
  const a = Math.max(0, first.start - 140);
  const b = Math.min(score.duration, last.start + last.duration + 180);
  return [a, b, score.duration - b + a];
}
export function intervalFor(score, i) {
  const n = score.notes;
  return [
    i ? n[i - 1].start + n[i - 1].duration : 0,
    n[i + 1]?.start ?? score.duration,
  ];
}
export function crop(n, start, duration, shiftPitch = 0) {
  const left = clamp((start - n.start) / n.duration, 0, 1);
  const right = clamp((start + duration - n.start) / n.duration, 0, 1);
  const curve = (values) => {
    if (!values?.length) return [];
    const length = Math.min(1000, Math.max(2, Math.round(duration / 30)));
    return Array.from({ length }, (_, i) => {
      const pos =
        (left + ((right - left) * i) / (length - 1)) * (values.length - 1);
      const j = Math.floor(pos);
      return Math.round(
        values[j] + ((values[j + 1] ?? values[j]) - values[j]) * (pos - j),
      );
    });
  };
  return {
    ...n,
    start,
    duration,
    curve: curve(n.curve).map((x) => clamp(x - 100 * shiftPitch, -200, 200)),
    levels: curve(n.levels),
    pitch: n.pitch + shiftPitch,
  };
}

// Prefer the start closest to the playhead. Equal distances keep the
// earlier gap, as in the original stable sort, without allocating a list.
export function closestGap(score, seconds) {
  const atMs = seconds * 1000;
  if (score.notes.length >= MAX_NOTES) return null;
  let start = 0,
    nearest = null,
    distance = Infinity;
  for (let j = 0; j <= score.notes.length; j++) {
    const n = score.notes[j],
      end = n?.start ?? score.duration;
    const d = Math.abs(start - atMs);
    if (end - start >= MIN_INSERT && d < distance) {
      nearest = { start, end, j };
      distance = d;
    }
    if (n) start = n.start + n.duration;
  }
  return nearest;
}

export function insertNote(score, index, seconds) {
  const gap = closestGap(score, seconds);
  if (!gap) return null;
  const { j, start, end } = gap;
  const at = clamp(Math.round(seconds * 100) * 10, start, end - MIN_INSERT);
  score.notes.splice(j, 0, {
    pitch: score.notes[index].pitch,
    start: at,
    duration: Math.min(300, end - at),
    curve: [],
    levels: [],
    certainty: 100,
    velocity: 90,
    style: "auto",
  });

  return j;
}

export function removeNote(score, index) {
  if (score.notes.length === 1) return index;
  score.notes.splice(index, 1);
  return Math.min(index, score.notes.length - 1);
}

export function canSplit(score, index) {
  return score.notes[index].duration >= 100 && score.notes.length < MAX_NOTES;
}

export function splitNote(score, index, seconds) {
  if (!canSplit(score, index)) return index;
  const n = score.notes[index];
  const dt = Math.round(seconds * 1000) - n.start;
  const length =
    dt >= 50 && dt <= n.duration - 50 ? dt : Math.round(n.duration / 2);
  score.notes.splice(
    index,
    1,
    crop(n, n.start, length),
    crop(n, n.start + length, n.duration - length),
  );
  return index + 1;
}

export function joinNote(score, index) {
  const n = score.notes[index],
    next = score.notes[index + 1];
  if (!next) return;
  const duration = next.start + next.duration - n.start;
  const samples = Math.min(1000, Math.ceil(duration / 30));
  const points = Array.from(
    { length: samples },
    (_, i) => n.start + (duration * i) / (samples - 1),
  );
  const combined = (key) =>
    points.map((at) => {
      const note = at < next.start ? n : next;
      const values = note[key] ?? [];
      const pos = clamp((at - note.start) / note.duration, 0, 1);
      const v =
        values[Math.round((values.length - 1) * pos)] ??
        (key === "curve" ? 0 : 100);
      return key === "curve"
        ? clamp(v + 100 * (note.pitch - n.pitch), -200, 200)
        : v;
    });
  score.notes.splice(index, 2, {
    ...n,
    duration,
    curve: combined("curve"),
    levels: combined("levels"),
  });
}
