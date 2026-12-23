// Musical labels and track colours have no playback or browser dependencies.
export const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
export const time = (seconds) => {
  const tenths = Math.floor(seconds * 10 + 0.00001);
  return (
    Math.floor(tenths / 600) +
    ":" +
    String(Math.floor(tenths / 10) % 60).padStart(2, "0") +
    "." +
    (tenths % 10)
  );
};
export function noteName(key) {
  return (
    [
      "도",
      "도♯",
      "레",
      "레♯",
      "미",
      "파",
      "파♯",
      "솔",
      "솔♯",
      "라",
      "라♯",
      "시",
    ][key % 12] +
    (Math.floor(key / 12) - 1)
  );
}

export const keys = [
  "C",
  "C♯",
  "D",
  "E♭",
  "E",
  "F",
  "F♯",
  "G",
  "A♭",
  "A",
  "B♭",
  "B",
];
export const pitchName = (n) => keys[n % 12] + (Math.floor(n / 12) - 1);

export const shades = {
  lead: "#89e5d0",
  harmony: "#c3abff",
  strings: "#a698f4",
  bass: "#8479d9",
  winds: "#80c4fa",
  brass: "#f2ba78",
  piano: "#779ddc",
  harp: "#c698e2",
  drums: "#f69688",
  gugak: "#ecbf78",
};
