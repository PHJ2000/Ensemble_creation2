// Plan all the tracks before committing any of them. The same index always
// moves both the transcription and the optional raw recording.
import { $, node, press } from "./ui.js";
import { addTakes, fitInputs, update } from "./band-state.js";
import {
  blank,
  canPlace,
  hasInput,
  newSession,
  putTake,
  replaceBacking,
  rowId,
  vacant,
} from "./band-seats.js";
import { instrument } from "./band-view.js";

export function planFiles(state, takes, suggest = false) {
  const base = suggest ? newSession(0) : state;
  const layers = base.band.layers.slice();
  const free = vacant(base.band);
  const additions = takes.slice(free.length);
  if (additions.length) {
    const proposed = addTakes(suggest ? null : base, additions).band.layers;
    for (const p of proposed.slice(layers.length)) {
      free.push(layers.length);
      layers.push(blank(p.patch, layers.length));
    }
  }
  return {
    band: {
      ...base.band,
      layers,
      accompany: suggest ? false : base.band.accompany,
    },
    inputs: fitInputs(base.inputs, layers.length),
    destinations: free.slice(0, takes.length),
  };
}

export function moveTo(plan, file, target) {
  if (
    !Number.isInteger(file) ||
    file < 0 ||
    file >= plan.destinations.length ||
    !Number.isInteger(target) ||
    !plan.band.layers[target] ||
    !canPlace(plan.band, plan.band.layers[target])
  )
    throw Error("비어 있는 악기 줄을 골라 주세요.");
  const next = plan.destinations.slice();
  const old = next.indexOf(target);
  if (old >= 0) next[old] = next[file];
  next[file] = target;
  return { ...plan, destinations: next };
}

export function assigned(plan, takes, info) {
  const { destinations } = plan;
  if (
    !destinations.length ||
    new Set(destinations).size !== takes.length ||
    destinations.length !== takes.length
  )
    throw Error("한 줄에 허밍 한 개씩 배정해 주세요.");
  let result = { band: plan.band, inputs: plan.inputs };
  takes.forEach((take, i) => {
    const at = destinations[i];
    const row = result.band.layers[at];
    if (!row || !canPlace(plan.band, row))
      throw Error("다른 허밍이 있는 줄이에요.");
    result = putTake(result, at, take, info);
  });
  if (
    !hasInput(plan.band) &&
    result.band.layers[0]?.score &&
    plan.band.title === "나의 합주"
  )
    result.band.title = result.band.layers[0].score.title;
  return { ...result, index: destinations[0] };
}

export function mapFiles(room, takes, files, signal) {
  const { state, info } = room;
  const dialog = $("bandMapping"),
    rows = $("mapRows");
  const canSuggest = !hasInput(state.band);
  let plan, suggested;
  const drafts = new Map();
  $("mapTabs").hidden = !canSuggest;
  function show(target) {
    const free = vacant(plan.band);
    rows.replaceChildren();
    takes.forEach((take, i) => {
      const at = plan.destinations[i];
      const row = node("li");
      const desc = node("div");
      const file = node("b", files[i].name);
      file.title = file.textContent;
      desc.append(
        file,
        node(
          "small",
          (take.score.duration / 1000).toFixed(1) +
            "초 · " +
            take.score.notes.length +
            "음",
        ),
      );
      const dest = node("select");
      dest.setAttribute("aria-label", i + 1 + "번째 허밍을 넣을 트랙");
      for (const index of free) {
        dest.add(
          new Option(
            rowId(index) + (index ? " 트랙" : " 주선율"),
            String(index),
          ),
        );
      }
      dest.value = String(at);
      dest.onchange = () => {
        plan = moveTo(plan, i, +dest.value);
        show([i, 0]);
      };
      const patch = instrument(info, plan.band.layers[at], at, (key) => {
        plan.band = update(plan.band, at, { patch: key });
        show([i, 1]);
      });
      patch.setAttribute("aria-label", i + 1 + "번째 허밍의 악기");
      row.append(desc, dest, patch);
      rows.append(row);
    });
    if (target)
      rows.children[target[0]]
        .querySelectorAll("select")
        [target[1]].focus({ preventScroll: true });
    const extra = free.length - takes.length;
    const hasMain = plan.destinations.includes(0);
    $("mapNote").textContent = hasMain
      ? "1번이 주선율이에요. 이미 고른 번호를 선택하면 두 파일의 자리가 바뀌어요."
      : "기존 허밍은 그대로 두고 빈 줄에 넣어요. 트랙 번호로 자리를 바꿀 수 있어요.";
    if (replaceBacking(plan.band)) {
      $("mapNote").textContent =
        "교체할 반주를 골라 주세요. 직접 넣은 허밍과 고정한 악기는 그대로 남아요.";
      $("mapApply").textContent = takes.length + "개 반주 교체";
      $("mapCount").textContent = "반주가 개별 허밍으로 바뀌어요.";
      return;
    }
    $("mapApply").textContent = takes.length + "개 허밍 넣기";
    $("mapCount").textContent =
      extra && hasMain && plan.band.accompany
        ? "남은 " + extra + "줄에 자동 반주를 넣어요."
        : "적용 후 " +
          plan.band.layers.length +
          "트랙" +
          (extra ? " · 빈 줄 " + extra + "개" : "");
  }
  function make(suggest) {
    if (plan) drafts.set(suggested, plan);
    suggested = suggest;
    plan = drafts.get(suggest) ?? planFiles(state, takes, suggest);
    press($("mapExisting"), !suggest);
    press($("mapSuggested"), suggest);
    show();
  }
  make(
    canSuggest &&
      !room.dirty &&
      room.auto &&
      takes.length > state.band.layers.length,
  );
  $("mapExisting").onclick = () => {
    if (suggested) make(false);
  };
  $("mapSuggested").onclick = () => {
    if (!suggested) make(true);
  };
  $("mapClose").onclick = $("mapCancel").onclick = () => dialog.close();
  return new Promise((resolve, reject) => {
    let result = null;
    const abort = () => dialog.close();
    dialog.addEventListener(
      "close",
      () => {
        signal.removeEventListener("abort", abort);
        rows.replaceChildren();
        $("mapApply").onclick =
          $("mapExisting").onclick =
          $("mapSuggested").onclick =
            null;
        resolve(result);
      },
      { once: true },
    );
    signal.addEventListener("abort", abort, { once: true });
    $("mapApply").onclick = () => {
      try {
        result = assigned(plan, takes, info);
      } catch (error) {
        reject(error);
      }
      dialog.close();
    };
    dialog.showModal();
    $("bandMapBody").scrollTop = 0;
  });
}
