import { $, node, button, icon, press } from "./ui.js";
import { levels, keyOf } from "./band-state.js";
import { time } from "./music-display.js";

const tone = [
  "#006e5c",
  "#b75535",
  "#38599a",
  "#967335",
  "#6558a0",
  "#32777c",
  "#ad425a",
  "#53743a",
  "#824583",
  "#835138",
  "#396077",
  "#8b5b08",
];
const number = (i) => String(i + 1).padStart(2, "0");
const roleTips = {
  lead: "이 허밍의 음역과 호흡을 바탕으로 다른 악기가 따라와요.",
  take: "따로 넣은 허밍이에요. 다시 편성해도 유지돼요.",
  mirror: "주선율의 음표와 시간을 그대로 따라가요.",
  reply: "주선율이 쉬거나 길게 이어지는 곳에서 짧게 응답해요.",
  base: "구절의 주요 음을 낮은 음역에서 받쳐 줘요.",
  held: "주선율에서 길게 부른 음을 골라 함께 연주해요.",
  short: "주선율에서 짧게 부른 음만 골라 연주해요.",
  share: "구간 분담을 맡은 악기끼리 허밍을 나눠서 차례로 연주해요.",
  beat: "주선율의 장단에 맞춘 연주예요. 장단 설정에 따라 쉴 수 있어요.",
};

export function choices(info, lead) {
  const list = [];
  for (const [key, item] of Object.entries(info.instruments)) {
    if (lead && item.drum) continue;
    list.push([key, item, item.group + (item.drum ? " · 타악" : " · 선율")]);
  }
  return list;
}

function instrument(info, layer, index, change) {
  const select = node("select");
  select.setAttribute("aria-label", number(index) + "번 악기");
  const groups = new Map();
  for (const [key, item, group] of choices(info, index === 0)) {
    if (!groups.has(group)) {
      const el = node("optgroup");
      el.label = group;
      select.add(el);
      groups.set(group, el);
    }
    const option = new Option(
      item.name + (item.ready ? "" : " · 음원 필요"),
      key,
    );
    option.disabled = !item.ready;
    groups.get(group).append(option);
  }
  select.value = layer.patch;
  select.onchange = () => change(select.value);
  return select;
}

function chart(canvas, events, length, i, drum) {
  const ctx = canvas.getContext("2d");
  const { width: w, height: h } = canvas;
  const x = (ms) => (ms * w) / length;
  ctx.fillStyle = "#dce6e1";
  for (let j = 1; j < length / 1000; j++)
    ctx.fillRect(x(j * 1000), 0, j % 5 === 0 ? 3 : 1, h);
  if (!events.length) {
    ctx.fillStyle = "#606e68";
    ctx.font = "24px sans-serif";
    ctx.fillText("쉼", 16, h * 0.6);
    return;
  }
  const pitches = events.map((e) => e[2]);
  const lo = Math.min(...pitches),
    hi = Math.max(...pitches),
    range = Math.max(6, hi - lo);
  ctx.fillStyle = tone[i % tone.length];
  for (const [at, duration, pitch, velocity] of events) {
    ctx.globalAlpha = 0.46 + velocity * 0.004;
    const y = h / 2 - ((pitch - (lo + hi) * 0.5) / range) * (h - 24);
    const height = drum ? 5 + (velocity / 128) * (h - 12) : 11;
    ctx.fillRect(
      x(at),
      drum ? (h - height) * 0.5 : y - 5.5,
      drum ? 6 : Math.max(4, x(duration) - 2),
      height,
    );
  }
  ctx.globalAlpha = 1;
}

export function drawTracks(room) {
  const { band, meta } = room.state;
  const root = $("bandTracks");
  const fragment = document.createDocumentFragment();
  band.layers.forEach((p, i) => {
    const item = node("li");
    const name = room.info.instruments[p.patch];
    const id = number(i);
    const title = id + " " + name.name;
    const edit = () => {
      room.select(i);
      if (matchMedia("(max-width: 940px)").matches) {
        $("bandDetail").focus({ preventScroll: true });
        $("bandDetail").scrollIntoView({ block: "start" });
      }
    };
    const select = button(id, edit, "bandId");
    select.setAttribute("aria-label", title + " 편집");
    select.style.setProperty("--desk", tone[i % tone.length]);
    const instrumentBox = node("div", undefined, "bandName");
    const label =
      room.info.roles[p.role] +
      (p.score?.title ? " · " + p.score.title : p.locked ? " · 고정" : "");
    const badge = button(label, edit, "bandBadge");
    badge.title = title + " 편집 · " + label;
    instrumentBox.append(
      instrument(room.info, p, i, (key) => room.instrument(i, key)),
      badge,
    );
    const line = node("button", undefined, "bandChart");
    line.setAttribute("aria-label", title + " 시간 위치 선택");
    const canvas = node("canvas");
    canvas.width = 1050;
    canvas.height = 90;
    chart(canvas, meta.tracks[i], meta.duration + 1650, i, name.drum);
    line.append(canvas, node("i"));
    line.title = title + " · " + meta.tracks[i].length + "음";
    line.onclick = (event) => {
      room.select(i);
      if (!event.detail || !room.player.rendered) return;
      const rect = line.getBoundingClientRect();
      room.player.seek(
        Math.max(0, (event.clientX - rect.left) / rect.width) *
          room.player.length,
      );
    };
    const strip = node("div", undefined, "bandStrip");
    for (const [key, symbol, label] of [
      ["mute", "M", "음소거"],
      ["solo", "S", "단독 재생"],
    ]) {
      const b = button(symbol, () => room.toggle(i, key), "bandSwitch");
      b.dataset.key = key;
      b.title = title + " " + label;
      b.setAttribute("aria-label", b.title);
      strip.append(b);
    }
    const gain = node("input");
    gain.type = "range";
    gain.min = 0;
    gain.max = 120;
    gain.value = p.gain;
    gain.setAttribute("aria-label", title + " 음량");
    gain.oninput = () => room.fader(i, "gain", +gain.value);
    gain.onchange = () => room.finishFader();
    strip.append(gain, node("output", String(p.gain)));
    item.append(select, instrumentBox, line, strip);
    item.addEventListener("click", () => {
      if (room.state === null) return;
      room.select(i);
    });
    fragment.append(item);
  });
  root.replaceChildren(fragment);
}

export function reflectTracks(room) {
  const { layers } = room.state.band;
  const { mix } = levels(layers);
  const rows = [...$("bandTracks").children];
  rows.forEach((row, i) => {
    const p = layers[i];
    row.classList.toggle(
      "silent",
      !mix[keyOf(i)] || !room.state.meta.tracks[i].length,
    );
    row.classList.toggle("chosen", i === room.index);
    press(row.querySelector(".bandId"), i === room.index);
    for (const b of row.querySelectorAll("[data-key]"))
      press(b, p[b.dataset.key]);
    row.querySelector("output").textContent = p.gain;
    row.querySelector('input[type="range"]').value = p.gain;
  });
  $("bandLineup").disabled =
    layers.filter((p) => p.locked || p.score).length >= room.info.limit;
  $("bandCount").textContent =
    layers.length + " / " + room.info.limit + " 트랙";
  $("bandAdd").disabled =
    $("bandImport").disabled =
    $("bandDuplicate").disabled =
      layers.length >= room.info.limit;
}

export function inspector(room) {
  const { layers } = room.state.band;
  const i = room.index;
  const p = layers[i],
    item = room.info.instruments[p.patch];
  const take = p.role === "take";
  $("bandSelected").textContent = number(i) + "  " + item.name;
  $("bandRole").replaceChildren();
  for (const [role, label] of Object.entries(room.info.roles)) {
    if (
      p.score
        ? role !== p.role
        : ["take", "lead"].includes(role) || (role === "beat" && !item.drum)
    )
      continue;
    $("bandRole").add(new Option(label, role));
  }
  $("bandRole").value = p.role;
  $("bandRole").disabled = !!p.score;
  $("bandProtection").hidden = take;
  $("bandLock").checked = p.locked;
  $("bandPan").value = p.pan;
  $("bandSide").textContent = panLabel(p.pan);
  $("bandListen").hidden = !room.state.inputs[i];
  $("bandRecordAction").textContent = p.score ? "다시 녹음" : "이 악기 녹음";
  $("bandSource").textContent = p.score?.title || "주선율에 연결됨";
  $("bandDescription").textContent = room.state.meta.tracks[i].length
    ? roleTips[p.role]
    : "여기서는 쉬고 있어요. 역할이나 장단을 바꾸거나 다른 허밍을 넣으세요.";
  $("bandMain").disabled = !take || item.drum;
  $("bandRemove").disabled = !i;
  $("bandEdit").disabled = !p.score;
  $("bandCurrent").disabled = !room.current();
  $("bandTiming").hidden = !i;
  $("bandSync").disabled = !take;
  $("bandSync").value = p.sync;
  $("bandOffset").value = p.offset;
  $("bandGuideLabel").hidden = layers.length === 1;
  $("bandGuide").disabled = !room.player.rendered;
  $("bandGuideHint").hidden = !$("bandGuide").checked;
  $("bandSavePart").disabled = $("bandSaveStem").disabled =
    !room.state.meta.tracks[i].length;
  $("bandReference").hidden = !room.state.inputs[0];
}

export function panLabel(value) {
  return value === 0
    ? "중앙"
    : (value < 0 ? "왼쪽 " : "오른쪽 ") + Math.abs(value);
}

export function paintTime(room, sec, playing) {
  const pos = room.player?.length || 0;
  if (room.playing !== playing) {
    room.playing = playing;
    const el = $("bandPlay");
    el.setAttribute("aria-label", (el.title = playing ? "일시정지" : "재생"));
    icon(el, playing ? "pause" : "play");
  }
  $("bandClock").textContent = time(sec);
  $("bandSeek").value = Math.round(sec * 1000);
  $("bandTracks").style.setProperty(
    "--at",
    (pos ? (sec / pos) * 100 : 0) + "%",
  );
}
