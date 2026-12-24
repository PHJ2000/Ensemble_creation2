// Small two-tone instrument marks. Decorative only: the adjacent selector
// always carries the full name and the track number.
import { iconSvg } from "./ui.js";

const shapes = {
  gayageum:
    "M3 4 21 15l-2 5L2 9ZM4 7l15 10M9 9l-2 3m6-1-2 3m6-1-2 3M3 10l-1 1m16 8-1 2",
  geomungo:
    "M2 14 19 3l3 6L5 20ZM5 16l14-9M7 12l2 4m1-6 2 4m1-6 2 4m1-6 2 4M14 20l7-5",
  haegeum:
    "M12 2h2l-1 14M12 3l-1 13M9 5h8M8 8h8M9 10v6M4 16l16-5M8 16h7l1 4-2 2H8l-2-3ZM9 17v4m3-4v4",
  daegeum:
    "M2 17 19 3l3 4L5 21ZM5 15l3 4M17 5l3 4M9 14l.1.1M11 12l.1.1M13 10l.1.1M15 8l.1.1",
  danso: "M5 19 16 2l1 2h2L8 21ZM8 15l3 2m0-5 .1.1M13 9l.1.1m2-3 .1.1",
  piri: "M4 19 15 5l4 3L8 22ZM15 5l3-3 2 1-1 5M7 15l4 3M10 14h.1M12 12h.1M14 10h.1",
  janggu:
    "M3 5h2v14H3zm16 0h2v14h-2zM5 6q7 9 14 0M5 18q7-9 14 0M5 7l14 10M5 17 19 7M2 3l13-1",
  jing: "M12 4a9 9 0 1 0 0.01 0M12 7a6 6 0 1 0 .01 0M9 4l3-2 3 2M17 16l5 6M15 14a2 2 0 1 0 .01 0",
  jwago:
    "M3 22V3h18v19M1 4h22M12 6a6.5 6.5 0 1 0 .01 0M12 3v3m0 13v3M5 12H3m16 0h2M8 13q2-3 4 0t4 0",
  yanggeum: "M7 4h10l5 15H2ZM7 8h10M6 11h12M5 14h14M4 17h16M10 6v11m4-11v11",
  strings:
    "M13 7l6-5 2 2-5 6q2 2-1 4l-1 1q0 5-5 6-6 0-6-6 0-4 5-5l2-3zM7 17l11-12M4 6l16 15",
  wind: "M2 19l8-7M6 22l7-8M10 12l6-6 1-4 5 5-4 1-5 6zM5 16l3 3M11 8l4 4M7 12l4 4",
  bell: "M3 4h2v16H3ZM5 9q8 3 15-5v16q-7-7-15-5ZM10 9v6M8 5l3-2 3 2",
  keys: "M2 5h20v14H2ZM6 5v8h2V5M11 5v8h2V5M16 5v8h2V5M7 13v6m5-6v6m5-6v6",
};
function shape(key, drum) {
  if (Object.hasOwn(shapes, key)) return shapes[key];
  if (key === "gayageum25" || key === "ajaeng") return shapes.gayageum;
  if (drum) return ["snare", "kick"].includes(key) ? shapes.jwago : shapes.jing;
  if (["piano", "glock"].includes(key)) return shapes.keys;
  if (["flute", "clarinet", "oboe", "bassoon"].includes(key))
    return shapes.wind;
  if (["trumpet", "horn"].includes(key)) return shapes.bell;
  return shapes.strings;
}
export function mark(key, drum) {
  const svg = iconSvg(shape(key, drum));
  svg.classList.add("instrumentMark");
  return svg;
}
