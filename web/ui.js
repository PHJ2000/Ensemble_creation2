const icons = {
  mic: "M9 11V6a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0M5 11a7 7 0 0 0 14 0m-7 7v3m-3 0h6",
  folder: "M3 6h6l3 3h9v10H3ZM4 12h16",
  save: "M4 3h12l4 4v14H4z M8 3v6h7V3M8 21v-7h8v7",
  export: "M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4",
  help: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM9 9a3 3 0 1 1 5 2.3q-2 1-2 2.5m0 3.1v.1",
  plus: "M4 12h16M12 4v16",
  minus: "M4 12h16",
  undo: "M4 10h9q7 0 7 8M9 5l-5 5 5 5",
  redo: "M20 10h-9q-7 0-7 8M15 5l5 5-5 5",
  prev: "M14 5l-7 7 7 7",
  next: "M10 5l7 7-7 7",
  start: "M5 5v14M19 5 8 12l11 7z",
  play: "M7 4v16l13-8Z",
  pause: "M6 5h4v14H6zM15 5h4v14h-4z",
  stop: "M5 5h14v14H5z",
  loop: "M17 2l4 4-4 4M21 6H7a4 4 0 0 0-4 4v1m4 11-4-4 4-4m-4 4h14a4 4 0 0 0 4-4v-1",
  bounds: "M7 4H4v16h3M17 4h3v16h-3M8 12h8",
  metro: "M10 3h4l6 18H4zM12 16l7-12M7 16h10",
  wave: "M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4",
  pen: "M4 16 16 4a3 3 0 0 1 4 4L8 20l-5 1zM14 6l4 4",
  mix: "M5 3v7m0 4v7m7-18v11m0 4v3m7-18v3m0 4v11M2 10h6v4H2zM9 14h6v4H9zM16 6h6v4h-6z",
  knob: "M5 19a10 10 0 1 1 14 0M12 12l5-5M12 3v2M4 12h1M19 12h1M9 21h6",
  film: "M3 5h18v14H3z M7 5v14M17 5v14M3 9h4M3 15h4M17 9h4M17 15h4M7 12h10",
  piano: "M2 5h20v14H2zM7 5v8h2V5M15 5v8h2V5M8 13v6M16 13v6",
  bolt: "M14 2 4 14h7l-1 8 10-13h-7z",
  info: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 11v6M12 7v.4",
  dice: "M6 3h12q3 0 3 3v12q0 3-3 3H6q-3 0-3-3V6q0-3 3-3z M8 8h.1M12 12h.1M16 16h.1",
  wand: "m3 18 13-13 3 3L6 21ZM12 9l3 3M6 3v5M3.5 5.5h5M18 14v6M15 17h6",
  bars: "M3 6v12m5-12v12m8-12v12m5-12v12M3 10h18M3 14h18",
  cursor: "M5 3l15 10-7 1-3 7z",
  erase: "m3 14 11-11 7 7-10 11H9zM8 9l7 7M11 21h10",
  layers: "m3 8 9-5 9 5-9 5zM3 12l9 5 9-5M3 16l9 5 9-5",
  follow: "M10 4v16M3 12h4M14 12h7m-4-4 4 4-4 4",
  target: "M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0ZM12 2v5M12 17v5M2 12h5M17 12h5",
  speaker: "M4 9h4l5-5v16l-5-5H4zM16 9q3 3 0 6M19 5q6 7 0 14",
  trash: "M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7",
  close: "M5 5l14 14M19 5 5 19",
};
export const $ = (id) => document.getElementById(id);
export const all = (q) => [...document.querySelectorAll(q)];
export const press = (el, on) => el.setAttribute("aria-pressed", String(on));
export function iconSvg(pathData) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", pathData);
  svg.append(path);
  return svg;
}
export function icon(button, name) {
  button.querySelector("svg")?.remove();
  button.prepend(iconSvg(icons[name]));
}
export function node(tag, text, cls) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (cls) el.className = cls;
  return el;
}
export function row(...children) {
  const el = node("div", undefined, "row");
  el.append(...children);
  return el;
}
export function button(text, click, cls = "box") {
  const b = node("button", text, cls);
  b.onclick = click;
  return b;
}
export function dropdown(items, value) {
  const s = node("select");
  for (const [id, title] of Object.entries(items))
    s.append(new Option(title, id));
  s.value = value;
  return s;
}
export function tile(title, sub, action) {
  const b = button("", action, "tile");
  b.append(node("b", title), node("small", sub));
  return b;
}
export function cover(name) {
  const el = node("canvas", undefined, "art");
  el.width = 600;
  el.height = 336;
  const c = el.getContext("2d");
  const sky = c.createLinearGradient(0, 0, 0, 320);
  const colors = {
    dawn: ["#40369a", "#b499e7", "#ffcb99", "#4c428c", "#292856", "#191933"],
    umbrella: [
      "#14233a",
      "#416080",
      "#7fb5b8",
      "#364967",
      "#17233c",
      "#11192c",
    ],
    current: ["#134255", "#31a2b5", "#b9eddb", "#2d7690", "#164569", "#092840"],
  }[name];
  for (let i = 0; i < 3; i++) sky.addColorStop(i * 0.4, colors[i]);
  c.fillStyle = sky;
  c.fillRect(0, 0, 600, 336);
  let seed = 89;
  const rand = () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
  c.fillStyle = "#ffefcf";
  for (let i = 0; i < 108; i++) {
    c.globalAlpha = rand() * 0.6;
    c.fillRect(rand() * 600, rand() * 167, 2, 2);
  }
  c.globalAlpha = 0.93;
  c.beginPath();
  c.arc(417, 133, 54, 0, Math.PI * 2);
  c.fill();
  c.globalAlpha = 1;
  for (let layer = 0; layer < 3; layer++) {
    c.fillStyle = colors[layer + 3];
    c.beginPath();
    c.moveTo(0, 336);
    for (let x = 0; x < 628; x += 16) {
      const y =
        183 +
        layer * 39 +
        25 * Math.sin(x / 67 + 2 * layer) +
        17 * Math.cos(x / 116);
      c.lineTo(x, y + rand() * (name === "current" ? 24 : 10));
      if (name === "umbrella") c.lineTo(x + 16, y);
    }
    c.lineTo(600, 336);
    c.fill();
  }
  if (name === "umbrella") {
    for (let x = 0; x < 600; x += 23) {
      const y = 180 + rand() * 92;
      c.fillStyle = colors[5];
      c.fillRect(x, y, 25, 336 - y);
      for (let j = 0; j < 3; j++) {
        c.fillStyle = rand() > 0.55 ? "#ffcb7d" : "#2d3850";
        c.fillRect(x + 5, y + 8 + 16 * j, 7, 9);
      }
    }
    c.strokeStyle = "#c2edff60";
    for (let i = 0; i < 270; i++) {
      const x = rand() * 640,
        y = rand() * 336;
      c.beginPath();
      c.moveTo(x, y);
      c.lineTo(x - 6, y + 15);
      c.stroke();
    }
  } else if (name === "dawn") {
    c.fillStyle = "#191b37";
    for (let i = 0; i < 5; i++) {
      const dx = 85 + i * 122,
        dy = 86 + 22 * i;
      c.fillRect(dx, dy, 6, 254);
      c.fillRect(dx - 10, dy + 8, 37, 4);
      c.strokeStyle = "#191b37";
      c.lineWidth = 2;
      c.beginPath();
      c.moveTo(dx - 122, dy - 10);
      c.quadraticCurveTo(dx - 78, dy + 23, dx, dy + 11);
      c.stroke();
    }
    c.fillRect(0, 268, 600, 18);
    c.fillStyle = "#ffc37a";
    for (let x = 0; x < 610; x += 21) c.fillRect(x, 273, 15, 5);
  } else {
    c.fillStyle = "#ffeacd";
    c.beginPath();
    c.moveTo(238, 112);
    c.lineTo(238, 221);
    c.lineTo(141, 221);
    c.closePath();
    c.fill();
    c.beginPath();
    c.moveTo(247, 139);
    c.lineTo(310, 222);
    c.lineTo(247, 219);
    c.fill();
    c.fillStyle = "#142a43";
    c.beginPath();
    c.moveTo(130, 227);
    c.lineTo(319, 227);
    c.lineTo(292, 256);
    c.lineTo(164, 256);
    c.fill();
    for (let j = 0; j < 130; j++) {
      c.fillStyle = "#a0f4ea40";
      c.fillRect(rand() * 600, 259 + rand() * 70, rand() * 35, 2);
    }
  }
  el.setAttribute("aria-hidden", "true");
  return el;
}

// A normal browser reports the download request only. The desktop shell can
// additionally tell whether the user actually saved or dismissed the dialog.
export async function saveFile(blob, name) {
  const link = document.createElement("a");
  link.download = name.replace(/[\\/:*?"<>|]/g, "_");
  const url = (link.href = URL.createObjectURL(blob));
  let dispose;
  const feedback = window.sorieumSaveFeedback
    ? new Promise((resolve) => {
        const done = (e) => {
          if (e.detail?.url === url) resolve(e.detail.result);
        };
        window.addEventListener("sorieum-save", done);
        const limit = setTimeout(() => resolve("unknown"), 300000);
        dispose = () => {
          clearTimeout(limit);
          window.removeEventListener("sorieum-save", done);
        };
      })
    : "browser";
  try {
    document.body.append(link);
    link.click();
    const result = await feedback;
    if (result === "cancelled") throw Error("저장을 취소했어요.");
    if (result === "failed")
      throw Error("저장에 실패했어요. 다른 위치에 다시 저장해 주세요.");
    if (!["browser", "saved"].includes(result))
      throw Error("저장이 끝났는지 확인할 수 없어요. 파일을 확인해 주세요.");
    return {
      confirmed: result === "saved",
      message:
        result === "saved"
          ? "파일을 저장했어요."
          : "다운로드를 요청했어요. 브라우저에서 파일을 확인하세요.",
    };
  } finally {
    link.remove();
    dispose?.();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
}

// Keep an unconfirmed download separate from the editor's saved checkpoint.
// A later edit, notice or dismissal must invalidate even an old button reference.
// The text being typed counts as unsaved, but only a committed title
// belongs in undo history. Never replace an active IME composition on repaint.
export function bindTitle(field, fallback, onInput, commit) {
  // studio.score.text rejects Unicode category C. A pasted format mark
  // must not invalidate the whole tab draft on the next load.
  const read = () =>
    field.value.replace(/\p{C}/gu, "").normalize("NFC").trim() || fallback;
  field.oninput = () => onInput();
  field.onchange = () => {
    const title = read();
    field.value = title;
    commit(title);
  };
  field.onkeydown = (event) => {
    if (!event.isComposing && event.key === "Enter") field.blur();
  };
  return {
    read,
    sync(title) {
      if (document.activeElement !== field) field.value = title;
    },
  };
}

export function notices(el, errorClass, normalMs, errorMs) {
  let timer, current;
  function close() {
    clearTimeout(timer);
    current = null;
    el.hidden = true;
    el.replaceChildren();
  }
  function show(text, problem = false) {
    close();
    el.textContent = text;
    el.classList.toggle(errorClass, problem);
    el.hidden = false;
    timer = setTimeout(close, problem ? errorMs : normalMs);
  }
  function refresh() {
    if (current && !current()) close();
  }
  function project(result, matches, markSaved) {
    if (!matches()) {
      show("저장 요청 이후 바뀐 내용이 있어요. 현재 작업을 다시 저장하세요.");
      return;
    }
    if (result.confirmed) {
      markSaved();
      show(result.message);
      return;
    }
    close();
    current = matches;
    const confirm = button(
      "파일을 확인했어요",
      () => {
        if (current !== matches || !matches()) return;
        close();
        markSaved();
        show("확인한 파일을 기준으로 변경 사항을 표시해요.");
      },
      "confirm-save",
    );
    const dismiss = button(
      "닫기",
      () => {
        if (current === matches) close();
      },
      "dismiss-save",
    );
    el.classList.remove(errorClass);
    el.append(
      node("div", "다운로드 폴더에 프로젝트 파일이 있는지 확인하세요."),
      confirm,
      dismiss,
    );
    el.hidden = false;
  }
  return { show, project, refresh };
}
