import { $, node, button, icon, press } from "./ui.js";
import { levels, keyOf } from "./band-state.js";
import { mark } from "./band-art.js";
import {
  hasInput,
  hasMelody,
  readyToFill,
  playable,
  protectedTail,
  replaceBacking,
  rowId as number,
  vacant,
} from "./band-seats.js";
import { clamp, pitchName } from "./music-display.js";

const tone = [
  "#006e5c",
  "#a64628",
  "#38599a",
  "#856124",
  "#6558a0",
  "#32777c",
  "#ad425a",
  "#53743a",
  "#824583",
  "#835138",
  "#396077",
  "#8b5b08",
];

const roleTips = {
  empty: "이 줄에서 녹음하거나 파일을 넣으면 이 악기로 들을 수 있어요.",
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
  const group = (item) => (item.group === "국악" ? 0 : 2) + Number(item.drum);
  return list.sort((a, b) => group(a[1]) - group(b[1]));
}

export function instrument(info, layer, index, change) {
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
  ctx.fillStyle = "#18353317";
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

export function syncHint(state, i) {
  const result = state.meta.alignment?.[keyOf(i)];
  if (!result || !hasMelody(state.band)) return "";
  if (!result.matches) return "공통 박자가 부족해 녹음한 시간을 유지했어요.";
  if (!result.maxShift) return "이미 주선율과 박자가 맞아요.";
  return (
    "주선율과 겹치는 " +
    result.matches +
    "곳을 최대 " +
    result.maxShift +
    "ms 맞췄어요."
  );
}

export function reflectBalance(band) {
  press($("bandBlend"), !!band.blend);
  $("bandBlendState").textContent = band.blend ? "켜짐" : "꺼짐";
  $("bandBalance").hidden = !band.layers.some(
    (p) => !p.auto_mix && p.role !== "empty" && !p.locked && p.gain > 0,
  );
}

export function drawHeader(room) {
  const { band, meta } = room.state;
  const active = hasInput(band),
    lead = hasMelody(band);
  const dense = band.layers.length > 8;
  room.dialog.classList.toggle("populated", active);
  room.dialog.classList.toggle("dense", dense);
  $("bandWelcome").hidden = active;
  // A single undo/redo group follows the active toolbar. Keeping it in
  // the flex flow also leaves space for translated buttons on tiny screens.
  const history = $("bandHistory");
  const bar = active ? $("bandClear").parentElement : $("bandActions");
  if (history.parentElement !== bar)
    bar.insertBefore(history, active ? $("bandClear") : null);
  $("bandStartMic").disabled = $("bandStartFile").disabled = false;
  $("bandFile").hidden = active;
  $("bandSave").hidden = false;
  reflectBalance(band);
  $("bandBlend").hidden = $("bandOverview").hidden = room.lesson.active;
  document.querySelector(".bandPlay").hidden = !active;
  document.querySelector(".bandDelivery").hidden = !active;
  document.querySelector(".bandFoot").hidden = !active;
  document.querySelector(".bandArrange").hidden = !lead;
  $("bandRecommend").lastChild.textContent = room.auto
    ? "다시 편성"
    : "반주 켜고 편성";
  document.querySelector(".bandExamples").hidden = active;
  $("bandImport").hidden = !active;
  $("bandImport").lastChild.textContent = replaceBacking(band)
    ? "반주에 파일 넣기"
    : "여러 파일 넣기";
  if (!active) {
    $("bandTools").setAttribute("aria-expanded", "false");
    $("bandMixer").setAttribute("aria-expanded", "false");
  }
  $("bandGuideToggle").hidden = !active || band.layers.length < 2;
  $("bandConcert").hidden = !lead || room.lesson.active;
  const count = band.layers.length;
  const all = meta.tracks.filter((t) => t.length).length;
  const recordings = band.layers.filter((p) => p.score).length;
  const empty = band.layers.filter((p) => p.role === "empty").length;
  const backing = count - recordings - empty;
  $("bandCount").textContent = active
    ? "허밍 " +
      recordings +
      "개 · " +
      (room.auto ? "반주 " + backing + "개" : "개별 연주")
    : count + " / " + room.info.limit + " 트랙";
  const stats = ["허밍 " + recordings + "개"];
  if (backing) stats.push((room.auto ? "반주 " : "반주 끔 ") + backing + "개");
  if (empty) stats.push("빈 줄 " + empty + "개");
  stats.push(all + "개 악기 연주");
  $("bandStats").textContent = active
    ? stats.join(" · ")
    : count + "개 악기 선택 · 최대 " + room.info.limit + "트랙";
  $("bandLineup").lastChild.textContent = active
    ? "반주 악기 고르기"
    : "직접 고르기";
  $("bandLineup").hidden = active && (!lead || !room.auto);
  for (const el of $("bandSizes").children) {
    const n = +el.dataset.size;
    press(el, n === count);
    el.disabled = protectedTail(band, n);
    el.title = el.disabled
      ? "연주가 있는 트랙을 먼저 비워 주세요."
      : n + "개 악기로 바꾸기";
  }
  const ruler = $("bandRuler");
  ruler.replaceChildren();
  if (!active)
    ruler.append(
      node("span", "낮음"),
      node("span", "악기 음역"),
      node("span", "높음"),
    );
  else {
    const duration = (meta.duration + 1650) / 1000;
    for (let i = 0; i < 5; i++) {
      const t = (i * duration) / 4;
      ruler.append(node("span", t.toFixed(i ? 1 : 0) + "초"));
    }
  }
}

export function updateMode(room) {
  const { band } = room.state;
  const lead = hasMelody(band);
  const linked = band.layers.filter((p) => !p.score && p.role !== "empty");
  let target;
  if (!hasInput(band)) {
    const i = room.auto ? 0 : room.index;
    const name = room.info.instruments[band.layers[i].patch].name;
    target = i + 1 + "번 " + name;
    $("bandWelcome").dataset.index = i;
    $("bandHeading").textContent = room.auto
      ? "허밍 한 소절로 만드는 합주"
      : "악기마다 다른 허밍을 담아 보세요";
    $("bandIntro").textContent =
      room.auto && band.layers.length > 1
        ? target +
          "에 가락을 넣으면 다른 " +
          (band.layers.length - 1) +
          "개 악기가 반주해요."
        : target + "에 담을 허밍을 녹음하거나 파일을 열어 보세요.";
    $("bandStartMic").title = target + "에 허밍 녹음 · 최대 30초";
    $("bandStartFile").title = target + "에 허밍 파일 넣기 · 최대 30초";
  }
  press($("bandAuto"), room.auto);
  press($("bandSeparate"), !room.auto);
  $("bandFill").hidden = !room.auto || !readyToFill(band).length;
  let description;
  if (!lead && room.auto)
    description =
      "악기 이름을 눌러 바꿔 보세요. 각 줄에 다른 허밍도 넣을 수 있어요.";
  else if (target && !room.auto && band.layers.length > 8)
    description =
      target +
      "에 입력해요. 다른 악기에는 그 줄의 녹음이나 파일 버튼으로 넣으세요.";
  else if (!room.auto)
    description = linked.length
      ? "반주를 껐어요. 직접 넣은 허밍만 들려요. 자동 반주를 누르면 다시 켜져요."
      : "녹음하거나 파일을 넣은 악기만 연주해요. 어느 줄부터 시작해도 돼요.";
  else if (linked.length)
    description = "반주에 다른 허밍을 넣으면 그 악기만 바뀌어요.";
  else description = "악기를 추가하면 1번 주선율에 맞춰 연주해요.";
  $("bandModeInfo").textContent = description;
}

function control(label, description, action, cls, svg) {
  const b = button(label, action, cls);
  if (svg) icon(b, svg);
  b.setAttribute("aria-label", description);
  b.title = description;
  return b;
}

function origin(room, p, i) {
  const linked = p.role !== "empty" && !p.score;
  if (!i) return ["main", "주선율"];
  if (p.score) return ["take", "개별 허밍"];
  if (linked)
    return room.auto
      ? ["auto", "반주 · " + room.info.roles[p.role]]
      : ["wait", "반주 꺼짐"];
  return [
    "wait",
    room.auto && !hasMelody(room.state.band) ? "반주 대기" : "빈 트랙",
  ];
}

// Keep every instrument on one keyboard scale so changing a row or
// adding a lower voice never moves the reference points on other rows.
function register(info) {
  const field = node("div", undefined, "bandRegister");
  if (!info.range) {
    field.append(
      node("span", info.drum ? "타악기 · 허밍의 박자로 연주" : info.group),
    );
    return field;
  }
  const [low, high] = info.range;
  const rail = node("i");
  // A0 to C8 inclusive.
  rail.style.setProperty("--from", ((low - 21) / 88) * 100 + "%");
  rail.style.setProperty("--span", ((high - low + 1) / 88) * 100 + "%");
  field.append(
    node("span", pitchName(low)),
    rail,
    node("span", pitchName(high)),
  );
  field.title =
    info.name + " 연주 음역 · " + pitchName(low) + " – " + pitchName(high);
  field.setAttribute("role", "img");
  field.setAttribute("aria-label", field.title);
  return field;
}

function timeline(room, p, i, info, title) {
  const events = room.state.meta.tracks[i];
  if (p.role === "empty" || (!room.auto && !p.score)) {
    const message = !i
      ? "주선율 파일 놓기"
      : info.drum
        ? "허밍의 박자로 연주"
        : "이 악기에 파일 놓기";
    const add = control(
      message,
      title + " " + message + " · 허밍 파일 선택",
      () => room.rowAction(i, "file"),
      "dropSpace",
      "folder",
    );
    return add;
  }
  const line = control(
    "",
    title + " 시간 위치 선택",
    (event) => {
      room.single.stop();
      room.clip.stop();
      room.select(i);
      if (!room.player.rendered) return;
      if (!event.detail) {
        $("bandSeek").focus();
        return;
      }
      const rect = line.getBoundingClientRect();
      room.player.seek(
        Math.max(0, (event.clientX - rect.left) / rect.width) *
          room.player.length,
      );
    },
    "bandChart",
  );
  const canvas = node("canvas");
  canvas.width = 1050;
  canvas.height = 90;
  chart(canvas, events, room.state.meta.duration + 1650, i, info.drum);
  line.append(canvas, node("i"));
  line.title = title + " · " + events.length + "음 · 클릭한 위치로 이동";
  line.setAttribute("aria-description", "Enter로 재생 위치 막대로 이동");
  if (!events.length) {
    const message = node(
      "span",
      "이 구간은 쉼 · 허밍을 넣어 보세요",
      "restLabel",
    );
    line.append(message);
    line.setAttribute("aria-label", title + " " + message.textContent);
  }
  return line;
}

function mixControls(room, p, i, title) {
  const sound = !!room.state.meta.tracks[i].length;
  const strip = node("div", undefined, "bandStrip");
  const listen = control(
    "듣기",
    title + " 악기만 듣기",
    () => room.rowAction(i, "listen"),
    "listenOne",
    "play",
  );
  listen.title = title + " 한 악기만 처음부터 들어요. 합주 설정은 그대로예요.";
  listen.dataset.action = "listen";
  press(listen, false);
  const sliders = node("div", undefined, "bandLevels");
  strip.append(listen, sliders);
  for (const [key, symbol, label] of [
    ["mute", "음소거", "음소거"],
    ["solo", "단독", "단독 재생"],
  ]) {
    const b = control(
      symbol,
      title + " " + label,
      () => room.toggle(i, key),
      "bandSwitch",
    );
    b.title =
      key === "solo"
        ? "‘단독’을 켠 악기만 합주에서 연주해요."
        : "합주에서 이 악기를 끄거나 켜요.";
    b.dataset.key = key;
    b.disabled = !sound;
    sliders.append(b);
  }
  const level = node("input");
  level.type = "range";
  level.min = 0;
  level.max = 120;
  level.value = p.gain;
  level.disabled = !sound;
  level.setAttribute("aria-label", title + " 음량");
  level.oninput = () => room.fader(i, "gain", +level.value);
  level.onchange = () => room.finishFader();
  sliders.append(level, node("output", String(p.gain)));
  return strip;
}

export function drawTracks(room) {
  const { band, inputs } = room.state;
  const active = hasInput(band);
  const root = $("bandTracks");
  // Park the single shared editor outside the list while rebuilding rows.
  if (root.contains($("bandDetail")))
    document.querySelector(".bandWorkspace").append($("bandDetail"));
  const fragment = document.createDocumentFragment();
  band.layers.forEach((p, i) => {
    const item = node("li");
    const info = room.info.instruments[p.patch],
      id = number(i);
    const title = id + " " + info.name;
    const [role, label] = origin(room, p, i);
    item.dataset.index = i;
    item.dataset.source = role;
    item.style.setProperty("--desk", tone[i % tone.length]);
    const edit = () => room.showSettings(!room.details || room.index !== i, i);
    const name = node("div", undefined, "bandName");
    const numberButton = control(id, title + " 편집", edit, "bandId");
    const art = node("span", undefined, "patchArt");
    art.append(mark(p.patch, info.drum));
    const patch = instrument(room.info, p, i, (key) => room.instrument(i, key));
    patch.title = title + " · 악기 바꾸기";
    name.append(numberButton, art, patch);
    if (active) {
      const short = control(
        info.name,
        title + " 편집 보기",
        edit,
        "overviewName",
      );
      name.append(short);
    }
    const badge = control("", title + " " + label + " 설정", edit, "bandBadge");
    badge.append(node("b", label));
    if (p.score) {
      const subtitle = p.score.title || "내 허밍";
      badge.append(node("span", subtitle));
      badge.title = title + " · " + label + " · " + subtitle;
      badge.removeAttribute("aria-label");
      badge.setAttribute("aria-description", title + " 트랙 설정");
    }
    const actions = node("div", undefined, "takeActions");
    for (const [action, iconName, text, hint] of [
      [
        "record",
        "mic",
        p.score ? "재녹음" : "녹음",
        p.score ? "허밍 재녹음" : "허밍 녹음",
      ],
      ["file", "folder", "파일", p.score ? "허밍 파일 교체" : "허밍 파일 넣기"],
    ]) {
      const b = control(
        text,
        title + " " + hint,
        () => room.rowAction(i, action),
        "row" + iconName,
        iconName,
      );
      b.dataset.action = action;
      if (!i && action === "record") b.id = "bandRecord";
      actions.append(b);
    }
    if (active && inputs[i]) {
      const raw = control(
        "원음",
        title + " 허밍 원음 듣기",
        () => room.rowAction(i, "raw"),
        "hearRaw",
        "wave",
      );
      raw.dataset.action = "raw";
      press(raw, false);
      actions.append(raw);
    }
    const settings = control(
      "설정",
      title + " 트랙 설정",
      edit,
      "trackSettings",
      "mix",
    );
    settings.setAttribute("aria-controls", "bandDetail");
    const chart = active ? timeline(room, p, i, info, title) : register(info);
    item.append(name, badge, chart, actions);
    if (active) item.append(mixControls(room, p, i, title));
    item.append(settings);
    fragment.append(item);
  });
  root.replaceChildren(fragment);
}

export function reflectAudition(room, kind) {
  cancelAnimationFrame(room.clipFrame);
  const rows = $("bandTracks");
  for (const row of rows.querySelectorAll(".audition")) {
    row.classList.remove("audition");
    row.style.removeProperty("--clipAt");
  }
  if (kind === "listen") {
    const row = rows.children[room.index];
    row.classList.add("audition");
    const tick = () => {
      if (!room.single.source) return;
      const at = room.player.ctx.currentTime - room.single.startedAt;
      row.style.setProperty(
        "--clipAt",
        clamp(at / room.player.length, 0, 1) * 100 + "%",
      );
      room.clipFrame = requestAnimationFrame(tick);
    };
    tick();
  }
  for (const b of $("bandTracks").querySelectorAll(".listenOne,.hearRaw")) {
    const on =
      kind === b.dataset.action &&
      +b.closest("li").dataset.index === room.index;
    press(b, on);
    b.dataset.idle ??= b.getAttribute("aria-label");
    b.setAttribute("aria-label", b.dataset.idle + (on ? " 정지" : ""));
    b.textContent = on
      ? "정지"
      : b.dataset.action === "listen"
        ? "듣기"
        : "원음";
    icon(b, on ? "stop" : b.dataset.action === "listen" ? "play" : "wave");
  }
}

export function reflectTracks(room) {
  const { band, meta } = room.state;
  const { layers } = band;
  const { mix } = levels(layers, -1, false, room.auto);
  const selected = layers[room.index];
  const label =
    number(room.index) + " " + room.info.instruments[selected.patch].name;
  if ($("bandStemOption").textContent !== label + " WAV") {
    $("bandStemOption").textContent = label + " WAV";
    $("bandPartOption").textContent = label + " MIDI";
  }
  const rows = [...$("bandTracks").children];
  rows.forEach((row, i) => {
    const p = layers[i];
    const sound = !!meta.tracks[i].length;
    row.classList.toggle("silent", !mix[keyOf(i)] || !sound);
    row.classList.toggle("chosen", i === room.index);
    row
      .querySelector(".trackSettings")
      .setAttribute("aria-expanded", String(room.details && i === room.index));
    press(row.querySelector(".bandId"), i === room.index);
    const strip = row.querySelector(".bandStrip");
    if (!strip) return;
    for (const b of strip.querySelectorAll("[data-key]"))
      press(b, p[b.dataset.key]);
    strip.querySelector(".listenOne").disabled = !room.ready || !sound;
    strip.querySelector("output").textContent = p.gain;
    strip.querySelector("input").value = p.gain;
  });
  $("bandLineup").disabled =
    layers.filter((p) => p.locked || p.score).length >= room.info.limit;
  $("bandAdd").disabled = $("bandDuplicate").disabled =
    layers.length >= room.info.limit;
  $("bandImport").disabled =
    layers.length >= room.info.limit && !vacant(band).length;
  $("bandImport").title = $("bandImport").disabled
    ? "모든 줄에 허밍이 있거나 고정되어 있어요. 원하는 줄의 파일 버튼을 누르세요."
    : replaceBacking(band)
      ? "바꿀 반주를 선택한 후 적용해요. 이미 넣은 허밍은 유지해요."
      : "여러 허밍을 한꺼번에 배정해요.";
  $("bandGuideToggle").disabled = !room.ready;
  $("bandGuideToggle").title = room.ready
    ? "녹음할 때 다른 악기 연주를 함께 들어요. 이어폰을 사용하세요."
    : "악기 연주가 준비되면 사용할 수 있어요.";
  const solo = layers.filter((p) => p.solo).length;
  const muted = layers.filter((p) => p.mute).length;
  $("bandMixReset").hidden = !solo && !muted;
  $("bandMixReset").lastChild.textContent =
    (solo ? "단독 " + solo : "음소거 " + muted) + " · 전체 듣기";
}

export function showDetail(room) {
  const panel = $("bandDetail");
  const row = $("bandTracks").children[room.index];
  panel.hidden = !room.details;
  if (room.details && row && panel.parentElement !== row) row.append(panel);
  for (const b of $("bandTracks").querySelectorAll(".trackSettings"))
    b.setAttribute("aria-expanded", String(room.details && row.contains(b)));
}
// Applying an edit temporarily disables the fieldset and may replace its
// entire list. Leave a keyboard user on the equivalent control afterwards,
// unless focus has deliberately moved to a dialog or a different workspace.
export function focusAfterEdit(room) {
  const source = document.activeElement;
  const row = source?.closest("#bandTracks > li");
  const wasEmpty = !room.state || !hasInput(room.state.band);
  const index = row?.dataset.index;
  const selector = source?.matches(".bandName select")
    ? ".bandName select"
    : source?.dataset.action
      ? '[data-action="' + source.dataset.action + '"]'
      : null;
  return () => {
    if (
      !room.dialog.open ||
      !room.state ||
      !room.info ||
      (document.activeElement !== document.body &&
        document.activeElement !== source &&
        document.activeElement !== room.dialog)
    )
      return;
    const empty = !hasInput(room.state.band);
    if (room.lesson.active) return;
    let target;
    if (wasEmpty !== empty) {
      target = empty ? $("bandStartMic") : $("bandPlay");
    } else if (
      source?.isConnected &&
      source.matches("button, select, input") &&
      source.getClientRects().length
    ) {
      target = source;
    } else if (selector && row) {
      target = $("bandTracks").children[index]?.querySelector(selector);
    } else if (row) {
      target =
        $("bandTracks").children[room.index]?.querySelector(".trackSettings");
    }
    target?.focus({ preventScroll: true });
  };
}

export function focusSettings(room, open) {
  const row = $("bandTracks").children[room.index];
  const el = open ? $("bandDetail") : row.querySelector(".trackSettings");
  el.focus({ preventScroll: true });
  const rect = el.getBoundingClientRect();
  const top =
    document.querySelector(".bandPlay").getBoundingClientRect().height + 12;
  if (rect.bottom > innerHeight - 15 || rect.top < top)
    el.scrollIntoView({
      block: rect.height > innerHeight - top - 15 ? "start" : "nearest",
    });
}

export function inspector(room) {
  const { layers } = room.state.band;
  const i = room.index;
  const p = layers[i],
    item = room.info.instruments[p.patch];
  const take = p.role === "take";
  const filled = p.role !== "empty";
  const lead = hasMelody(room.state.band);
  $("bandErase").disabled = !i || !filled;
  $("bandRelink").disabled = !room.auto || !i || !lead || (filled && !take);
  $("bandTiming").hidden = !i || !filled;
  $("bandCurrent").hidden = !room.current();
  $("bandGuideLabel").hidden = !playable(room.state) || layers.length < 2;
  $("bandEdit").hidden = !p.score;
  $("bandMain").hidden = !take || item.drum;
  $("bandProtection").hidden = take || !filled;
  showDetail(room);
  $("bandSelected").textContent = number(i) + " " + item.name;
  $("bandRole").replaceChildren();
  for (const [role, label] of Object.entries(room.info.roles)) {
    if (
      p.score || !filled
        ? role !== p.role
        : ["take", "lead", "empty"].includes(role) ||
          (role === "beat" && !item.drum)
    )
      continue;
    $("bandRole").add(new Option(label, role));
  }
  $("bandRole").value = p.role;
  $("bandRole").disabled = !!p.score || !filled;

  $("bandLock").checked = p.locked;
  $("bandPan").value = p.pan;
  $("bandSide").textContent = panLabel(p.pan);
  $("bandListen").hidden = !room.state.inputs[i];
  $("bandRecordAction").textContent = p.score ? "다시 녹음" : "이 악기 녹음";
  $("bandSource").textContent =
    p.score?.title || (filled ? "주선율에 연결됨" : "아직 허밍이 없어요");
  $("bandSwap").lastChild.textContent = filled ? "파일 교체" : "파일 넣기";
  $("bandDescription").textContent =
    !room.auto && !p.score && filled
      ? "자동 반주를 누르면 이 역할로 다시 연주해요."
      : !filled || room.state.meta.tracks[i].length
        ? [roleTips[p.role], syncHint(room.state, i)].filter(Boolean).join(" ")
        : "여기서는 쉬고 있어요. 역할이나 장단을 바꾸거나 다른 허밍을 넣으세요.";
  $("bandMain").disabled = !take || item.drum;
  $("bandRemove").disabled = !i;
  $("bandEdit").disabled = !p.score;
  $("bandCurrent").disabled = !room.current();

  $("bandSync").disabled = !take || !lead;
  $("bandSync").value = p.sync;
  $("bandOffset").value = p.offset;

  $("bandGuide").disabled = !room.ready;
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
  const waiting = !playing && !!room.waitPlay;
  if (
    room.playing !== playing ||
    room.waiting !== waiting ||
    room.listening !== room.hear
  ) {
    room.playing = playing;
    room.listening = room.hear;
    room.waiting = waiting;
    if (playing && !room.mic.dialog.open) room.lesson?.playing();
    const el = $("bandPlay");
    const label = playing
      ? "일시정지"
      : waiting
        ? "재생 취소"
        : room.hear === "hum"
          ? "허밍 재생"
          : "합주 재생";
    el.title = playing || waiting ? label : "재생";
    $("bandPlayLabel").textContent = label;
    el.setAttribute("aria-label", label);
    icon(el, playing || waiting ? "pause" : "play");
  }
  room.monitor.position(room, sec, playing);
}
