import {
  saveFile,
  notices,
  $,
  all,
  button,
  cover,
  icon,
  node,
  press,
  row,
  tile,
} from "./ui.js";
import { Roll, clamp, keys, pitchName, sections, shades } from "./roll.js";
import { Player } from "./player.js";
import { partNotes, editPatch, patchBar, rollData } from "./parts.js";

const state = {
  data: null,
  info: null,
  selected: 0,
  bar: 0,
  dirty: false,
  locked: false,
  undo: [],
  redo: [],
  token: "",
  running: null,
  loop: null,
  part: "lead",
  line: [],
  lyricDraft: false,
  variation: 0,
};
const song = () => state.data.song;
const lead = () => state.part === "lead";
const line = () => (lead() ? song().notes : state.line);
const patch = () => state.info.patches[state.part];
const note = () => line()[state.selected];
const width = () => song().meter * 4;
const end = () => song().bars.length * width();
const fieldIds = [
  "syllable",
  "phonetic",
  "pitch",
  "at",
  "length",
  "velocity",
  "vibrato",
  "slide",
];
const sliders = ["velocity", "vibrato", "slide"];
const draftKey = "sori-studio-tab";
let protectDraft = false;
let storageFailure = false;
const transport = new Player(showTime, () => {
  transport.seek(0);
  paintTransport();
});
const roll = new Roll({
  currentBar: () => state.bar,
  select: (index, audition) => select(index, audition),
  seek: (at, reveal) => jump(at, reveal),
  bar: (index) => {
    state.bar = index;
    roll.invalidate();
    editBar();
  },
  hear: (pitch) => transport.hear(pitch).catch(fail),
  add: (at, pitch) => addNote(at, pitch),
  remove: (index) => removeNote(index),
  edit: (i, n) =>
    !lead()
      ? modifyPart(i, n)
      : change(
          (s) => {
            s.notes[i] = n;
          },
          { selected: i },
        ),
});

const notice = notices($("toast"), "error", 3300, 6000);
const say = notice.show;
function fail(e) {
  const message = e instanceof Error ? e.message : String(e);
  const text =
    !message || message === "Failed to fetch" || message === "Load failed"
      ? "로컬 앱에 연결할 수 없어요. 소리이음을 다시 실행해 주세요."
      : message;
  if ($("modal").open && $("body").querySelector(".error")) {
    $("body").querySelector(".error").textContent = text;
  } else say(text, true);
}
async function api(path, body, binary = false, signal) {
  const request =
    body === undefined
      ? { signal }
      : {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Sorieum": "1" },
          body: JSON.stringify(body),
          signal,
        };
  const response = await fetch("/api/studio/" + path, request);
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    const reason = {
      origin: "현재 주소에서 다시 접속해 주세요.",
      size: "파일이 너무 커요.",
      settings: "입력을 확인해 주세요.",
    }[data.error];
    throw Error(reason || data.error || "요청을 처리하지 못했어요.");
  }
  return binary ? response : response.json();
}
function show(title, children, cls = "") {
  $("modal").className = cls;
  $("heading").textContent = title;
  $("body").replaceChildren(...children, node("div", "", "error"));
  if (!$("modal").open) $("modal").showModal();
}
const close = () => $("modal").close();
function modalAction(text, action, cls = "primary") {
  return button(
    text,
    async (e) => {
      const el = e.currentTarget;
      el.disabled = true;
      try {
        await action();
        close();
      } catch (error) {
        fail(error);
      } finally {
        el.disabled = false;
      }
    },
    cls,
  );
}
function labeled(text, control) {
  const wrap = node("label", text);
  wrap.append(control);
  return wrap;
}
function number(value, min, max) {
  const el = node("input");
  el.type = "number";
  el.min = min;
  el.max = max;
  el.value = value;
  return el;
}
function dropdown(items, value) {
  const s = node("select");
  for (const [id, title] of Object.entries(items))
    s.append(new Option(title, id));
  s.value = value;
  return s;
}
function link(name, href) {
  const a = node("a", name);
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}
const format = (t) =>
  [Math.floor(t / 60), Math.floor(t % 60)]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
const snapshot = () => ({
  song: song(),
  selected: state.selected,
  part: state.part,
  bar: state.bar,
  lyrics: $("lyrics").value,
  draft: state.lyricDraft,
});
function draft() {
  notice.refresh();
  if (!state.data) return;
  if (!protectDraft) {
    try {
      if (state.dirty || state.lyricDraft)
        sessionStorage.setItem(draftKey, JSON.stringify(snapshot()));
      else sessionStorage.removeItem(draftKey);
      storageFailure = false;
    } catch {
      if (!storageFailure)
        say(
          "탭에 임시 보관할 수 없어요. 닫기 전에 프로젝트 파일로 저장하세요.",
          true,
        );
      storageFailure = true;
    }
  }
  $("saved").classList.toggle("pending", state.dirty || state.lyricDraft);
  $("saved").title =
    protectDraft || storageFailure
      ? "이 탭의 임시 보관이 중단됐어요. 현재 곡을 파일로 저장해 주세요."
      : state.lyricDraft
        ? "가사 초안이 아직 적용되지 않았어요."
        : state.dirty
          ? "현재 탭에 임시 보관 중"
          : "편집 전 또는 파일로 저장됨";
}
function lyricText(s) {
  if (s.lead !== "singer" && s.notes.every((n) => n.lyric === "라")) return "";
  const lines = [];
  let prev,
    section = "",
    start = 0;
  for (const n of s.notes) {
    const b = s.bars[Math.floor(n.at / (s.meter * 4))];
    if (
      b.section !== section ||
      !prev ||
      n.at > prev.at + prev.length ||
      (n.word && n.at - start >= s.meter * 8)
    ) {
      if (
        b.section !== section &&
        ["verse", "lift", "chorus", "bridge"].includes(b.section)
      )
        lines.push("[" + sections[b.section] + "]");
      lines.push("");
      start = n.at;
    }
    lines[lines.length - 1] += (n.word && lines.at(-1) ? " " : "") + n.lyric;
    prev = n;
    section = b.section;
  }
  return lines.join("\n");
}
// Examples are opt-in drafts. Never replace a lyric the user has started.
const exampleVerses = new Map([
  [
    "바람길",
    [
      37,
      "바람아 내 맘을 전해\n언덕 너머 너의 창가에\n작은 노래 불어오면\n우리 다시 만나자",
    ],
  ],
  ["잔물결", [15, "하얀 달이 뜨면\n물결을 건너와"]],
  [
    "봄마중",
    [31, "꽃피는 봄이 오면\n나비야 날아라\n따스한 햇살 따라\n우리도 나가자"],
  ],
]);
function verseForTune() {
  if (
    state.info?.patches?.[song().lead]?.bus !== "gugak" ||
    $("lyrics").value.trim()
  )
    return "";
  const draft = exampleVerses.get(song().title);
  return draft?.[0] === song().notes.length ? draft[1] : "";
}
function countLyrics() {
  const t = $("lyrics").value.replace(/\[[^\]]*\]/g, "");
  const count = (t.match(/[가-힣+]/gu) || []).length;
  $("count").textContent = `${count}자 · ${song().notes.length}음`;
  const korean = state.info?.patches?.[song().lead]?.bus === "gugak";
  const draftAvailable = Boolean(verseForTune());
  $("exampleLyrics").hidden = !draftAvailable;
  $("clearLyrics").hidden = draftAvailable;
  $("apply").textContent = korean ? "가사와 보컬" : "가사만 적용";
  if (korean) {
    $("lyricInfo").textContent = !count
      ? "한글 가사를 적으면 이 선율로 노래해요."
      : count <= song().notes.length
        ? "남는 음은 앞 글자를 이어 부를 수 있어요."
        : "가사 글자 수를 음표 수 이하로 줄여 주세요.";
    return;
  }
  $("lyricInfo").textContent = state.lyricDraft
    ? count === song().notes.length
      ? "지금 선율에 가사를 맞출 수 있어요."
      : "새 가사로 작곡하거나 음표 수에 맞춰 주세요."
    : song().lead === "singer"
      ? "한 글자에 한 음표 · +로 앞 음을 길게"
      : "가사를 비우면 기악곡을 작곡해요.";
}
function writeLyrics(value, dirty) {
  $("lyrics").value = value;
  state.lyricDraft = dirty;
  countLyrics();
}
function partOptions() {
  for (const [bus] of Object.entries(shades)) {
    const group = node("optgroup");
    group.label = state.info.channels[bus];
    for (const [id, inst] of Object.entries(state.info.patches)) {
      if (inst.bus === bus) group.append(new Option(inst.name, id));
    }
    if (group.children.length) $("part").append(group);
    if (bus === "gugak") $("lead").append(group.cloneNode(true));
  }
  $("part").onchange = () => {
    state.part = $("part").value;
    state.line = partNotes(state.data, state.part);
    const at = state.bar * width();
    const idx = line().findIndex((n) => n.at >= at);
    setSelection(idx < 0 ? 0 : idx);
    showPart(true);
    inspector();
    if (!line().length && !lead()) {
      const [a, b] = patch().range;
      roll.centerPitch(Math.round((a + b) / 2));
      say("이 악기는 아직 쉬고 있어요. 연필로 음표를 추가해 보세요.");
    }
  };
}
function showPart(reset) {
  $("part").value = state.part;
  const view = rollData(state.data, state.part, line(), patch());
  roll.set(view, state.selected, reset);
  if (reset && !view.song.notes.length && !lead()) {
    const [lo, hi] = patch().range;
    roll.centerPitch(Math.round((lo + hi) / 2));
  }
  $("fields").classList.toggle("manual", !lead());
  for (const key of ["syllable", "phonetic", "slide", "vibrato"])
    $(key).parentElement.hidden = !lead();
  const [lo, hi] = view.range;
  for (const o of $("pitch").options) {
    o.disabled = +o.value < lo || +o.value > hi;
    o.hidden = o.disabled;
  }
}
function modifyPart(index, n) {
  const part = state.part;
  if (n) {
    const [lo, hi] = patch().range;
    if (n.pitch < lo || n.pitch > hi) {
      say(
        patch().name +
          " 음역은 " +
          pitchName(lo) +
          "~" +
          pitchName(hi) +
          "예요.",
        true,
      );
      inspector();
      return;
    }
  }
  const options = { reveal: true };
  change((s) => {
    options.selected = editPatch(
      s,
      part,
      partNotes(state.data, part),
      index,
      n,
    );
  }, options);
}
function manualPart() {
  if (lead()) return;
  const inst = patch(),
    name = state.part;
  const index = state.bar;
  const pos = number(index + 1, 1, song().bars.length);
  const [a, b] = inst.range;
  const action = (op) =>
    edit(
      "validate",
      () => {
        if (!pos.value || !pos.checkValidity())
          throw Error("마디 번호를 확인해 주세요.");
        const s = structuredClone(song());
        patchBar(s, name, line(), +pos.value - 1, op);
        return { song: s };
      },
      { bar: index },
    );
  show(inst.name + " 파트", [
    node(
      "p",
      `음역 ${pitchName(a)}~${pitchName(b)} · 음표를 수정한 마디는 자동 편곡이 바뀌어도 해당 악기의 연주를 유지해요.`,
    ),
    row(labeled("편집할 마디", pos)),
    row(
      modalAction("현재 음표 고정", () => action("write"), "box"),
      modalAction("이 마디 쉼", () => action("silence"), "box"),
    ),
    modalAction("자동 편곡으로 복원", () => action("restore")),
    node(
      "p",
      "다른 악기와 주선율은 그대로예요. 수정 내용은 총보, MIDI, 합성음에 함께 반영돼요.",
    ),
  ]);
}
function setSelection(index) {
  state.selected = clamp(index, 0, Math.max(0, line().length - 1));
  if (note()) state.bar = Math.floor(note().at / width());
  roll.selected = state.selected;
}
function select(index, audition = false, reveal = false) {
  if (!state.data) return;
  setSelection(index);
  inspector();
  roll.invalidate();
  if (reveal) roll.reveal(state.selected);
  if (audition && note() && !transport.running)
    transport.hear(note().pitch).catch(fail);
}
function inspector() {
  const n = note(),
    s = song();
  $("index").textContent = `${n ? state.selected + 1 : 0} / ${line().length}`;
  $("prev").disabled = !n || state.selected === 0;
  $("next").disabled = !n || state.selected === line().length - 1;
  for (const id of ["delete", "hear", "fields"]) $(id).disabled = !n;
  $("at").max = end();
  $("length").max = width();
  $("pronounce").textContent =
    n && lead() && s.lead === "singer"
      ? `${Math.floor(n.at / width()) + 1}마디 · ${n.lyric === "+" ? "이어 부르기" : n.lyric + " → " + state.data.spoken[state.selected]}`
      : "";
  $("manual").hidden = lead();
  if (!lead()) {
    const manual = Object.hasOwn(s.bars[state.bar].parts, state.part);
    $("manual").textContent =
      `${state.bar + 1}마디 · ${manual ? "직접 편집" : "자동"}`;
    $("pronounce").textContent = patch().name;
  }
  for (const id of fieldIds) {
    const el = $(id);
    el.value = n
      ? id === "syllable"
        ? n.lyric
        : id === "at"
          ? n.at + 1
          : n[id]
      : "";
    if (sliders.includes(id))
      el.previousElementSibling.querySelector("output").textContent = n
        ? el.value
        : "";
    el.disabled =
      !n ||
      (id === "phonetic" && n.lyric === "+") ||
      (["vibrato", "slide", "phonetic"].includes(id) &&
        s.lead !== "singer" &&
        (id === "phonetic" || state.info.patches[s.lead]?.bus !== "gugak"));
  }
}
function renderState(reset = false) {
  const s = song();
  document.title = s.title + " · 소리이음";
  $("title").value = s.title;
  $("title").style.width = clamp([...s.title].length * 1.75 + 3, 8, 31) + "ch";
  $("tempo").value = s.tempo;
  $("key").textContent = keys[s.key] + (s.minor ? "m" : "");
  $("key").title =
    keys[s.key] + (s.minor ? " 단조" : " 장조") + " · 조성과 이조";
  $("meter").textContent = s.meter + "/4";
  $("lead").value = s.lead;
  $("harmony").checked = s.harmony;
  $("stats").textContent = `${s.bars.length}마디 · ${s.notes.length}음`;
  $("bar").title = `${state.bar + 1}마디의 코드와 구성 편집`;
  $("variation").lastChild.textContent = "변주 " + (state.variation + 1);
  $("sound").lastChild.textContent = "잔향 " + s.space;
  $("undo").disabled = !state.undo.length;
  $("redo").disabled = !state.redo.length;
  $("engine").lastElementChild.textContent =
    state.info.orchestra && state.info.singer
      ? "로컬 음원 준비됨"
      : "음원 설치 안내";
  $("engine")
    .querySelector(".dot")
    .classList.toggle("pending", !state.info.orchestra || !state.info.singer);
  $("banks").textContent =
    state.info.patches[s.lead]?.bus === "gugak"
      ? "국립국악원 · 44.1 kHz"
      : s.lead === "singer"
        ? "44.1 kHz · 스테레오"
        : "VSCO 2 CE · 44.1 kHz";
  for (const el of all("[data-style]")) press(el, el.dataset.style === s.style);
  paintTransport();
  mixer();
  countLyrics();
  showPart(reset);
  inspector();
  showTime(transport.position, false);
  draft();
}
function invalidate() {
  if (state.running) cancelRender();
  state.token = "";
  transport.clear();
}
function adopt(data, opts = {}, requestedLyrics) {
  const oldPosition = transport.position;
  invalidate();
  state.data = data;
  transport.sync(data);
  if (opts.reset) {
    state.loop = null;
    transport.loop = roll.loop = null;
    state.variation = song().seed;
  }
  transport.position = opts.reset
    ? 0
    : Math.min(oldPosition, transport.duration);
  if (opts.reset) state.part = "lead";
  if (opts.part && Object.hasOwn(state.info.patches, opts.part))
    state.part = opts.part;
  if (opts.part === "lead") state.part = "lead";
  state.line = partNotes(data, state.part);
  setSelection(opts.selected ?? 0);
  if (opts.bar != null) state.bar = clamp(opts.bar, 0, song().bars.length - 1);
  if (state.loop && state.loop.b > end()) state.loop = null;
  if (transport.loop && !state.loop) roll.loop = transport.loop = null;
  // Do not replace a verse typed while a previous request was running.
  const currentLyrics = $("lyrics").value;
  if (requestedLyrics !== undefined && currentLyrics !== requestedLyrics)
    writeLyrics(currentLyrics, currentLyrics !== lyricText(song()));
  else if (opts.lyrics != null) writeLyrics(opts.lyrics, opts.draft);
  else if (!state.lyricDraft || opts.replaceLyrics)
    writeLyrics(lyricText(song()), false);
  state.dirty = opts.dirty !== false;
  renderState(!!opts.reset);
  if (opts.reveal) roll.reveal(state.selected);
}
function remember() {
  state.undo.push(snapshot());
  if (state.undo.length > 64) state.undo.shift();
  state.redo = [];
}
// Serialize rapid keystrokes so validations returning out of order cannot
// overwrite newer edits. No network request leaves the loopback server.
let pending = Promise.resolve();
function enqueue(task) {
  const result = pending.then(task);
  pending = result.catch(() => {});
  return result;
}
async function edit(action, make, options = {}) {
  return enqueue(async () => {
    if (state.locked) throw Error("합성이나 저장을 마친 뒤 편집해 주세요.");
    const before = snapshot();
    const payload = make();
    const data = await api("edit/" + action, payload);
    state.undo.push(before);
    if (state.undo.length > 64) state.undo.shift();
    state.redo = [];
    adopt(data, { selected: state.selected, ...options }, before.lyrics);
  });
}
function change(mutate, options = {}) {
  return edit(
    "validate",
    () => {
      const next = structuredClone(song());
      mutate(next);
      return { song: next };
    },
    options,
  ).catch((e) => {
    renderState();
    fail(e);
  });
}
function history(back) {
  enqueue(async () => {
    if (state.locked) return;
    const [from, to] = back
      ? [state.undo, state.redo]
      : [state.redo, state.undo];
    if (!from.length) return;
    const item = from.at(-1);
    const lyrics = $("lyrics").value;
    const data = await api("edit/validate", { song: item.song });
    to.push(snapshot());
    from.pop();
    adopt(data, { ...item, reveal: true }, lyrics);
  }).catch(fail);
}
function addNote(at, pitch = 64) {
  if (!lead()) {
    const [lo, hi] = patch().range;
    if (lo === hi) pitch = lo;
    return modifyPart(-1, {
      at,
      length: Math.min(4, width() - (at % width())),
      pitch,
      velocity: 82,
    });
  }
  const s = song();
  const index = s.notes.findIndex((n) => n.at >= at);
  const after = index >= 0 ? s.notes[index].at : end();
  const before = s.notes[index < 0 ? s.notes.length - 1 : index - 1];
  if (at < 0 || at >= after || (before && before.at + before.length > at)) {
    say("주선율은 한 번에 한 음씩만 가능해요. 빈 칸을 선택해 주세요.", true);
    return;
  }
  const n = {
    at,
    length: Math.min(after - at, Math.max(roll.snap, 4)),
    pitch,
    lyric: "라",
    velocity: 86,
    word: true,
  };
  const target = index === -1 ? s.notes.length : index;
  change((x) => x.notes.splice(target, 0, n), {
    selected: target,
    reveal: true,
  });
}
function insert() {
  let at = note() ? note().at + note().length : state.bar * width();
  for (const n of line()) {
    if (n.at > at) break;
    if (n.at + n.length > at) at = n.at + n.length;
  }
  if (at >= end()) {
    say("마지막 마디에 빈 칸이 없어요. 마디 편집에서 한 마디를 추가해 주세요.");
    return;
  }
  addNote(
    at,
    note()?.pitch ??
      (lead() ? 64 : Math.round((patch().range[0] + patch().range[1]) / 2)),
  );
}
function removeNote(index) {
  if (!lead()) return modifyPart(index, null);
  if (!song().notes[index]) return;
  change(
    (s) => {
      s.notes.splice(index, 1);
      if (s.notes[index]?.lyric === "+") s.notes[index].lyric = "라";
    },
    { selected: index },
  );
}
function fieldChanged(el) {
  if (!note()) return;
  const id = el.id,
    index = state.selected;
  const key = id === "syllable" ? "lyric" : id;
  const value = ["lyric", "phonetic"].includes(key)
    ? el.value.normalize("NFC").trim()
    : (el.valueAsNumber ?? Number(el.value));
  if (key === "pitch" && !Number.isFinite(value)) {
    inspector();
    return;
  }
  const next = key === "at" ? value - 1 : value;
  if (next === note()[key]) return;
  if (!lead()) return modifyPart(index, { ...note(), [key]: next });
  change(
    (s) => {
      const n = s.notes[index];
      n[key] = next;
      if (key === "lyric") n.phonetic = "";
    },
    {
      selected:
        key === "at"
          ? song().notes.filter((n, i) => i !== index && n.at < next).length
          : index,
      reveal: true,
    },
  );
}

function paintTransport() {
  if (!state.data) return;
  $("play").title = transport.running ? "일시정지 (Space)" : "재생 (Space)";
  $("play").setAttribute("aria-label", $("play").title);
  icon($("play"), transport.running ? "pause" : "play");
  $("total").textContent = " / " + format(transport.duration);
  press($("quick"), !transport.full);
  press($("master"), transport.full);
  press($("metronome"), transport.metro);
  press($("repeat"), !!transport.loop);
  $("master").disabled = !state.token;
  $("render").querySelector("span").textContent = state.token
    ? "다시 합성"
    : song().lead === "singer"
      ? "노래 합성"
      : "악기 합성";
  $("play").disabled = !song().notes.length;
  $("render").disabled =
    !song().notes.length || !!state.running || state.locked;
  $("rendering").hidden = !state.running;
  document.querySelector(".playmode").hidden = !!state.running;
}
function showTime(time, follow) {
  if (!state.data) return;
  const tick = time / transport.step;
  roll.playhead(tick, follow);
  $("clock").textContent = format(time);
  $("seek").value = (10000 * time) / transport.duration;
  const current = song().notes.find(
    (n) => n.at <= tick && n.at + n.length > tick,
  );
  const b =
    song().bars[clamp(Math.floor(tick / width()), 0, song().bars.length - 1)];
  const where = current && song().lead === "singer" ? current.lyric : "";
  $("now").textContent =
    `${sections[b.section]}  ·  ${b.chord}  ${where ? " · " + where : ""}`;
}
function jump(at, reveal = false) {
  if (transport.loop && (at < transport.loop.a || at >= transport.loop.b))
    toggleLoop(false);
  state.bar = clamp(Math.floor(at / width()), 0, song().bars.length - 1);
  transport.seek(at * transport.step);
  inspector();
  if (reveal) roll.wrap.scrollLeft = at * roll.cell - roll.w * 0.35;
  roll.invalidate();
}
async function toggle() {
  await pending;
  if (transport.running) transport.pause();
  else if (song().notes.length) {
    await transport.open();
    transport.begin();
  }
  paintTransport();
}
function switchMode(full) {
  if (full && !state.token) return;
  const running = transport.running;
  transport.pause();
  transport.full = full;
  if (transport.position > transport.duration) transport.position = 0;
  if (running) transport.begin();
  showTime(transport.position, false);
  paintTransport();
}
function toggleLoop(on) {
  const running = transport.running;
  transport.pause();
  if (on) {
    if (!state.loop) state.loop = { a: 0, b: end() };
    transport.loop = roll.loop = state.loop;
    const [a, b] = transport.range;
    if (transport.position < a || transport.position >= b)
      transport.position = a;
  } else transport.loop = roll.loop = null;
  if (running) transport.begin();
  showTime(transport.position, true);
  paintTransport();
  roll.invalidate();
}
function bounds() {
  const loop = state.loop || { a: 0, b: end() };
  const a = number(loop.a / width() + 1, 1, song().bars.length);
  const b = number(loop.b / width(), 1, song().bars.length);
  show("구간 반복", [
    row(labeled("첫 마디", a), labeled("마지막 마디", b)),
    node("p", "끝 마디의 마지막 박까지 연주한 뒤 처음으로 돌아가요."),
    row(
      button("곡 전체", () => {
        a.value = 1;
        b.value = song().bars.length;
      }),
      button("선택 마디", () => {
        a.value = b.value = state.bar + 1;
      }),
    ),
    modalAction("반복 켜기", () => {
      if (
        !a.checkValidity() ||
        !b.checkValidity() ||
        !a.value ||
        !b.value ||
        +b.value < +a.value
      )
        throw Error("마디 범위를 확인해 주세요.");
      state.loop = { a: (+a.value - 1) * width(), b: +b.value * width() };
      toggleLoop(true);
    }),
  ]);
}

const faders = new Map();
function mixer() {
  const active = new Set(state.data.events.map((e) => e[0]));
  for (const [id, title] of Object.entries(state.info.channels).sort(
    ([a], [b]) =>
      Object.keys(shades).indexOf(a) - Object.keys(shades).indexOf(b),
  )) {
    const level = song().mix[id];
    if (!faders.has(id)) {
      const el = node("div", undefined, "fader");
      el.style.setProperty("--accent", shades[id]);
      const val = node("output");
      const set = (key, level) =>
        enqueue(() => {
          if (!song().mix[id]) return;
          const value = level ?? !song().mix[id][key];
          if (song().mix[id][key] === value) return;
          remember();
          state.data.song = {
            ...song(),
            mix: { ...song().mix, [id]: { ...song().mix[id], [key]: value } },
          };
          state.dirty = true;
          $("undo").disabled = false;
          $("redo").disabled = true;
          transport.sync(state.data);
          draft();
          mixer();
        }).catch(fail);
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
          const old = state.data;
          const changed = { ...song().mix[id], [key]: +x.value };
          transport.sync({
            ...old,
            song: { ...old.song, mix: { ...old.song.mix, [id]: changed } },
          });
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
      $("faders").append(el);
      faders.set(id, { el, m, solo, volume, pan, val });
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
}
function resetMix() {
  remember();
  state.data.song = {
    ...song(),
    mix: Object.fromEntries(
      Object.keys(song().mix).map((k) => [
        k,
        { level: 100, pan: 0, mute: false, solo: false },
      ]),
    ),
  };
  state.dirty = true;
  transport.sync(state.data);
  renderState();
}
function lock(on) {
  state.locked = on;
  for (const id of ["top", "desk"]) $(id).inert = on;
  for (const el of all(".transport-tools button,.transport-tools input"))
    el.disabled = on;
  paintTransport();
}
function cancelRender() {
  const active = state.running;
  if (!active) return;
  active.stop = true;
  active.net.abort();
  if (active.token) api("cancel", { token: active.token }).catch(() => {});
  $("cancel").disabled = true;
  $("stage").textContent = "취소 중";
}
async function synthesize() {
  if (state.running || state.locked) return;
  if (state.lyricDraft) {
    say(
      "가사 초안이 있어요. 가사만 적용하거나 새로 작곡한 뒤 합성해 주세요.",
      true,
    );
    return;
  }
  if (
    !state.info.orchestra ||
    (song().lead === "singer" && !state.info.singer)
  ) {
    credits();
    return;
  }
  const context = transport.open();
  await pending;
  const active = (state.running = {
    token: null,
    net: new AbortController(),
    stop: false,
  });
  state.token = "";
  transport.clear();
  lock(true);
  $("cancel").disabled = false;
  $("stage").textContent = "악기 준비";
  $("progress").value = 0;
  try {
    await context;
    const { token } = await api("render", { song: song() });
    active.token = token;
    if (active.stop) {
      await api("cancel", { token });
      return;
    }
    const opts = active.net.signal;
    let status;
    for (;;) {
      status = await api("status", { token }, false, opts);
      if (status.state === "done") break;
      if (status.state !== "working")
        throw Error(status.error || "합성을 취소했어요.");
      const { orchestra, vocal, mix } = status.stages;
      const done = (a) => (a ? a[0] / a[1] : 0);
      const w = song().lead === "singer" ? 0.72 : 0;
      $("progress").value =
        5 +
        (62 - w * 75) * done(orchestra) +
        w * 75 * done(vocal) +
        15 * done(mix);
      $("stage").textContent = mix
        ? "잔향과 밸런스"
        : vocal
          ? `가창 ${vocal[0]} / ${vocal[1]}`
          : "관현악 연주";
      await new Promise((resolve) => setTimeout(resolve, 180));
    }
    const buffers = {};
    for (const id of status.channels) {
      $("stage").textContent =
        `트랙 불러오기 ${Object.keys(buffers).length + 1} / ${status.channels.length}`;
      const response = await api("listen/" + id, { token }, true, opts);
      buffers[id] = await transport.decode(await response.arrayBuffer());
      $("progress").value =
        82 + (18 * Object.keys(buffers).length) / status.channels.length;
      if (active.stop) return;
    }
    transport.buffers = buffers;
    state.token = token;
    switchMode(true);
    transport.seek(transport.loop ? transport.loop.a * transport.step : 0);
    say("합성을 마쳤어요. 재생하거나 믹서에서 트랙별로 들어 보세요.");
  } catch (e) {
    if (!active.stop) fail(e);
  } finally {
    if (active.stop) say("합성을 취소했어요. 악보는 그대로예요.");
    state.running = null;
    lock(false);
  }
}

function editBar() {
  const idx = clamp(state.bar, 0, song().bars.length - 1),
    old = song().bars[idx];
  const chord = node("input");
  chord.value = old.chord;
  chord.maxLength = 16;
  chord.spellcheck = false;
  const section = dropdown(sections, old.section),
    energy = number(old.energy, 10, 100);
  const to = number(idx + 1, 1, song().bars.length);
  const fill = () => {
    const next = structuredClone(song());
    next.bars[idx] = {
      ...next.bars[idx],
      section: section.value,
      chord: chord.value,
      energy: energy.valueAsNumber,
    };
    return next;
  };
  const insert = (duplicate) =>
    edit(
      "validate",
      () => {
        const next = fill(),
          bar = next.bars[idx];
        const w = width(),
          cut = (idx + 1) * w;
        next.bars.splice(idx + 1, 0, {
          ...bar,
          parts: duplicate ? structuredClone(bar.parts) : {},
        });
        const copy = next.notes
          .filter((n) => n.at >= cut - w && n.at < cut)
          .map((n) => ({
            ...n,
            at: n.at + w,
            length: Math.min(cut - n.at, n.length),
          }));
        if (copy[0]?.lyric === "+") copy[0].lyric = "라";
        for (const n of next.notes) {
          if (n.at >= cut) n.at += w;
          else if (n.at + n.length > cut) n.length = cut - n.at;
        }
        if (duplicate) next.notes.push(...copy);
        return { song: next };
      },
      { bar: idx + 1 },
    );
  const remove = () =>
    edit(
      "validate",
      () => {
        const next = structuredClone(song());
        const w = width(),
          at = idx * w;
        next.bars.splice(idx, 1);
        next.notes = next.notes.filter((n) => n.at < at || n.at >= at + w);
        for (const n of next.notes) {
          if (n.at >= at + w) {
            n.at -= w;
            if (n.at === at && n.lyric === "+") n.lyric = "라";
          } else if (n.at + n.length > at) n.length = at - n.at;
        }
        return { song: next };
      },
      { bar: Math.max(0, idx - 1) },
    );
  show(`${idx + 1}마디 편집`, [
    row(
      labeled("코드", chord),
      labeled("구성", section),
      labeled("강도", energy),
    ),
    node(
      "p",
      "C, Am7, Fmaj7, G/B, Dsus4, Eadd9 같은 코드를 한 마디에 하나씩 입력해요. 강도는 반주의 세기에 적용돼요.",
    ),
    modalAction("마디 적용", () =>
      edit("validate", () => ({ song: fill() }), { bar: idx }),
    ),
    row(
      modalAction("다음에 빈 마디", () => insert(false), "box"),
      modalAction("마디 복제", () => insert(true), "box"),
    ),
    row(
      labeled("이동할 마디", to),
      modalAction(
        "해당 마디로 이동",
        () => {
          if (!to.checkValidity() || !to.value)
            throw Error("마디 번호를 확인해 주세요.");
          jump((+to.value - 1) * width(), true);
        },
        "box",
      ),
    ),
    modalAction("이 마디와 음표 삭제", remove, "box danger"),
  ]);
}
function tonality() {
  const key = dropdown(keys, song().key);
  const minor = dropdown(
    { major: "장조", minor: "단조" },
    song().minor ? "minor" : "major",
  );
  const distance = number(0, -12, 12);
  show("조성과 이조", [
    node(
      "p",
      "곡 전체를 이조하면 멜로디와 코드가 같은 간격으로 함께 이동해요.",
    ),
    row(
      labeled("반음 수", distance),
      modalAction("이조", () =>
        edit(
          "transpose",
          () => ({ song: song(), by: distance.valueAsNumber }),
          { reveal: true },
        ),
      ),
    ),
    node(
      "p",
      "기준 조성만 바꾸면 현재 악보는 그대로 두고 코드 추천과 새 작곡에 반영해요.",
    ),
    row(labeled("으뜸음", key), labeled("음계", minor)),
    modalAction(
      "기준 조성 적용",
      () =>
        edit("validate", () => ({
          song: { ...song(), key: +key.value, minor: minor.value === "minor" },
        })),
      "box",
    ),
  ]);
}
function timeSignature() {
  const meter = dropdown({ 3: "3/4", 4: "4/4" }, song().meter);
  show("박자 바꾸기", [
    row(labeled("박자", meter)),
    node(
      "p",
      "기존 마디 안의 음표를 새 박자에 비례해 옮겨요. 음표가 겹치는 경우에는 먼저 길이를 줄여 주세요.",
    ),
    modalAction("적용", () =>
      edit(
        "validate",
        () => {
          const next = structuredClone(song());
          const ratio = +meter.value / next.meter;
          next.meter = +meter.value;
          for (const n of [
            ...next.notes,
            ...next.bars.flatMap((b) => Object.values(b.parts).flat()),
          ]) {
            const at = Math.round(n.at * ratio);
            n.length = Math.max(1, Math.round((n.at + n.length) * ratio) - at);
            n.at = at;
          }
          return { song: next };
        },
        { reset: true },
      ),
    ),
  ]);
}
function acoustics() {
  const space = number(song().space, 0, 100);
  show("공간감", [
    row(labeled("잔향 · 0에서 100", space)),
    node(
      "p",
      "0으로 두면 홀 잔향을 추가하지 않아요. 새 설정은 다음 합성에 적용돼요.",
    ),
    modalAction("반영", () =>
      edit("validate", () => ({
        song: { ...song(), space: space.valueAsNumber },
      })),
    ),
  ]);
}
function replaceSong(action, request, options = {}) {
  return enqueue(async () => {
    const lyrics = $("lyrics").value;
    const data = await api("edit/" + action, request);
    if (state.data) remember();
    adopt(
      data,
      {
        dirty: true,
        reset: true,
        selected: 0,
        replaceLyrics: true,
        ...options,
      },
      lyrics,
    );
  });
}
function gallery() {
  const album = node("div", undefined, "album");
  for (const [key, title, sub] of [
    ["dawn", "파란 새벽", "한국어 보컬 · 106 BPM"],
    ["umbrella", "골목의 우산", "3박자 실내악 · 82 BPM"],
    ["current", "해류 지도", "관현악 · 144 BPM"],
  ]) {
    const b = tile(title, sub, () =>
      replaceSong("example", { name: key }).then(close).catch(fail),
    );
    b.prepend(cover(key));
    album.append(b);
  }
  show(
    "새 곡",
    [
      node("h3", "예제로 시작"),
      album,
      tile(
        "빈 악보에서 시작",
        "4마디에 직접 그리거나 가사를 입력해 작곡해요.",
        () => replaceSong("example", { name: "empty" }).then(close).catch(fail),
      ),
      node(
        "p",
        "지금 작업은 실행 취소로 돌아갈 수 있어요. 파일로 보관하려면 먼저 저장해 주세요.",
      ),
    ],
    "gallery",
  );
}
async function importFile(file) {
  if (!file) return;
  if (file.size > 2 * 1024 * 1024)
    throw Error("프로젝트는 2MB, MIDI는 1MB까지 열 수 있어요.");
  if (/\.midi?$/i.test(file.name)) {
    if (file.size > 1024 * 1024)
      throw Error("MIDI는 최대 1MB까지 읽을 수 있어요.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    let s = "";
    for (let i = 0; i < bytes.length; i += 16384)
      s += String.fromCharCode(...bytes.subarray(i, i + 16384));
    const data = btoa(s);
    const result = await api("edit/midi", { data });
    const track = dropdown(
      Object.fromEntries(
        result.tracks.map((t) => [
          t.id,
          `${t.id + 1}. ${t.title} · ${t.count}음`,
        ]),
      ),
      result.tracks[0].id,
    );
    show("MIDI 선율 가져오기", [
      row(labeled("트랙", track)),
      node(
        "p",
        `${result.tempo} BPM · ${result.meter}/4 · 첫 빠르기를 적용해요. 동시에 시작하는 음은 가장 높은 음을 택하고, 겹치는 음은 잘라서 한 줄로 만들어요. 코드와 반주는 새로 붙여요.`,
      ),
      modalAction("가져오기", () =>
        replaceSong("midi", { data, track: +track.value }),
      ),
    ]);
  } else {
    let data;
    try {
      data = JSON.parse(await file.text());
    } catch {
      throw Error("소리이음 스튜디오 프로젝트 파일을 선택해 주세요.");
    }
    if (data?.version === "sorieum-hum-1") {
      // A saved hum may contain a private voice recording. Only use the score.
      delete data.audio;
      await replaceSong("hum", { score: data });
      say("허밍 프로젝트의 선율과 국악기를 16분음표에 맞춰 가져왔어요.");
      return;
    }
    if (data?.version === "sorieum-1" && data.project) {
      await replaceSong("take", {
        ...data.project,
        title: file.name.slice(0, 75),
      });
    } else await replaceSong("validate", { song: data }, { dirty: false });
    say("프로젝트를 열었어요.");
  }
}
async function save(kind) {
  await pending;
  if (state.locked) return;
  if (state.lyricDraft)
    throw Error(
      "가사 초안을 먼저 적용해 주세요. 적용 전에는 현재 탭에만 보관돼요.",
    );
  const ext = {
    project: "sorieum.json",
    xml: "musicxml",
    sheet: "musicxml",
    pack: "zip",
    voice: "wav",
    backing: "wav",
  };
  const suffix = {
    sheet: "-멜로디",
    xml: "-총보",
    voice: "-주선율",
    backing: "-반주",
  };
  const project = kind === "project" || kind === "pack";
  const checkpoint = project && JSON.stringify(song());
  lock(true);
  try {
    const response = await api(
      "file/" + kind,
      { token: state.token, song: song() },
      true,
    );
    const blob = await response.blob();
    const result = await saveFile(
      blob,
      song().title + (suffix[kind] || "") + "." + (ext[kind] || kind),
    );
    if (!project || !state.dirty) say(result.message);
    else
      notice.project(
        result,
        () => !state.lyricDraft && JSON.stringify(song()) === checkpoint,
        () => {
          state.dirty = false;
          draft();
        },
      );
  } finally {
    lock(false);
  }
}
function downloads() {
  const options = node("div", undefined, "exports");
  const lead = song().lead === "singer";
  for (const [key, title, desc, need] of [
    ["mix", "WAV · 24비트", "현재 믹스 · 44.1 kHz", true],
    ["mp3", "MP3", "가볍게 공유하기", true],
    ["flac", "FLAC", "무손실 압축", true],
    ["backing", "반주 WAV", "주선율과 화음 제외", true],
    ["voice", "주선율 WAV", "믹서 적용 전 트랙", true],
    ["mid", "MIDI", "악기별 트랙 · 가사"],
    ["sheet", "멜로디 악보", "MusicXML · 코드와 가사"],
    ["xml", "관현악 총보", "MusicXML · 실음 표기"],
    ["ustx", "OpenUtau", "보컬 음표와 기본 표현"],
    ["srt", "가사 자막", "구절별 타이밍 · SRT"],
  ]) {
    if (!lead && ["ustx", "srt"].includes(key)) continue;
    if (
      key === "backing" &&
      !state.data.events.some(([bus]) => bus !== "lead" && bus !== "harmony")
    )
      continue;
    const choice = tile(title, desc, async () => {
      choice.disabled = true;
      try {
        await save(key === "mix" ? "wav" : key);
        close();
      } catch (e) {
        fail(e);
      } finally {
        choice.disabled = false;
      }
    });
    choice.disabled = (!!need && !state.token) || !song().notes.length;
    options.append(choice);
  }
  const pack = modalAction("전체 작업 ZIP 받기", () => save("pack"));
  pack.disabled = !state.token;
  show("내보내기", [
    pack,
    node(
      "p",
      state.token
        ? "ZIP에는 믹스와 반주, 개별 트랙 WAV, 악보, MIDI, 프로젝트와 가창 정보가 들어가요."
        : "먼저 합성하면 오디오와 전체 작업 ZIP을 받을 수 있어요.",
    ),
    options,
    modalAction("다시 편집할 프로젝트 저장", () => save("project"), "soft"),
    ...(state.data.events.some(
      ([, key]) => state.info.patches[key]?.bus === "gugak",
    )
      ? [
          node(
            "p",
            "국악기 연주를 공개할 땐 국립국악원 단음 음원 출처를 함께 표시해 주세요. ZIP 안의 README.txt에서 복사할 수 있어요.",
          ),
          button("음원 정보", credits),
        ]
      : []),
    node(
      "p",
      lead
        ? "노래를 공개할 때는 Vocal · CHiAKi (DiffSinger) v1.8.1을 함께 표기해 주세요."
        : "악보와 MIDI에는 음소거한 트랙도 포함돼요.",
    ),
  ]);
}
function lyricHelp() {
  show("가사와 발음", [
    node(
      "p",
      "한 줄이 두 마디예요. 한글로 적고 절, 후렴, 간주를 표시하세요. 긴 줄은 나눠서 붙이고 숫자나 외국어는 발음대로 적어 주세요.",
    ),
    node(
      "p",
      "예를 들어 ‘바다를 건너 너에게 가+’라고 쓰면 마지막 ‘가’를 두 음에 걸쳐 불러요.",
    ),
    node(
      "p",
      "가사만 적용은 음표 개수를 맞춰야 해요. 새로 작곡은 가사 길이에 맞춰 멜로디와 코드를 새로 써요.",
    ),
    node(
      "p",
      "특정 글자를 다르게 부르고 싶다면 음표를 선택하고 발음에 한 글자를 적으세요. 원래 가사는 악보에 남아요.",
    ),
    button("알겠어요", close, "primary"),
  ]);
}
function credits() {
  const assets = state.info;
  show("로컬 음원", [
    node("h3", "국립국악원 · 국악기 디지털 음원"),
    node(
      "p",
      "단음 (2018년 개편 · 2020년 전용 누리집 공개) · 공공누리 제1유형 · 발췌, 음정·음량·길이 조정 및 편곡. 연주를 공개할 때는 음원 출처와 변경 내용을 함께 표시해 주세요.",
    ),
    row(
      link(
        "단음 음원 출처 ↗",
        "https://www.gugak.go.kr/digitaleum/front/monotone/list.do",
      ),
      link("공공누리 제1유형 ↗", "https://www.kogl.or.kr/info/licenseType1.do"),
    ),
    node("h3", "Vocal · CHiAKi (DiffSinger) v1.8.1"),
    node(
      "p",
      assets.singer ? "한국어 가창 음원 준비됨" : "가창 음원 설치 필요",
    ),
    link(
      "CHiAKi 사용 규약 ↗",
      "https://chiaki.ch/en/character/chiaki#chiaki-terms",
    ),
    node(
      "p",
      "이 가창 음원으로 만든 노래를 공개할 때는 가창 크레딧을 남겨 주세요. 음원 자체는 따로 배포할 수 없어요.",
    ),
    node("h3", "Versilian Studios · VSCO 2 CE"),
    node(
      "p",
      assets.orchestra
        ? "관현악 샘플 408개 준비됨 · CC0"
        : "악기 음원 설치 필요",
    ),
    link("관현악 음원 출처 ↗", "https://versilian-studios.com/vsco-community/"),
    node(
      "p",
      assets.singer && assets.orchestra
        ? "가사와 음악은 이 컴퓨터에서 처리해요."
        : "소스 폴더에서 python -m studio.assets를 실행한 뒤 새로고침해 주세요. 설치 전에도 미리 듣기와 MIDI, 악보는 쓸 수 있어요.",
    ),
  ]);
}
function guide() {
  const items = [
    [
      "처음 시작하기",
      "재생을 누르면 가이드 악기로 들려요. 노래 합성을 누르면 한글 가사와 실제 관현악 샘플로 연주해요. 합성 후 재생을 누르세요.",
    ],
    [
      "허밍과 MIDI",
      "허밍 화면에서 녹음하거나 파일을 열고 작곡실로 보내세요. 주선율과 국악기를 옮기고 박자를 16분음표 단위로 맞춰요. 원래 연주와 장단은 허밍 프로젝트에 저장하세요. MIDI는 열기에서 트랙을 고르세요.",
    ],
    [
      "음표와 마디",
      "빈 칸을 두 번 누르거나 연필을 쓰세요. 옆으로 끌면 위치, 위아래로 끌면 높이, 오른쪽 끝을 끌면 길이가 달라져요. 두꺼운 세로선은 한 마디, 한 칸은 16분음표예요. 위쪽 코드 이름을 눌러 마디를 바꿔요.",
    ],
    [
      "허밍에 노래 입히기",
      "국악기 주선율에 한글 가사를 적고 가사와 보컬을 누르세요. 악기와 함께 부르기를 선택하면 기존 악기 선율을 별도 반주로 편집할 수 있어요. 쉬는 구간 뒤에는 글자가 하나 이상 필요해요.",
    ],
    [
      "보컬 표현",
      "발음은 한글 한 글자로 지정해요. 비브라토는 긴 음의 떨림, 굴림은 음 시작의 높이를 센트 단위로 조절해요. 음역은 A2~A5, 한 글자는 0.11초 이상이에요.",
    ],
    [
      "단축키",
      "Space 재생과 일시정지 · Home 처음 · V 선택 · P 연필 · E 지우개 · ← → 이전과 다음 음표 · ↑ ↓ 반음 조절 · Delete 삭제 · Ctrl+Z 실행 취소 · Ctrl+Shift+Z 다시 실행 · Ctrl+S 저장",
    ],
    [
      "저장과 개인정보",
      "최대 48마디, 512음, 168초까지 지원해요. 편집 내용은 현재 탭에 임시 보관해요. 닫기 전 프로젝트로 저장하세요. 합성 서버는 마지막 사용 후 20분 뒤 소리를 비워요. 이후 다운로드는 다시 합성하세요.",
    ],
  ];
  const nodes = items.map(([name, text], i) => {
    const d = node("details");
    d.open = i === 0;
    d.append(node("summary", name), node("p", text));
    return d;
  });
  show("소리이음 사용법", [
    ...nodes,
    row(
      button("가사 입력 방법", lyricHelp),
      button("음원과 사용 규약", credits),
    ),
  ]);
}

function tool(name) {
  roll.tool = name;
  $("grid").dataset.tool = name;
  $("grid").style.cursor = "";
  for (const b of all("[data-tool]")) press(b, b.dataset.tool === name);
  $("rollHint").textContent = {
    select: "빈 칸 두 번 눌러 추가 · 음표 끝을 끌어 길이 조절",
    draw: "빈 칸을 눌러 음표를 그리세요.",
    erase: "음표를 누르면 삭제돼요.",
  }[name];
}
function wire() {
  for (const el of all("[data-icon]")) {
    icon(el, el.dataset.icon);
    if (el.title) el.setAttribute("aria-label", el.title);
  }
  $("close").onclick = close;
  $("modal").onclick = (e) => {
    if (e.target === $("modal") && e.offsetX < 0) close();
  };
  $("manual").onclick = manualPart;
  for (let n = 104; n >= 24; n--)
    $("pitch").append(new Option(pitchName(n), n));
  $("guide").onclick = guide;
  $("engine").onclick = $("credit").onclick = credits;
  $("helpLyrics").onclick = lyricHelp;
  $("new").onclick = gallery;
  $("export").onclick = downloads;
  $("save").onclick = () => save("project").catch(fail);
  $("open").onclick = () => $("file").click();
  $("file").onchange = (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    importFile(file).catch(fail);
  };
  $("title").onchange = (e) => {
    const value = e.target.value.trim() || "제목 없는 곡";
    enqueue(() => {
      if (value === song().title) return;
      remember();
      state.data.song = { ...song(), title: value };
      transport.sync(state.data);
      state.dirty = true;
      renderState();
    }).catch(fail);
  };
  $("tempo").onchange = (e) => {
    const tempo = e.target.valueAsNumber;
    change((s) => (s.tempo = tempo));
  };
  $("meter").onclick = timeSignature;
  $("key").onclick = tonality;
  $("render").onclick = () => synthesize().catch(fail);
  $("cancel").onclick = cancelRender;
  $("play").onclick = () => toggle().catch(fail);
  $("rewind").onclick = () => jump(0, true);
  $("stop").onclick = () => {
    transport.pause();
    transport.seek(transport.loop ? transport.loop.a * transport.step : 0);
    paintTransport();
  };
  $("seek").oninput = (e) =>
    jump(
      ((+e.target.value / 10000) * transport.duration) / transport.step,
      true,
    );
  $("repeat").onclick = () => toggleLoop(!transport.loop);
  $("bounds").onclick = bounds;
  $("metronome").onclick = () => {
    transport.metro = !transport.metro;
    if (transport.running) transport.seek(transport.current());
    paintTransport();
  };
  $("quick").onclick = () => switchMode(false);
  $("master").onclick = () => switchMode(true);
  $("prev").onclick = () => select(state.selected - 1, true, true);
  $("next").onclick = () => select(state.selected + 1, true, true);
  $("locate").onclick = () => roll.center();
  $("larger").onclick = () => roll.zoom(3);
  $("smaller").onclick = () => roll.zoom(-3);
  $("follow").onclick = () => {
    roll.follow = !roll.follow;
    press($("follow"), roll.follow);
  };
  $("ghost").onclick = () => {
    roll.ghost = !roll.ghost;
    press($("ghost"), roll.ghost);
    roll.invalidate();
  };
  $("snap").onchange = (e) => (roll.snap = +e.target.value);
  for (const b of all("[data-tool]")) b.onclick = () => tool(b.dataset.tool);
  $("undo").onclick = () => history(true);
  $("redo").onclick = () => history(false);
  $("insert").onclick = insert;
  $("delete").onclick = () => removeNote(state.selected);
  $("hear").onclick = () => transport.hear(note().pitch).catch(fail);
  for (const id of fieldIds) {
    const el = $(id);
    el.onchange = () => fieldChanged(el);
    if (sliders.includes(id))
      el.oninput = () =>
        (el.previousElementSibling.querySelector("output").textContent =
          el.value);
  }
  $("bar").onclick = editBar;
  $("chords").onclick = () =>
    edit("chords", () => ({ song: song() }))
      .then(() => say("선율에 맞춰 코드를 바꿨어요."))
      .catch(fail);
  for (const b of all("[data-tab]"))
    b.onclick = () => {
      for (const el of all("[data-tab]")) {
        const open = el === b;
        press(el, open);
        $(el.dataset.tab).hidden = !open;
      }
    };
  for (const b of all("[data-style]"))
    b.onclick = () => {
      if (song().style !== b.dataset.style)
        change((s) => (s.style = b.dataset.style));
    };
  $("sound").onclick = acoustics;
  $("lead").onchange = (e) => {
    const value = e.target.value;
    change((s) => (s.lead = value));
  };
  $("harmony").onchange = (e) => {
    const value = e.target.checked;
    change((s) => (s.harmony = value));
  };
  $("resetMix").onclick = () => enqueue(resetMix).catch(fail);
  const lyrics = $("lyrics");
  lyrics.oninput = () => {
    state.lyricDraft = lyrics.value !== lyricText(song());
    countLyrics();
    draft();
  };
  $("exampleLyrics").onclick = () => {
    const verse = verseForTune();
    if (!verse) return;
    lyrics.value = verse;
    lyrics.oninput();
    $("apply").focus();
    say("가사와 보컬을 눌러 악기와 함께 부르거나 보컬로 바꿀 수 있어요.");
  };
  $("clearLyrics").onclick = () => {
    lyrics.value = "";
    lyrics.oninput();
    lyrics.focus();
  };
  for (const el of all("[data-tag]"))
    el.onclick = () => {
      const start = lyrics.selectionStart;
      const line =
        (start > 0 && lyrics.value[start - 1] !== "\n" ? "\n" : "") +
        "[" +
        el.dataset.tag +
        "]\n";
      lyrics.setRangeText(line, start, lyrics.selectionEnd, "end");
      lyrics.oninput();
      lyrics.focus();
    };
  $("variation").onclick = () => {
    state.variation = (state.variation + 1) % 1000;
    $("variation").lastChild.textContent = "변주 " + (state.variation + 1);
  };
  $("apply").onclick = () => {
    const apply = () =>
      edit("lyrics", () => ({ song: song(), lyrics: lyrics.value }), {
        replaceLyrics: true,
      }).then(() => say("멜로디를 유지하고 가사를 바꿨어요."));
    if (state.info.patches[song().lead]?.bus !== "gugak")
      return apply().catch(fail);
    if (!lyrics.value.trim()) {
      say("한글 가사를 적은 뒤 가사와 보컬을 누르세요.");
      lyrics.focus();
      return;
    }
    const inst = state.info.patches[song().lead].name;
    const final = (inst.charCodeAt(inst.length - 1) - 0xac00) % 28 !== 0;
    const sing = async (keep) => {
      const original = song().notes[0]?.pitch;
      await edit("sing", () => ({ song: song(), lyrics: lyrics.value, keep }), {
        replaceLyrics: true,
        part: "lead",
        selected: 0,
        reveal: true,
      });
      const shift = (song().notes[0].pitch - original) / 12;
      const detail = shift
        ? " 보컬을 " +
          Math.abs(shift) +
          "옥타브 " +
          (shift > 0 ? "올렸어요." : "내렸어요.")
        : "";
      say("보컬을 넣었어요." + detail + " 노래 합성으로 들어보세요.");
    };
    show("이 선율로 노래하기", [
      node(
        "p",
        "CHiAKi가 한글 가사를 불러요. 음표의 위치와 길이는 유지하고 보컬 음역을 벗어나면 옥타브 단위로 옮겨요. 남는 음은 +로 이어 불러요.",
      ),
      modalAction(inst + (final ? "과" : "와") + " 함께 부르기", () =>
        sing(true),
      ),
      node(
        "p",
        "함께 부르면 " +
          inst +
          (final ? "이" : "가") +
          " 반주에 추가돼요. 음표 편집 메뉴에서 이 악기를 고르거나 믹서에서 국악기 음량을 조절하세요.",
      ),
      row(
        modalAction("보컬로 바꾸기", () => sing(false), "soft"),
        modalAction("가사만 적용", apply, "box"),
      ),
      node(
        "p",
        "가사만 적용하면 악기를 유지해요. 이때는 가사 글자 수와 음표 개수를 맞춰 주세요.",
      ),
    ]);
  };
  $("compose").onclick = () =>
    edit(
      "compose",
      () => ({
        ...song(),
        seed: state.variation,
        lyrics: lyrics.value,
        bookends: $("bookends").checked,
      }),
      { reset: true, replaceLyrics: true, selected: 0 },
    )
      .then(() => {
        state.variation = (state.variation + 1) % 1000;
        $("variation").lastChild.textContent = "변주 " + (state.variation + 1);
        say(
          "새 멜로디와 반주를 만들었어요. 실행 취소로 이전 곡을 복원할 수 있어요.",
        );
      })
      .catch(fail);
  document.addEventListener("keydown", (e) => {
    if (!state.data || e.isComposing || $("modal").open || state.locked) return;
    const command = e.ctrlKey || e.meta,
      key = e.key.toLowerCase();
    if (command && key === "s") {
      e.preventDefault();
      save("project").catch(fail);
      return;
    }
    if (e.target.matches("input,select,textarea")) return;
    if (command && ["z", "y"].includes(key)) {
      e.preventDefault();
      history(!e.shiftKey && key === "z");
      return;
    }
    if (command || e.altKey) return;
    if (e.code === "Space") {
      if (
        e.target.matches("button") &&
        e.target.matches(":focus-visible") &&
        e.target !== $("play")
      )
        return;
      e.preventDefault();
      toggle().catch(fail);
    } else if (key === "home") {
      e.preventDefault();
      jump(0, true);
    } else if (["v", "p", "e"].includes(key))
      tool({ v: "select", p: "draw", e: "erase" }[key]);
    else if (key === "delete" && note()) {
      e.preventDefault();
      removeNote(state.selected);
    } else if (key === "arrowleft" || key === "arrowright") {
      e.preventDefault();
      select(state.selected + (key === "arrowleft" ? -1 : 1), true, true);
    } else if ((key === "arrowup" || key === "arrowdown") && note()) {
      e.preventDefault();
      const i = state.selected;
      if (!lead())
        return modifyPart(i, {
          ...note(),
          pitch: note().pitch + (key === "arrowup" ? 1 : -1),
        });
      change((s) => (s.notes[i].pitch += key === "arrowup" ? 1 : -1), {
        selected: i,
        reveal: true,
      });
    }
  });
  window.addEventListener("beforeunload", (event) => {
    if (state.dirty || state.lyricDraft) {
      event.preventDefault();
      event.returnValue = "";
    }
  });
  window.addEventListener("pagehide", () => {
    transport.pause();
    if (state.running) cancelRender();
  });
}
async function start() {
  $("desk").inert = $("top").inert = $("transport").inert = true;
  wire();
  const [info, defaultSong] = await Promise.all([
    api("info"),
    api("edit/example", { name: "dawn" }),
  ]);
  state.info = info;
  partOptions();
  let first = defaultSong;
  let options = { dirty: false, reset: true };
  try {
    if (location.hash === "#take") {
      const input = JSON.parse(sessionStorage.getItem("sori-take"));
      const hum = input?.score?.version === "sorieum-hum-1";
      first = await api(hum ? "edit/hum" : "edit/take", input || {});
      options.dirty = true;
      sessionStorage.removeItem("sori-take");
      window.history.replaceState(null, "", location.pathname);
      say(
        hum
          ? "허밍 선율과 국악기를 16분음표에 맞췄어요. 합성하면 실제 악기 소리를 들을 수 있어요."
          : "녹음실의 선율을 가져왔어요. 주선율을 바꾸거나 가사를 붙여 보세요.",
      );
    } else {
      const item = JSON.parse(sessionStorage.getItem(draftKey));
      if (item?.song) {
        first = await api("edit/validate", { song: item.song });
        options = { ...options, ...item, dirty: true };
        say("이 탭에서 작업하던 곡을 복구했어요.");
      }
    }
  } catch (e) {
    // The fallback example may be used and exported, but must never erase
    // the original draft or a pending transfer when validation fails.
    protectDraft = true;
    fail(
      new Error(
        e.message +
          " · 임시 보관을 멈췄어요. 복구하려면 새로고침하고, 새 편집은 파일로 저장하세요.",
      ),
    );
  }
  adopt(first, options);
  $("desk").inert = $("top").inert = $("transport").inert = false;
}
start().catch((e) => {
  fail(e);
  $("desk").inert = $("top").inert = $("transport").inert = false;
});
