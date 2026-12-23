import { node, row, button, press } from "./ui.js";
import { shades } from "./music-display.js";

// Slider input previews a value while change commits one undo step. Read
// the current song at commit time, not a stale render captured by the slider.
export function withLevel(song, id, key, level) {
  const old = song.mix[id];
  if (!old) return song;
  const value = level ?? !old[key];
  if (old[key] === value) return song;
  return { ...song, mix: { ...song.mix, [id]: { ...old, [key]: value } } };
}

export function defaultMix(song) {
  return Object.fromEntries(
    Object.keys(song.mix).map((id) => [
      id,
      { level: 100, pan: 0, mute: false, solo: false },
    ]),
  );
}

function makeFader(id, title, preview, commit) {
  const el = node("div", undefined, "fader");
  el.style.setProperty("--accent", shades[id]);
  const val = node("output");
  const set = (key, level) => commit(id, key, level);
  const m = button("M", () => set("mute"), "");
  const solo = button("S", () => set("solo"), "");
  m.title = title + " 음소거";
  solo.title = title + " 솔로";
  m.setAttribute("aria-label", m.title);
  solo.setAttribute("aria-label", solo.title);
  const makeRange = (key, min, max, label) => {
    const x = node("input");
    x.type = "range";
    x.min = min;
    x.max = max;
    x.setAttribute("aria-label", title + " " + label);
    x.oninput = () => {
      preview(id, key, +x.value);
      if (key === "level") val.textContent = x.value + "%";
      else x.title = "좌우 " + x.value;
    };
    x.onchange = () => set(key, +x.value);
    x.ondblclick = () => set(key, key === "level" ? 100 : 0);
    return x;
  };
  const volume = makeRange("level", 0, 150, "음량");
  const pan = makeRange("pan", -100, 100, "좌우");
  pan.className = "pan";
  el.append(
    row(
      node("i", undefined, "swatch"),
      node("strong", title),
      node("span", undefined, "spacer"),
      m,
      solo,
    ),
    row(volume, val, pan),
  );
  return { el, m, solo, volume, pan, val };
}

export function createMixer(container, preview, commit) {
  const faders = new Map();
  const order = Object.keys(shades);
  return (data, channels) => {
    const active = new Set(data.events.map((e) => e[0]));
    for (const [id, title] of Object.entries(channels).sort(
      ([a], [b]) => order.indexOf(a) - order.indexOf(b),
    )) {
      const level = data.song.mix[id];
      if (!faders.has(id)) {
        const fader = makeFader(id, title, preview, commit);
        container.append(fader.el);
        faders.set(id, fader);
      }
      const { el, m, solo, volume, pan, val } = faders.get(id);
      for (const control of [m, solo, volume, pan])
        control.disabled = !active.has(id);
      el.classList.toggle("off", !active.has(id) || level.mute);
      volume.value = level.level;
      pan.value = level.pan;
      val.textContent = level.level + "%";
      pan.title = "좌우 " + level.pan + " · 두 번 눌러 가운데";
      press(m, level.mute);
      press(solo, level.solo);
    }
  };
}
