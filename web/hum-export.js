import { $, saveFile } from "./ui.js";
import { parse, request } from "./hum-api.js";

async function copyCredit() {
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
}

export function bindExport({ canOpen, download }) {
  let hasSource = false;
  const includeVoice = () => !$("include").hidden && $("voice").checked;
  function formatInfo() {
    const kind = $("format").value;
    $("include").hidden = !hasSource || ["mid", "original"].includes(kind);
    $("publish").hidden =
      ["original", "project"].includes(kind) || !$("by").textContent;
    $("include").lastChild.textContent =
      kind === "project"
        ? "프로젝트에 허밍 원음도 저장"
        : "연주에 내 허밍도 포함";
    const withHum = includeVoice();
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

  function open(kind) {
    if (!canOpen()) return;
    $("title").blur();
    $("format").value = kind;
    $("voice").checked = false;
    $("publish").open = false;
    formatInfo();
    $("deliver").showModal();
  }
  $("save").onclick = () => open("project");
  $("export").onclick = () => open("wav");
  $("format").onchange = $("voice").onchange = formatInfo;
  $("copy").onclick = copyCredit;
  $("download").onclick = () => {
    const kind = $("format").value;
    const include = includeVoice();
    $("deliver").close();
    download(kind, include);
  };
  return {
    reset(available) {
      hasSource = available;
      $("format").querySelector("[value=original]").disabled = !available;
    },
    credit(value) {
      $("by").textContent = value;
      if ($("deliver").open) formatInfo();
    },
  };
}

// Pass a recording only for an explicit original or a visible opt-in.
export async function saveTake(kind, score, recording) {
  const name = score.title;
  if (kind === "original") return saveFile(recording.blob, name + "-허밍.wav");
  if (kind === "project") {
    const data = await parse("check", { score });
    if (recording) data.audio = recording.audio;
    return saveFile(
      new Blob([JSON.stringify(data)], { type: "application/json" }),
      name + ".hum.json",
    );
  }
  const payload = { score };
  if (recording && kind !== "mid") {
    payload.withHum = true;
    payload.audio = recording.audio;
  }
  const data = await (await request("file/" + kind, payload)).blob();
  const suffix = payload.withHum ? "-함께" : "";
  return saveFile(data, name + suffix + "." + (kind === "pack" ? "zip" : kind));
}
