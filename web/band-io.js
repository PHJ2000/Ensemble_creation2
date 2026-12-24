import {
  parse,
  request,
  loadExample,
  tunes,
  arrangeExample,
  readProject,
} from "./hum-api.js";
import { readFile } from "./hum-player.js";
import { $, node, icon, saveFile } from "./ui.js";
import { BAND_VERSION } from "./band-state.js";
import { choices } from "./band-view.js";
import { mark } from "./band-art.js";

export async function listen(input, title, detection, signal) {
  const answer = await parse(
    "listen",
    { audio: input.audio, title, ...detection },
    signal,
  );
  if (input.instrument) answer.score.instrument = input.instrument;
  return { ...answer, input };
}

export async function example(signal, key = "wind", preset = true) {
  const input = await loadExample(key, signal);
  const take = await listen(input, tunes[key][0], { detail: 50 }, signal);
  if (preset) arrangeExample(take.score, key);
  return take;
}

export async function readTake(file, settings, signal) {
  if (file.name.toLowerCase().endsWith(".json")) {
    const raw = await readProject(file, BAND_VERSION);
    if (raw?.version === BAND_VERSION) return { project: raw };
    const score = await parse("check", { score: raw }, signal);
    const input = raw.audio ? await Sori.restore(raw.audio) : null;
    if (
      input &&
      Math.abs(score.duration - (input.samples.length * 1000) / Sori.rate) > 3
    )
      throw Error("허밍 길이가 맞지 않아요.");
    return { score, input };
  }
  const pcm = await readFile(file);
  if (pcm.length > 30 * Sori.rate)
    throw Error("트랙은 30초까지예요. 허밍 연주에서 구절을 잘라 열어 주세요.");
  const title =
    Array.from(
      file.name
        .replace(/\.[^.]+$/, "")
        .replace(/\p{C}/gu, "")
        .trim(),
    )
      .slice(0, 60)
      .join("") || "나의 허밍";
  return listen(Sori.pack(pcm), title, { ...settings, suggest: true }, signal);
}

export async function reopen(project, signal) {
  const { recordings, ...band } = project;
  if (JSON.stringify(band).length > 2 * 1024 * 1024) throw Error("size");
  const data = await parse("band/check", { band }, signal);
  const inputs = [];
  if (recordings === undefined) return { data, inputs };
  const layers = data.band.layers;
  if (!Array.isArray(recordings) || recordings.length !== layers.length)
    throw Error("허밍 원본과 트랙 수가 맞지 않아요.");
  // Validate all takes before replacing the live project. Audio in this
  // optional private copy is always local PCM, never URLs or embedded tools.
  for (const [i, audio] of recordings.entries()) {
    signal.throwIfAborted();
    if (audio === null) {
      inputs.push(null);
      continue;
    }
    const score = layers[i].score;
    if (!score) throw Error("연결된 트랙에는 허밍 원본을 추가할 수 없어요.");
    const input = await Sori.restore(audio, { pcmOnly: true });
    if (
      Math.abs(score.duration - (input.samples.length * 1000) / Sori.rate) > 3
    )
      throw Error("허밍 길이가 트랙과 맞지 않아요.");
    inputs.push(input);
  }
  return { data, inputs };
}

export async function download(state, kind, index, include, signal) {
  const { band, inputs } = state;
  if (kind === "private") {
    // This separate user-requested file is assembled entirely in the browser.
    const recordings = inputs.map((input) => input?.audio ?? null);
    if (!recordings.some(Boolean)) throw Error("보관할 허밍 원음이 없어요.");
    const copy = new Blob([JSON.stringify({ ...band, recordings })], {
      type: "application/json",
    });
    if (copy.size > 24 * 1024 * 1024) throw Error("size");
    signal.throwIfAborted();
    return saveFile(copy, band.title + "-원음포함.band.json");
  }
  const payload = { band, index };
  let body = payload;
  if (include && inputs[0] && ["wav", "mp3", "flac", "pack"].includes(kind)) {
    // A binary envelope keeps the raw recording in memory. Multipart file
    // parsers can spill long recordings to a temporary file.
    const header = new TextEncoder().encode(
      JSON.stringify({ ...payload, voice: 72 }),
    );
    const size = new DataView(new ArrayBuffer(4));
    size.setUint32(0, header.length, true);
    body = new Blob([size.buffer, header, inputs[0].blob], {
      type: "application/octet-stream",
    });
  }
  const data = await (await request("band/" + kind, body, signal)).blob();
  signal.throwIfAborted();
  const suffix = {
    pack: ".zip",
    stem: "-" + (index + 1) + "-" + band.layers[index].patch + ".wav",
    part: "-" + (index + 1) + "-" + band.layers[index].patch + ".mid",
    project: ".band.json",
  };
  return saveFile(data, band.title + (suffix[kind] || "." + kind));
}

export function choose(info, free, add, mode = "add", current = []) {
  const replace = mode === "replace",
    setup = mode === "setup";
  $("bandPickTitle").textContent = replace
    ? "악기 골라 편성"
    : "함께 연주할 악기";
  $("bandPickHint").textContent = replace
    ? "주선율, 별도 허밍과 고정 트랙 " +
      (info.limit - free) +
      "개는 그대로 둡니다. 나머지 트랙을 선택한 악기로 바꾸고 연주 역할을 자동으로 나눠요."
    : "주선율에 악기를 더해요. 각 트랙의 역할을 바꾸거나 따로 허밍할 수 있어요.";
  const confirm = $("bandPickAdd");
  confirm.textContent = replace ? "이 악기로 편성" : "선택한 악기 추가";
  icon(confirm, replace ? "wand" : "plus");
  if (setup) {
    $("bandPickTitle").textContent = "연주할 악기 고르기";
    $("bandPickHint").textContent =
      "첫 번째 악기가 주선율을 맡아요. 고른 악기 순서대로 한 줄씩 만들어요.";
    confirm.textContent = "선택한 악기로 시작";
  }
  const group = $("bandChoices");
  group.replaceChildren();
  const selected = current.slice(),
    sections = new Map();
  function refresh() {
    $("bandChosen").textContent =
      selected.length + "개 선택 · " + free + "개까지 추가 가능";
    const lead = selected[0];
    const bad = setup && lead && info.instruments[lead].drum;
    if (setup)
      $("bandChosen").textContent = bad
        ? "주선율은 타악기 외의 악기를 먼저 골라 주세요."
        : selected.length + " / " + free + "개 선택";
    $("bandPickAdd").disabled = !selected.length || !!bad;
    const summary = $("bandPicked");
    summary.hidden = !setup;
    if (setup) {
      summary.replaceChildren();
      const clear = node("button", "선택 해제", "quiet");
      clear.onclick = () => {
        selected.length = 0;
        refresh();
      };
      summary.append(clear);
      for (const [i, key] of selected.entries()) {
        const tag = node(
          "button",
          (i === 0 ? "주선율 · " : "") + info.instruments[key].name,
        );
        icon(tag, "close");
        tag.onclick = () => {
          selected.splice(i, 1);
          refresh();
        };
        tag.title = info.instruments[key].name + " 선택 해제";
        summary.append(tag);
      }
    }
    for (const c of group.querySelectorAll("input")) {
      c.checked = selected.includes(c.value);
      c.disabled =
        !info.instruments[c.value].ready ||
        (!c.checked && selected.length >= free);
    }
  }
  for (const [key, item, title] of choices(info, false)) {
    if (!sections.has(title)) {
      const set = node("fieldset");
      set.append(node("legend", title));
      sections.set(title, set);
      group.append(set);
    }
    const label = node("label"),
      input = node("input");
    input.type = "checkbox";
    input.value = key;
    input.onchange = () => {
      if (input.checked) selected.push(key);
      else
        while (selected.includes(key))
          selected.splice(selected.indexOf(key), 1);
      refresh();
    };
    label.append(input, mark(key, item.drum), node("span", item.name));
    if (!item.ready) label.title = "관현악 음원을 설치하면 사용할 수 있어요.";
    sections.get(title).append(label);
  }
  if (!info.orchestra)
    group.append(
      node("p", "관현악은 스튜디오 음원을 설치한 뒤 선택할 수 있어요."),
    );
  const search = $("bandSearch");
  const filter = (text) => text.toLowerCase().replaceAll(/\s/g, "");
  search.value = "";
  search.oninput = () => {
    const needle = filter(search.value);
    let count = 0;
    for (const set of sections.values()) {
      let matches = 0;
      for (const label of set.querySelectorAll("label")) {
        const key = label.querySelector("input").value;
        label.hidden = !filter(info.instruments[key].name + " " + key).includes(
          needle,
        );
        if (!label.hidden) matches++;
      }
      set.hidden = !matches;
      count += matches;
    }
    $("noInstruments").hidden = !!count;
  };
  search.oninput();
  refresh();
  $("bandPickClose").onclick = () => $("bandPicker").close();
  $("bandPickAdd").onclick = () => {
    $("bandPicker").close();
    add([...selected]);
  };
  $("bandPicker").showModal();
  $("bandPicker").scrollTop = 0;
}
