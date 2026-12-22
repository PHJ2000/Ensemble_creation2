import { saveFile, notices, $, all, press, icon, node, button } from "./ui.js";
for (const el of all("[data-icon]")) {
  icon(el, el.dataset.icon);
  if (el.title && !el.textContent.trim())
    el.setAttribute("aria-label", el.title);
}
import {
  Transport,
  request,
  time,
  clamp,
  name,
  readFile,
  drawEnvelope,
} from "./hum-player.js";
import { Ribbon, crop } from "./hum-roll.js";
import { Microphone } from "./hum-mic.js";

const codes = {
  silent: "소리가 거의 없어요. 마이크 입력과 음소거를 확인해 주세요.",
  noNotes: "선율을 찾지 못했어요. 조용한 곳에서 한 음씩 길게 흥얼거려 보세요.",
  busy: "음이 너무 많아요. 짧은 구간으로 다시 시도하세요.",
  wav: "녹음을 읽을 수 없어요. WAV나 MP3 파일을 확인해 주세요.",
  length: "0.3초에서 30초 사이의 허밍을 선택해 주세요.",
  settings: "파일 형식과 편집 내용을 확인해 주세요.",
  size: "파일 크기가 너무 커요.",
  occupied: "한 곡을 처리하고 있어요. 잠시 뒤 다시 시도하세요.",
};
const shortNames = {
  gayageum: "가야금",
  haegeum: "해금",
  daegeum: "대금",
  geomungo: "거문고",
  danso: "단소",
  ajaeng: "아쟁",
  piri: "향피리",
  yanggeum: "양금",
  gayageum25: "25현 가야금",
};
const labels = {
  lead: "주선율",
  reply: "응답 선율",
  base: "받침 선율",
  drums: "장구와 북",
  metal: "징과 꽹과리",
  hum: "허밍 원음",
};
const tunes = {
  wind: ["바람길", "gayageum", "group", "gutgeori"],
  ripple: ["잔물결", "haegeum", "solo", "none"],
  spring: ["봄마중", "daegeum", "group", "semachi"],
};
const defaults = {
  lead: 95,
  reply: 67,
  base: 72,
  drums: 74,
  metal: 58,
  hum: 76,
};
const tickFields = ["space", "expression", "snap", "detail"];
const notice = notices($("notice"), "problem", 3400, 6200);
const message = notice.show;
function fail(e) {
  if (e?.name === "AbortError") return;
  const error = e?.message;
  let t = Object.hasOwn(codes, error) ? codes[error] : error;
  if (!t || !/[가-힣]/.test(t))
    t =
      "처리하지 못했어요. 소리이음이 실행 중인지 확인하거나 파일을 다시 열어 주세요.";
  message(t, true);
}
const parse = async (path, data) => await (await request(path, data)).json();
const copy = (value) => structuredClone(value);
const validNumber = (id, min, max, mul = 1) => {
  const v = $(id).valueAsNumber;
  if (!Number.isFinite(v)) throw Error("값을 숫자로 입력해 주세요.");
  return clamp(Math.round(v * mul), min, max);
};
let source = null,
  score = null,
  index = 0,
  meta = null,
  saved = "",
  undo = [],
  redo = [],
  clipped = false;
let loadToken = 0,
  playToken = 0,
  scheduled = null,
  renderAbort = null,
  pendingPlay = false;
let lock = false;
let wasPlaying = false;
let prepared = null,
  sampleTitle = "",
  samplePlayer = null;
const dirty = () => Boolean(score && JSON.stringify(score) !== saved);
const leave = () =>
  !dirty() || confirm("저장하지 않은 변경이 있어요. 현재 작업을 닫을까요?");
function setBusy(text) {
  lock = Boolean(text);
  if (text) $("busy").firstElementChild.textContent = text;
  $("busy").hidden = !lock;
}
function reflectTitle() {
  notice.refresh();
  document.title = score ? score.title + " · 소리이음" : "소리이음 · 허밍 연주";
  $("dirty").hidden = !dirty();
  if (score) $("editorTitle").textContent = score.title + " · 허밍 연주 편집";
  $("undo").disabled = !undo.length;
  $("redo").disabled = !redo.length;
}
// Recordings are immutable. A history entry holds a shared reference, never
// a fresh copy of the recording or its encoded bytes on every note edit.
function snapshot() {
  return { score: copy(score), index, source };
}
function trimBounds() {
  const first = score.notes[0],
    last = score.notes.at(-1);
  const a = Math.max(0, first.start - 140);
  const b = Math.min(score.duration, last.start + last.duration + 180);
  return [a, b, score.duration - b + a];
}
function resetClock() {
  pendingPlay = player.active || pendingPlay;
  player.pause();
  player.loop = null;
  player.at = 0;
  player.length = (score.duration + 1650) / 1000;
  $("seek").max = score.duration + 1650;
  $("end").textContent = time(player.length);
  $("loops").hidden = true;
  press($("repeat"), false);
  ribbon.zoom = 1;
}
$("tighten").onclick = () =>
  change(() => {
    const [a, b, savedMs] = trimBounds();
    if (savedMs < 160) return;
    if (source) {
      const sample = (ms) => Math.round((ms * Sori.rate) / 1000);
      source = Sori.pack(source.samples.slice(sample(a), sample(b)));
    }
    score.notes = score.notes.map((n) => ({ ...n, start: n.start - a }));
    score.duration = b - a;
    resetClock();
    message(
      "앞뒤 여백을 " +
        (savedMs / 1000).toFixed(2) +
        "초 줄였어요. 실행 취소로 원래 길이를 복원할 수 있어요.",
    );
  });
function remember(previous) {
  undo.push(previous);
  if (undo.length > 60) undo.shift();
  redo = [];
}
function change(action, sound = true) {
  if (!score || lock) return;
  const before = snapshot();
  try {
    action();
    if (JSON.stringify(before.score) === JSON.stringify(score)) {
      paint();
      return;
    }
    remember(before);
    if (sound) rebuild();
    else player.updateMix(score.mix);
  } catch (e) {
    score = before.score;
    index = before.index;
    source = before.source;
    fail(e);
  }
  paint();
}
function revert(history, opposite) {
  if (!history.length || lock) return;
  opposite.push(snapshot());
  const previous = history.pop();
  const resized = score.duration !== previous.score.duration;
  score = previous.score;
  index = previous.index;
  source = previous.source;
  if (resized) resetClock();
  rebuild();
  paint();
}
function playhead(sec, playing) {
  $("clock").textContent = time(sec);
  $("seek").value = Math.round(sec * 1000);
  if (playing !== wasPlaying) {
    $("play").title = playing ? "일시 정지 (Space)" : "재생 (Space)";
    $("play").setAttribute("aria-label", $("play").title);
    icon($("play"), playing ? "pause" : "play");
    wasPlaying = playing;
  }
  ribbon?.playhead(sec, playing);
}
const player = new Transport(playhead, () => {
  message(
    "재생 장치가 응답하지 않아요. 소리 출력을 확인하고 다시 재생해 주세요. 파일로 저장할 수도 있어요.",
    true,
  );
});
const ribbon = new Ribbon(
  select,
  (n) => change(() => (score.notes[index] = n)),
  (ms) => player.seek(ms / 1000),
);
const mic = new Microphone((raw) => {
  receive(raw, "나의 허밍");
}, fail);

function forget() {
  ++loadToken;
  ++playToken;
  clearTimeout(scheduled);
  renderAbort?.abort();
  player.clear();
  ribbon.clear();
  score = meta = source = renderAbort = null;
  undo = [];
  redo = [];
  saved = "";
  pendingPlay = false;
  $("work").hidden = true;
  $("home").hidden = false;
  $("status").textContent = "";
  document.body.classList.remove("editing");
  $("by").textContent = "";
  reflectTitle();
  window.scrollTo(0, 0);
}
function rebuild(immediate = false) {
  clearTimeout(scheduled);
  pendingPlay = player.active || pendingPlay;
  player.pause();
  player.rendered = null;
  renderAbort?.abort();
  meta = null;
  const token = ++playToken;
  $("status").textContent = "연주 준비 중";
  $("play").disabled = $("hear").disabled = true;
  scheduled = setTimeout(
    async () => {
      const abort = (renderAbort = new AbortController());
      try {
        const response = await request("play", { score }, abort.signal, 3);
        const bytes = await response.arrayBuffer();
        if (token !== playToken) return;
        meta = player.load(bytes, source, score.mix);
        $("end").textContent = time(player.length);
        $("seek").max = Math.round(player.length * 1000);
        $("seek").value = Math.round(player.at * 1000);
        $("status").textContent = "";
        $("play").disabled = $("hear").disabled = false;
        $("by").textContent = meta.credit;
        if ($("deliver").open) formatInfo();
        paint(false);
        const needPlay = pendingPlay;
        pendingPlay = false;
        if (needPlay && !lock && !document.querySelector("dialog[open]"))
          player.begin();
      } catch (e) {
        if (token !== playToken) return;
        $("status").textContent = "다시 재생해 주세요";
        $("play").disabled = false;
        pendingPlay = false;
        fail(e);
      } finally {
        if (token === playToken) renderAbort = null;
      }
    },
    immediate ? 0 : 135,
  );
}
function display(data, input, isSaved = false, play = true) {
  forget();
  score = data;
  source = input;
  index = 0;
  saved = isSaved ? JSON.stringify(data) : "";
  $("home").hidden = true;
  $("work").hidden = false;
  document.body.classList.add("editing");
  $("detail").value = 50;
  $("seek").max = score.duration + 1650;
  $("end").textContent = time((score.duration + 1650) / 1000);
  player.length = (score.duration + 1650) / 1000;
  player.at = 0;
  $("clock").textContent = time(0);
  $("publish").open = false;
  $("precision").open = false;
  $("voice").checked = false;
  $("loops").hidden = true;
  press($("repeat"), false);
  $("detection").hidden = !source;
  taps = [];
  $("format").querySelector("[value=original]").disabled = !source;
  $("status").textContent = "";
  pendingPlay = play;
  paint();
  rebuild(true);
}
let unheard = null;
function keepRecording(input, error) {
  player.pause();
  unheard = input;
  $("explain").textContent =
    codes[error] ||
    "선율을 분석하지 못했어요. 반주 없이 한 목소리로 녹음해 보세요.";
  $("unheardAudio").src = URL.createObjectURL(input.blob);
  $("unheard").showModal();
}
$("unheard").onclose = () => {
  const audio = $("unheardAudio");
  audio.pause();
  URL.revokeObjectURL(audio.src);
  audio.removeAttribute("src");
  audio.load();
  unheard = null;
};
$("retake").onclick = () => {
  $("unheard").close();
  player.open();
  mic.open();
};
$("saveRaw").onclick = () => {
  if (unheard) Sori.download(unheard.blob, "허밍-원음.wav");
};
async function receive(input, title, tune = "", retry = false) {
  const id = ++loadToken;
  setBusy("허밍에서 선율을 찾고 있어요");
  try {
    const data = await parse("listen", {
      audio: input.audio,
      title,
      detail: retry ? +$("detail").value : 50,
    });
    if (id !== loadToken) return;
    clipped = data.clipped;
    if (retry) {
      setBusy("");
      change(() => {
        score.notes = data.score.notes;
        score.bpm = data.score.bpm;
        index = 0;
      });
      message(
        "선율을 다시 찾았어요. 실행 취소로 이전 음표를 되돌릴 수 있어요.",
      );
    } else {
      if (input.instrument) data.score.instrument = input.instrument;
      if (tune) {
        const [, instrument, ensemble, rhythm] = tunes[tune];
        Object.assign(data.score, { instrument, ensemble, rhythm });
      }
      display(data.score, input, Boolean(tune));
    }
    if (input.interrupted && !retry)
      message("마이크 연결이 끊겨서 그전까지 녹음한 부분을 불러왔어요.", true);
    else if (clipped)
      message(
        "입력 소리가 커서 일부가 잘렸어요. 마이크에서 조금 떨어져 보세요.",
        true,
      );
  } catch (e) {
    if (!tune && !retry && input?.blob) keepRecording(input, e.message);
    else fail(e);
  } finally {
    setBusy("");
  }
}
async function example(key) {
  if (lock || !leave()) return;
  player.open();
  player.pause();
  setBusy("예시 허밍을 불러오고 있어요");
  try {
    const data = await (await request("example/" + key)).blob();
    const input = await Sori.decode(data);
    await receive(input, tunes[key][0], key);
  } catch (e) {
    fail(e);
  } finally {
    setBusy("");
  }
}
async function read(file, ask = true) {
  if (!file || lock || (ask && !leave())) return;
  player.open();
  player.pause();
  setBusy("파일을 열고 있어요");
  try {
    if (file.name.toLowerCase().endsWith(".json")) {
      if (file.size > 2 * 1024 * 1024) throw Error("size");
      let data;
      try {
        data = JSON.parse(await file.text());
      } catch {
        throw Error("settings");
      }
      if (data?.version === "sorieum-studio-1")
        throw Error("작곡 스튜디오에서 이 프로젝트를 열어 주세요.");
      if (data?.version === "sorieum-1")
        throw Error("녹음실에서 이 프로젝트를 열어 주세요.");
      const incoming = await parse("check", { score: data });
      const input = data.audio
        ? await Sori.decode(Sori.unpack(data.audio))
        : null;
      if (
        input &&
        Math.abs(
          incoming.duration - (input.samples.length * 1000) / Sori.rate,
        ) > 3
      )
        throw Error("허밍 녹음의 길이와 프로젝트가 일치하지 않아요.");
      display(incoming, input, true, false);
      return;
    }
    const pcm = await readFile(file);
    const basename = file.name
      .replace(/\.[^.]+$/, "")
      .replace(/[\x00-\x1f]/g, "")
      .trim();
    const title = Array.from(basename).slice(0, 60).join("") || "나의 허밍";
    if (pcm.length > 30 * Sori.rate) trim(pcm, title);
    else await receive(Sori.pack(pcm), title);
  } catch (e) {
    fail(e);
  } finally {
    setBusy("");
  }
}
function trim(pcm, title) {
  prepared = pcm;
  sampleTitle = title;
  const length = pcm.length / Sori.rate;
  $("from").max = $("trim").max = Math.floor((length - 0.3) * 100) / 100;
  $("from").value = $("trim").value = 0;
  $("duration").value = 30;
  previewTrim();
  $("clip").showModal();
}
function interval() {
  const len = prepared.length;
  const start = clamp(
    Math.round((+$("from").value || 0) * Sori.rate),
    0,
    len - Math.ceil(0.3 * Sori.rate),
  );
  const count = clamp(
    Math.round((+$("duration").value || 0.3) * Sori.rate),
    Math.ceil(0.3 * Sori.rate),
    Math.min(len - start, 30 * Sori.rate),
  );
  return [start, start + count];
}
function stopClip() {
  if (samplePlayer) {
    samplePlayer.onended = null;
    try {
      samplePlayer.stop();
    } catch {}
    samplePlayer.disconnect();
    samplePlayer = null;
  }
  $("checkClip").textContent = "구간 듣기";
  icon($("checkClip"), "play");
}
function previewTrim() {
  stopClip();
  if (!prepared) return;
  const [a, b] = interval();
  drawEnvelope(
    $("trimGraph"),
    prepared,
    a / prepared.length,
    b / prepared.length,
  );
  $("trim").value = a / Sori.rate;
  $("from").value = (a / Sori.rate).toFixed(2);
  $("duration").max = Math.min(30, (prepared.length - a) / Sori.rate).toFixed(
    2,
  );
  $("duration").value = ((b - a) / Sori.rate).toFixed(2);
}
$("trim").oninput = () => {
  $("from").value = $("trim").value;
  previewTrim();
};
$("from").onchange = $("duration").onchange = previewTrim;
$("clip").onclose = () => {
  stopClip();
  prepared = null;
  const canvas = $("trimGraph");
  canvas.width = canvas.width;
};
$("checkClip").onclick = () => {
  if (samplePlayer) {
    stopClip();
    return;
  }
  const [a, b] = interval();
  player.open();
  const ctx = player.ctx;
  const buf = ctx.createBuffer(1, b - a, Sori.rate);
  buf.copyToChannel(prepared.subarray(a, b), 0);
  samplePlayer = ctx.createBufferSource();
  samplePlayer.buffer = buf;
  samplePlayer.connect(player.output);
  samplePlayer.onended = stopClip;
  samplePlayer.start();
  $("checkClip").textContent = "듣기 정지";
  icon($("checkClip"), "stop");
};
$("import").onclick = () => {
  const [a, b] = interval();
  const clip = prepared.slice(a, b);
  $("clip").close();
  receive(Sori.pack(clip), sampleTitle);
};

function addDevices() {
  for (const [key, label] of Object.entries(shortNames)) {
    $("liveInstrument").append(new Option(label, key));
    const b = button(
      label,
      () => {
        player.open();
        if (player.mode === "hum") {
          player.mode = "music";
          player.updateMix(score.mix);
          paint();
        }
        if (score.instrument === key) {
          if (!player.active) toggle();
          return;
        }
        pendingPlay = true;
        change(() => (score.instrument = key));
      },
      "",
    );
    b.dataset.patch = key;
    $("instruments").append(b);
  }
}
function intervalFor(i) {
  const n = score.notes;
  return [
    i ? n[i - 1].start + n[i - 1].duration : 0,
    n[i + 1]?.start ?? score.duration,
  ];
}
function gaps() {
  let start = 0;
  const sections = [];
  for (let j = 0; j <= score.notes.length; j++) {
    const n = score.notes[j],
      end = n?.start ?? score.duration;
    if (end - start >= 60) sections.push({ start, end, j });
    if (n) start = n.start + n.duration;
  }
  return sections.sort(
    (a, b) =>
      Math.abs(a.start - player.at * 1000) -
      Math.abs(b.start - player.at * 1000),
  );
}
function select(i) {
  if (!score) return;
  index = clamp(i, 0, score.notes.length - 1);
  fields();
  ribbon.sync(score, index, source, meta, player.loop);
}
function fields() {
  const n = score.notes[index];
  const [start, end] = intervalFor(index);
  $("which").textContent = index + 1 + " / " + score.notes.length;
  $("prev").disabled = index === 0;
  $("next").disabled = $("join").disabled = index >= score.notes.length - 1;
  $("remove").disabled = score.notes.length <= 1;
  $("split").disabled = n.duration < 100 || score.notes.length >= 240;
  $("insert").disabled = !gaps().length || score.notes.length >= 240;
  $("pitch").value = n.pitch;
  $("velocity").value = n.velocity;
  $("style").value = n.style;
  $("onset").min = start / 1000;
  $("onset").max = (end - n.duration) / 1000;
  $("onset").value = String(n.start / 1000);
  $("length").max = (end - n.start) / 1000;
  $("length").value = String(n.duration / 1000);
  $("tip").textContent =
    n.certainty < 77
      ? "음높이가 불분명해요. 허밍과 악기를 비교해 들어 보세요."
      : score.snap
        ? "주황색 선은 박자 보정 후의 연주 위치예요. 음표 자체는 원래 시각을 유지해요."
        : "음표를 끌어 높이와 위치를 바꾸고, 오른쪽 끝을 끌어 길이를 조절하세요.";
}
function mix() {
  const ids = Object.keys(labels).filter((id) =>
    id === "hum" ? source : (meta?.buses.includes(id) ?? id === "lead"),
  );
  const wrap = $("mixer");
  if (wrap.dataset.ids !== ids.join()) {
    wrap.replaceChildren();
    wrap.dataset.ids = ids.join();
    for (const id of ids) {
      const el = node("label", labels[id], "slider");
      const slider = node("input");
      slider.type = "range";
      slider.min = 0;
      slider.max = 100;
      slider.id = "mix-" + id;
      const output = node("output");
      output.setAttribute("for", slider.id);
      el.append(slider, output);
      wrap.append(el);
      slider.oninput = () => {
        output.textContent = slider.value;
        player.updateMix({ ...score.mix, [id]: +slider.value });
      };
      slider.onchange = () =>
        change(() => (score.mix[id] = +slider.value), false);
    }
  }
  for (const id of ids) {
    const slider = $("mix-" + id);
    slider.value = score.mix[id];
    slider.nextElementSibling.textContent = slider.value;
  }
}
function paint(refresh = true) {
  if (!score) return;
  if (refresh) {
    reflectTitle();
    $("tighten").hidden = trimBounds()[2] < 160;
    if (document.activeElement !== $("title")) $("title").value = score.title;
    $("count").textContent = score.notes.length + "음";
    all("[data-group]").forEach((b) =>
      press(b, score.ensemble === b.dataset.group),
    );
    for (const id of [
      "register",
      "rhythm",
      "bpm",
      "expression",
      "space",
      "beat",
      "snap",
    ])
      $(id).value = score[id];
    $("follow").checked = !!score.follow;
    $("followOption").hidden = ["none", "free"].includes(score.rhythm);
    for (const id of tickFields)
      $(id).nextElementSibling.textContent = $(id).value;
    all("[data-patch]").forEach((b) =>
      press(b, b.dataset.patch === score.instrument),
    );
    all("[data-listen]").forEach((b) => {
      b.disabled = !source && b.dataset.listen !== "music";
      press(b, player.mode === b.dataset.listen);
    });
    fields();
  }
  if (meta) {
    $("octave").textContent = meta.shift
      ? Math.abs(meta.shift / 12) + "옥타브 " + (meta.shift > 0 ? "위" : "아래")
      : "허밍과 같은 높이";
  } else $("octave").textContent = "";
  const plucked = ["gayageum", "gayageum25", "geomungo", "yanggeum"].includes(
    score.instrument,
  );
  const other = plucked ? "해금" : "가야금";
  const base = score.instrument === "geomungo" ? "25현 가야금" : "거문고";
  $("lineup").textContent =
    score.ensemble === "solo"
      ? "선율은 " + shortNames[score.instrument] + " 한 악기로 연주해요."
      : score.ensemble === "pair"
        ? other + "이 긴 음과 쉼 사이에서 가락을 받아요."
        : other +
          "과 " +
          base +
          (base.endsWith("금") ? "이" : "가") +
          " 가락을 받쳐요." +
          (score.rhythm !== "none" ? " 장단에 징도 더해져요." : "");
  mix();
  ribbon.sync(score, index, source, meta, player.loop);
}
function restartEdit() {
  if (!score) return;
  const n = score.notes[index];
  ribbon.scroll(n.start);
}
for (let key = 36; key <= 84; key++)
  $("pitch").append(new Option(name(key), key));
$("prev").onclick = () => {
  select(index - 1);
  restartEdit();
};
$("next").onclick = () => {
  select(index + 1);
  restartEdit();
};
for (const id of ["pitch", "style", "onset", "length", "velocity"]) {
  $(id).onchange = () =>
    change(() => {
      const n = score.notes[index];
      const [low, high] = intervalFor(index);
      if (id === "pitch") n.pitch = +$("pitch").value;
      if (id === "velocity") n.velocity = validNumber("velocity", 1, 127);
      if (id === "style") n.style = $("style").value;
      if (id === "onset")
        n.start = validNumber("onset", low, high - n.duration, 1000);
      if (id === "length")
        score.notes[index] = crop(
          n,
          n.start,
          validNumber("length", 40, high - n.start, 1000),
        );
    });
}
$("insert").onclick = () =>
  change(() => {
    const gap = gaps()[0];
    if (!gap || score.notes.length >= 240) return;
    const { j, start, end } = gap;
    const at = clamp(Math.round(player.at * 100) * 10, start, end - 60);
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
    index = j;
    restartEdit();
  });
$("remove").onclick = () =>
  change(() => {
    if (score.notes.length === 1) return;
    score.notes.splice(index, 1);
    index = Math.min(index, score.notes.length - 1);
  });
$("split").onclick = () =>
  change(() => {
    const n = score.notes[index];
    if (n.duration < 100 || score.notes.length >= 240) return;
    const dt = Math.round(player.at * 1000) - n.start;
    const length =
      dt >= 50 && dt <= n.duration - 50 ? dt : Math.round(n.duration / 2);
    score.notes.splice(
      index,
      1,
      crop(n, n.start, length),
      crop(n, n.start + length, n.duration - length),
    );
    index++;
  });
$("join").onclick = () =>
  change(() => {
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
        const values = note[key];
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
  });
$("undo").onclick = () => revert(undo, redo);
$("redo").onclick = () => revert(redo, undo);
$("title").onchange = () => {
  change(() => (score.title = $("title").value.trim() || "나의 허밍"), false);
  $("title").value = score.title;
};
$("title").onkeydown = (e) => {
  if (e.key === "Enter" && !e.isComposing) $("title").blur();
};
for (const id of [
  "register",
  "rhythm",
  "bpm",
  "beat",
  "expression",
  "space",
  "snap",
]) {
  $(id).onchange = () =>
    change(() => {
      const el = $(id);
      score[id] =
        el.tagName === "SELECT" ? el.value : validNumber(id, +el.min, +el.max);
    });
}
for (const id of tickFields)
  $(id).oninput = () => ($(id).nextElementSibling.textContent = $(id).value);
$("retry").onclick = () => {
  if (source) receive(source, score.title, "", true);
};
$("follow").onchange = () => change(() => (score.follow = $("follow").checked));
let taps = [];
$("tap").onclick = () => {
  const now = performance.now();
  if (taps.length && now - taps.at(-1) > 1600) taps = [];
  taps.push(now);
  taps = taps.slice(-7);
  if (taps.length >= 3)
    change(
      () =>
        (score.bpm = clamp(
          Math.round((60000 * (taps.length - 1)) / (taps.at(-1) - taps[0])),
          45,
          204,
        )),
    );
  else message("큰 박에 맞춰 두세 번 더 누르세요.");
};
for (const b of all("[data-group]"))
  b.onclick = () => change(() => (score.ensemble = b.dataset.group));
for (const b of all("[data-listen]"))
  b.onclick = () => {
    player.mode = b.dataset.listen;
    player.updateMix(score.mix);
    all("[data-listen]").forEach((el) => press(el, el === b));
    if (!player.active) toggle();
  };
$("resetMix").onclick = () =>
  change(() => (score.mix = { ...defaults }), false);
function toggle() {
  if (lock || !score) return;
  if (player.active) {
    player.pause();
    pendingPlay = false;
    return;
  }
  player.open();
  if (!player.rendered) {
    pendingPlay = true;
    rebuild(true);
  } else player.begin();
}
$("play").onclick = toggle;
$("restart").onclick = () => player.seek(player.loop?.[0] || 0);
$("seek").oninput = () => {
  player.seek(+$("seek").value / 1000);
  ribbon.scroll(player.at * 1000);
};
$("hear").onclick = () => {
  if (!meta) return;
  const [start, length] = meta.notes[index];
  player.pause();
  player.begin([
    Math.max(0, (start - 50) / 1000),
    Math.min(player.length, (start + length + 95) / 1000),
  ]);
};
function repeat(range) {
  const playing = player.active;
  player.pause();
  player.loop = range;
  $("loops").hidden = !range;
  press($("repeat"), !!range);
  if (range) {
    $("loopA").value = range[0].toFixed(3);
    $("loopB").value = range[1].toFixed(3);
    player.seek(range[0]);
  }
  if (playing) player.begin();
  paint(false);
}
$("repeat").onclick = () => repeat(player.loop ? null : [0, player.length]);
$("loopA").onchange = $("loopB").onchange = () => {
  const a = clamp(+$("loopA").value, 0, player.length - 0.05);
  repeat([a, clamp(+$("loopB").value, a + 0.05, player.length)]);
};
$("noteLoop").onclick = () => {
  const n = score.notes[index];
  const [start, length] = meta?.notes[index] || [n.start, n.duration];
  repeat([
    Math.max(0, start / 1000 - 0.04),
    Math.min(player.length, (start + length) / 1000 + 0.09),
  ]);
};
$("allLoop").onclick = () => repeat([0, player.length]);
function formatInfo() {
  const kind = $("format").value;
  $("include").hidden = !source || ["mid", "original"].includes(kind);
  $("publish").hidden = ["original", "project"].includes(kind) || !meta;
  $("include").lastChild.textContent =
    kind === "project"
      ? "프로젝트에 허밍 원음도 저장"
      : "연주에 내 허밍도 포함";
  const withHum = $("voice").checked && source;
  const suffix = withHum
    ? " 원음과 악기가 함께 들려요."
    : " 내 목소리는 들어가지 않아요.";
  $("description").textContent =
    kind === "mid"
      ? "음정과 연주 시각을 옮겨요. 국악기 소리로 듣고 싶다면 WAV를 선택해 주세요."
      : kind === "project"
        ? withHum
          ? "내 목소리가 포함돼요. 공유할 때 확인해 주세요."
          : "보정한 선율과 연주 설정을 저장해요. 원음은 제외돼요."
        : kind === "pack"
          ? "믹스, 악기별 트랙, MIDI와 프로젝트를 묶어요." + suffix
          : kind === "original"
            ? "가져온 허밍 원음을 모노 22.05kHz WAV로 저장해요."
            : "현재 트랙 음량으로 저장해요." + suffix;
}
function deliver(kind) {
  if (!score || lock) return;
  $("title").blur();
  $("format").value = kind;
  $("voice").checked = false;
  $("publish").open = false;
  formatInfo();
  $("deliver").showModal();
}
$("save").onclick = () => deliver("project");
$("export").onclick = () => deliver("wav");
$("format").onchange = $("voice").onchange = formatInfo;
$("copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText($("by").textContent);
    $("copy").textContent = "복사했어요";
  } catch {
    const range = document.createRange();
    range.selectNodeContents($("by"));
    const select = getSelection();
    select.removeAllRanges();
    select.addRange(range);
    $("copy").textContent = "선택한 문구를 Ctrl+C로 복사하세요";
  }
  setTimeout(() => ($("copy").textContent = "출처 문구 복사"), 2900);
};
$("download").onclick = async () => {
  const kind = $("format").value;
  const include = source && $("voice").checked;
  $("deliver").close();
  setBusy("파일을 만들고 있어요");
  try {
    const name = score.title;
    if (kind === "original") {
      message((await saveFile(source.blob, name + "-허밍.wav")).message);
      return;
    }
    if (kind === "project") {
      const checkpoint = JSON.stringify(score);
      const take = loadToken;
      const data = await parse("check", { score });
      if (include) data.audio = source.audio;
      const result = await saveFile(
        new Blob([JSON.stringify(data)], { type: "application/json" }),
        name + ".hum.json",
      );
      if (checkpoint === saved) message(result.message);
      else
        notice.project(
          result,
          () => take === loadToken && JSON.stringify(score) === checkpoint,
          () => {
            saved = checkpoint;
            reflectTitle();
          },
        );
      return;
    }
    const payload = { score };
    if (include && kind !== "mid") {
      payload.withHum = true;
      payload.audio = source.audio;
    }
    const data = await (await request("file/" + kind, payload)).blob();
    message(
      (
        await saveFile(
          data,
          name +
            (payload.withHum ? "-함께" : "") +
            "." +
            (kind === "pack" ? "zip" : kind),
        )
      ).message,
    );
  } catch (e) {
    fail(e);
  } finally {
    setBusy("");
  }
};
$("back").onclick = () => {
  if (leave()) forget();
};
for (const b of all("[data-close]"))
  b.onclick = () => {
    b.closest("dialog").close();
  };
for (const b of all("[data-tune]")) b.onclick = () => example(b.dataset.tune);
$("open").onclick = $("upload").onclick = () => {
  if (!lock && leave()) {
    player.open();
    player.pause();
    $("file").value = "";
    $("file").click();
  }
};
$("file").onchange = () => {
  const file = $("file").files[0];
  $("file").value = "";
  read(file, false);
};
$("again").onclick = $("mic").onclick = () => {
  if (!lock && leave()) {
    player.open();
    player.pause();
    pendingPlay = false;
    $("liveInstrument").value = score?.instrument || "gayageum";
    mic.open();
  }
};
window.addEventListener("dragover", (e) => {
  e.preventDefault();
  if (
    e.dataTransfer.types.includes("Files") &&
    !document.querySelector("dialog[open]") &&
    !lock
  )
    document.body.classList.add("over");
});
window.addEventListener("dragleave", (e) => {
  if (!e.relatedTarget) document.body.classList.remove("over");
});
window.addEventListener("drop", (e) => {
  e.preventDefault();
  document.body.classList.remove("over");
  if (!document.querySelector("dialog[open]")) read(e.dataTransfer.files?.[0]);
});
function help(credits) {
  $("heading").textContent = credits ? "국악기 음원 출처" : "소리이음 사용법";
  $("instructions").hidden = credits;
  $("references").hidden = !credits;
  $("about").showModal();
}
$("help").onclick = $("learn").onclick = () => help(false);
$("credits").onclick = () => help(true);
$("toStudio").onclick = () => {
  if (!score) return;
  pendingPlay = false;
  player.pause();
  const data = { score };
  try {
    sessionStorage.setItem("sori-take", JSON.stringify(data));
    const tab = window.open("/studio#take", "_blank");
    if (tab) tab.opener = null;
    else message("작곡 스튜디오를 열려면 팝업을 허용해 주세요.", true);
  } catch {
    message(
      "작곡 스튜디오로 보내지 못했어요. 허밍 프로젝트를 저장한 뒤 작곡 스튜디오에서 열어 주세요.",
      true,
    );
  } finally {
    try {
      sessionStorage.removeItem("sori-take");
    } catch {}
  }
};
window.addEventListener("beforeunload", (e) => {
  if (dirty() || mic.recording || unheard) {
    e.preventDefault();
    e.returnValue = "";
  }
});
window.addEventListener("pagehide", () => {
  player.pause();
  stopClip();
});
window.addEventListener("keydown", (e) => {
  if (e.isComposing || lock || document.querySelector("dialog[open]")) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === "o") {
    e.preventDefault();
    $("open").click();
    return;
  }
  if (!score) return;
  if (mod && e.key.toLowerCase() === "s") {
    e.preventDefault();
    $("save").click();
    return;
  }
  if (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
  if (mod && e.key.toLowerCase() === "z") {
    e.preventDefault();
    $(e.shiftKey ? "redo" : "undo").click();
    return;
  }
  if (mod && e.key.toLowerCase() === "y") {
    e.preventDefault();
    $("redo").click();
    return;
  }
  if (mod || e.altKey) return;
  if (e.code === "Space") {
    e.preventDefault();
    toggle();
    return;
  }
  const shortcuts = {
    ArrowRight: "next",
    ArrowLeft: "prev",
    Home: "restart",
    Delete: "remove",
  };
  if (shortcuts[e.key]) {
    e.preventDefault();
    $(shortcuts[e.key]).click();
    return;
  }
  if (e.key === "ArrowUp" || e.key === "ArrowDown") {
    e.preventDefault();
    change(() => {
      const n = score.notes[index];
      n.pitch = clamp(
        n.pitch + (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 12 : 1),
        36,
        84,
      );
    });
  }
});
addDevices();
parse("info")
  .then((info) => {
    const box = $("references");
    box.append(
      node(
        "p",
        "국립국악원이 공공누리 제1유형으로 개방한 국악기 디지털 음원(2018년 개편 · 2020년 전용 누리집 공개) 중 단음을 발췌했어요. 소리를 분리하고 음높이, 길이와 음량을 조정해 연주에 사용해요.",
      ),
    );
    for (const [key, item] of Object.entries(info.instruments)) {
      const a = node("a", item.name);
      a.target = "_blank";
      a.rel = "noopener";
      a.href = item.source;
      box.append(a);
      const b = document.querySelector('[data-patch="' + key + '"]');
      if (b)
        b.title =
          item.name + " · " + name(item.range[0]) + " – " + name(item.range[1]);
    }
    box.append(
      node(
        "p",
        "오디오 파일에 출처를 기록해요. 외부에 공개할 때는 내보내기에서 출처 표시 문구를 복사해 함께 적어 주세요.",
      ),
    );
  })
  .catch(fail);
