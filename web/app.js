"use strict";
(() => {
  const $ = (id) => document.getElementById(id);
  const make = (tag, text, cls) => {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (cls) el.className = cls;
    return el;
  };
  const symbols = {
    folder: "M3 6h6l3 3h9v10H3ZM4 12h16",
    upload: "M12 17V4m-5 5 5-5 5 5M4 16v4h16v-4",
    down: "M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4",
    mic: "M9 11V6a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0M5 11a7 7 0 0 0 14 0m-7 7v3m-3 0h6",
    play: "M7 4v16l13-8Z",
    pause: "M7 5h3v14H7Zm7 0h3v14h-3Z",
    trash: "M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7",
    undo: "M4 10h9q7 0 7 8M9 5l-5 5 5 5",
    redo: "M20 10h-9q-7 0-7 8M15 5l5 5-5 5",
    prev: "M15 5l-7 7 7 7",
    next: "M9 5l7 7-7 7",
    plus: "M5 12h14M12 5v14",
    music:
      "M9 17V6l11-3v12M9 9l11-3M9 17a3 3 0 1 1-.01-.01M20 15a3 3 0 1 1-.01-.01",
    guitar:
      "M3 17c-2-4 1-7 4-7q3-5 7-1t-1 7q-1 6-6 5ZM13 11l6-8 2 2-7 7M7 15l2 2",
    pulse: "M3 12h4l3-9 4 18 3-9h4",
    air: "M2 8h12a3 3 0 1 0-3-3M2 12h17a2 2 0 1 1-2 2M2 16h8a3 3 0 1 1-3 3",
    close: "M6 6l12 12M6 18 18 6",
  };
  function icon(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", symbols[name]);
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.append(path);
    return svg;
  }
  document
    .querySelectorAll("[data-i]")
    .forEach((el) => el.prepend(icon(el.dataset.i)));
  const label = (el, s) => {
    el.setAttribute("aria-label", s);
    el.title = s;
  };
  const press = (el, value) => el.setAttribute("aria-pressed", String(value));
  const clamp = (n, lo, hi) => Math.min(Math.max(Math.round(n), lo), hi);
  const channels = [
    "source",
    "guitar",
    "violin",
    "drum",
    "pad",
    "cello",
    "flute",
    "oboe",
  ];
  const styles = {
    folk: [86, 66, 0, 44, 0, 60, 0, 0],
    pulse: [72, 68, 0, 75, 40, 67, 52, 0],
    air: [81, 40, 54, 0, 74, 0, 58, 27],
  };
  const recommended = (style) =>
    Object.fromEntries(channels.map((k, i) => [k, styles[style][i]]));
  const pitches = [
    "C",
    "C♯",
    "D",
    "E♭",
    "E",
    "F",
    "F♯",
    "G",
    "A♭",
    "A",
    "B♭",
    "B",
  ];
  const pitchName = (n) => pitches[n % 12] + (Math.floor(n / 12) - 1);
  const audio = $("player");
  let title = "",
    filename = "",
    data = null,
    project = null,
    current = "source",
    preview = null,
    urls = {},
    selected = 0,
    undo = [],
    redo = [],
    busy = null,
    recordState = "idle",
    warning,
    dirty = false,
    t,
    clipped = false;
  let lang =
    location.pathname.match(/^\/(en|zh|ja)_/)?.[1] ||
    (location.pathname === "/jpn" ? "ja" : "ko");
  const textTitle = () => (title ? t[title] || filename : filename || t.idle);
  function message(code) {
    clearTimeout(warning);
    $("alert").textContent =
      Object.hasOwn(t, code) && typeof t[code] === "string"
        ? t[code]
        : t.failed;
    $("alert").hidden = false;
    warning = setTimeout(() => ($("alert").hidden = true), 5700);
  }
  function activity(code, rec = false, seconds = 0) {
    $("activity").textContent =
      t[code] + (rec ? " · " + seconds + " / 30" + t.second : "");
    $("finish").hidden = !rec;
    if (!$("busy").open) $("busy").showModal();
  }
  async function work(code, task) {
    stopExcerpt();
    if (busy) return;
    const ctl = new AbortController();
    busy = ctl;
    $("alert").hidden = true;
    activity(code);
    try {
      await task(ctl.signal);
    } catch (err) {
      if (!ctl.signal.aborted) message(err.message);
    } finally {
      if (ctl === busy) {
        busy = null;
        $("busy").close();
      }
    }
  }
  async function api(path, body, signal, binary = false) {
    const response = await fetch("/api/" + path, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json", "X-Sorieum": "1" },
      signal,
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({ error: "failed" }));
      throw Error(error.error);
    }
    return binary ? response.blob() : response.json();
  }
  function recordUpdate(state, secs) {
    recordState = state;
    if (state === "idle") $("busy").close();
    else
      activity(
        state === "decoding" ? "decode" : state,
        state === "recording",
        secs,
      );
  }
  const recorder = new Sori.Recorder(
    recordUpdate,
    (blob) => loadSound(blob, "microphone", "", true),
    message,
  );
  function cancel() {
    if (busy) {
      busy.abort();
      busy = null;
    }
    if (recordState !== "idle") recorder.cancel();
    $("busy").close();
  }
  $("cancel").onclick = cancel;
  $("busy").oncancel = (e) => {
    e.preventDefault();
    cancel();
  };
  $("finish").onclick = () => recorder.stop();
  // Keep the transport and export buffers independent of the short audition.
  let excerpt = null;
  function stopExcerpt() {
    if (!excerpt) return;
    const clip = excerpt;
    excerpt = null;
    clip.onended = clip.onerror = null;
    clip.pause();
    URL.revokeObjectURL(clip.src);
    clip.removeAttribute("src");
    clip.load();
    press($("excerpt"), false);
    $("excerpt").querySelector("svg").replaceWith(icon("play"));
  }
  $("excerpt").onclick = () => {
    if (excerpt) return stopExcerpt();
    if (!project) return;
    audio.pause();
    const n = project.notes[selected];
    const from = Math.max(0, Math.floor(((n.start - 40) * Sori.rate) / 1000));
    const until = Math.ceil(((n.start + n.duration + 80) * Sori.rate) / 1000);
    const chunk = data.samples.subarray(from, until);
    if (!chunk.length) return message("noPlay");
    const clip = new Audio();
    excerpt = clip;
    clip.src = URL.createObjectURL(Sori.pack(chunk).blob);
    press($("excerpt"), true);
    $("excerpt").querySelector("svg").replaceWith(icon("pause"));
    clip.onended = () => {
      if (excerpt === clip) stopExcerpt();
    };
    const failed = () => {
      if (excerpt !== clip) return;
      stopExcerpt();
      message("noPlay");
    };
    clip.onerror = failed;
    clip.play().catch(failed);
  };
  function stop() {
    stopExcerpt();
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    Object.values(urls).forEach((url) => URL.revokeObjectURL(url));
    urls = {};
    preview = null;
    current = "source";
  }
  function reset() {
    stop();
    title = filename = "";
    data = project = null;
    selected = 0;
    undo = [];
    redo = [];
    dirty = clipped = false;
    $("mode").value = "auto";
    $("strength").value = 45;
    paint();
  }
  function setProject(input, p, nextTitle, name, isDirty) {
    stop();
    practiceSettings.beats = 4;
    practiceSettings.click = false;
    data = input;
    project = p;
    document
      .querySelectorAll("#parts input[type=range]")
      .forEach((el) => delete el.dataset.prev);
    title = nextTitle;
    filename = name;
    selected = 0;
    undo = [];
    redo = [];
    dirty = isDirty;
    clipped = !!p.clipped;
    urls.source = URL.createObjectURL(input.blob);
    audio.src = urls.source;
    paint();
  }
  function ask() {
    return !dirty || confirm(t.replace);
  }
  async function loadSound(input, id = "", name = "", mic = false) {
    audio.pause();
    return work("decode", async (signal) => {
      let file = input;
      if (typeof input === "string") {
        const res = await fetch("/api/demo/" + input, { signal });
        if (!res.ok) throw Error("failed");
        file = await res.blob();
      }
      const next = await Sori.decode(file, mic);
      signal.throwIfAborted();
      const strength = Number($("strength").value);
      activity("analysis");
      const result = await api(
        "analyze",
        {
          audio: next.audio,
          mode: id.startsWith("demo") ? "auto" : $("mode").value,
          strength,
        },
        signal,
      );
      signal.throwIfAborted();
      const style = result.mode === "melody" ? "folk" : "pulse";
      const p = {
        ...result,
        strength,
        style,
        snap: 60,
        levels: recommended(style),
      };
      setProject(next, p, id, name, mic || !id);
      if (id.startsWith("demo")) $("mode").value = "auto";
    });
  }
  async function restore(file) {
    if (!file || !ask()) return;
    if (file.size > 2097152) {
      message("size");
      return;
    }
    audio.pause();
    await work("decode", async (signal) => {
      let saved;
      try {
        saved = JSON.parse(await file.text());
      } catch {
        throw Error("settings");
      }
      if (
        saved?.version !== "sorieum-1" ||
        typeof saved.audio !== "string" ||
        typeof saved.name !== "string"
      )
        throw Error("settings");
      const p = await api(
        "restore",
        { project: saved.project, version: saved.version, audio: saved.audio },
        signal,
      );
      const blob = Sori.unpack(saved.audio);
      const decoded = await Sori.decode(blob);
      signal.throwIfAborted();
      setProject(
        { ...decoded, blob, audio: saved.audio },
        p,
        "",
        saved.name.slice(0, 90),
        false,
      );
      $("mode").value = p.mode;
    });
  }
  function invalidate() {
    if (current === "mix") use("source", false);
    if (urls.mix) URL.revokeObjectURL(urls.mix);
    delete urls.mix;
    preview = null;
    dirty = true;
  }
  async function render(kind, signal) {
    if (!project) throw Error("noNotes");
    if (kind === "mix" && preview) return preview;
    const blob = await api(
      "render/" + kind,
      { audio: data.audio, project, practice: practiceSettings },
      signal,
      true,
    );
    signal.throwIfAborted();
    if (kind === "mix") {
      preview = blob;
      urls.mix = URL.createObjectURL(preview);
      state();
    }
    return blob;
  }
  function currentEdit() {
    return { score: structuredClone(project), selected };
  }
  function change(mutate) {
    if (!project) return;
    const prev = currentEdit();
    mutate(project);
    if (JSON.stringify(prev.score) !== JSON.stringify(project)) {
      undo.push(prev);
      if (undo.length > 40) undo.shift();
      redo = [];
      invalidate();
    }
    paint();
  }
  function history(from, to) {
    if (!from.length) return;
    to.push(currentEdit());
    const edit = from.pop();
    project = edit.score;
    selected = edit.selected;
    invalidate();
    paint();
  }
  function use(part, start = true, rewind = false) {
    stopExcerpt();
    if (!urls[part]) return;
    const old = audio.currentTime;
    if (part !== current) {
      current = part;
      audio.src = urls[part];
      if (!rewind && Number.isFinite(old)) audio.currentTime = old;
    }
    if (rewind || audio.ended) audio.currentTime = 0;
    if (start)
      audio.play().catch((err) => {
        if (err.name !== "AbortError") message("noPlay");
      });
    else audio.pause();
    transport();
  }
  async function listen(rewind = true) {
    if (!project) return;
    const resume = rewind || !audio.paused;
    audio.pause();
    await work("working", async (signal) => {
      await render("mix", signal);
      use("mix", resume, rewind);
    });
  }
  function transport() {
    $("play").replaceChildren(icon(audio.paused ? "play" : "pause"));
    label($("play"), t[audio.paused ? "play" : "pause"]);
    press($("original"), current === "source");
    press($("mix"), current === "mix");
    position();
  }
  function position() {
    const end = project?.duration || 0;
    const secs = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
    const fraction = end ? Math.min(1, (secs * 1000) / end) : 0;
    $("cursor").style.left = fraction * 100 + "%";
    $("seek").value = Math.round(fraction * 10000);
    const format = (ms) =>
      "00:" + String(Math.floor(ms / 1000)).padStart(2, "0");
    $("clock").textContent = format(secs * 1000) + " / " + format(end);
    $("seek").setAttribute("aria-valuetext", secs.toFixed(1) + t.second);
    if (project) {
      const at = secs * 1000;
      const atNote = project.notes.findLastIndex(
        (n) => n.start <= at && n.start + n.duration > at,
      );
      const old = $("roll").querySelector(".playing");
      if (old && old.dataset.index !== String(atNote))
        old.classList.remove("playing");
      if (!audio.paused && atNote >= 0)
        $("roll").children[atNote]?.classList.add("playing");
      if (audio.paused) old?.classList.remove("playing");
    }
  }
  for (const event of ["pause", "play", "ended", "loadedmetadata"])
    audio.addEventListener(event, transport);
  audio.ontimeupdate = position;
  $("play").onclick = () => (audio.paused ? use(current) : audio.pause());
  $("original").onclick = () => use("source", !audio.paused);
  $("mix").onclick = () => listen(false);
  $("listen").onclick = $("preview").onclick = () => listen();
  $("seek").oninput = () => {
    stopExcerpt();
    if (project)
      audio.currentTime =
        (Number($("seek").value) * project.duration) / 10000000;
  };
  function waveform() {
    const canvas = $("wave");
    const ctx = canvas.getContext("2d");
    const points = 250;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const v = data?.samples;
    const step = v?.length / points;
    const peaks = [];
    for (let i = 0; i < points; i++) {
      let peak = 0;
      if (v)
        for (
          let j = Math.floor(i * step);
          j < (i + 1) * step && j < v.length;
          j++
        )
          peak = Math.max(peak, Math.abs(v[j]));
      peaks.push(peak);
    }
    const scale = 68 / Math.max(0.01, ...peaks);
    ctx.fillStyle = "#9ce9cf";
    peaks.forEach((peak, i) => {
      const h = Math.max(2, peak * scale);
      ctx.fillRect(6 * i + 1, 75 - h, 4, h * 2);
    });
  }
  function choose(index, focus = false) {
    stopExcerpt();
    selected = index;
    Array.from($("roll").children).forEach((b, i) => {
      press(b, i === selected);
      b.tabIndex = i === selected ? 0 : -1;
    });
    const n = project.notes[selected];
    $("index").textContent = selected + 1 + " / " + project.notes.length;
    $("prev").disabled = !selected;
    $("next").disabled = selected === project.notes.length - 1;
    $("delete").disabled = project.notes.length === 1;
    $("add").disabled = project.notes.length === 240;
    $("pitch").disabled = project.mode === "rhythm";
    $("pitch").value = n.pitch;
    $("onset").max = project.duration - 1;
    $("onset").value = n.start;
    $("duration").value = n.duration;
    $("duration").max = 31000;
    $("velocity").value = n.velocity;
    if (focus) $("roll").children[selected].focus();
  }
  function roll() {
    $("roll").replaceChildren();
    if (!project) {
      $("summary").textContent = "";
      return;
    }
    const rhythm = project.mode === "rhythm";
    const notes = project.notes;
    const pitches = notes.map((n) => (rhythm ? n.velocity : n.pitch));
    const mn = Math.min(...pitches);
    const range = Math.max(6, Math.max(...pitches) - mn);
    $("summary").textContent = t[project.mode] + " · " + notes.length + t.count;
    $("roll").classList.toggle("rhythmic", rhythm);
    notes.forEach((n, i) => {
      const name = rhythm ? String(n.velocity) : pitchName(n.pitch);
      const b = make("button");
      b.dataset.index = i;
      const at = n.start / project.duration;
      const width = Math.min(
        (1 - at) * 100,
        (n.duration * 100) / project.duration,
      );
      b.style.left = 100 * at + "%";
      b.style.width = width + "%";
      b.style.bottom = 8 + (67 * (pitches[i] - mn)) / range + "%";
      b.append(make("span", name));
      label(b, t.note + " " + (i + 1) + " · " + name + " · " + n.start + " ms");
      b.onclick = () => {
        choose(i);
        audio.currentTime = n.start / 1000;
        position();
      };
      b.onkeydown = (e) => {
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          e.preventDefault();
          choose(
            clamp(i + (e.key === "ArrowLeft" ? -1 : 1), 0, notes.length - 1),
            true,
          );
        }
      };
      $("roll").append(b);
    });
    choose(selected);
  }
  $("prev").onclick = () => choose(selected - 1);
  $("next").onclick = () => choose(selected + 1);
  const fields = {
    pitch: [36, 96],
    onset: [0, 30000],
    duration: [1, 31000],
    velocity: [1, 127],
  };
  for (const [id, [min, max]] of Object.entries(fields)) {
    $(id).onchange = (e) => {
      const n = project.notes[selected];
      if (!e.target.value) {
        choose(selected);
        return;
      }
      const v = clamp(
        +e.target.value,
        min,
        id === "onset" ? project.duration - 1 : max,
      );
      if (
        id === "onset" &&
        project.notes.some((note) => note !== n && note.start === v)
      ) {
        message("order");
        choose(selected);
        return;
      }
      change((p) => {
        n[id === "onset" ? "start" : id] = v;
        p.notes.sort((a, b) => a.start - b.start);
        selected = p.notes.indexOf(n);
      });
    };
  }
  $("add").onclick = () =>
    change((p) => {
      const n = p.notes[selected];
      const at = p.notes[selected + 1]?.start || p.duration;
      let start = Math.floor((n.start + at) / 2);
      if (start === n.start) {
        const used = new Set(p.notes.map((n) => n.start));
        start = 0;
        while (used.has(start)) start++;
      }
      const next = {
        ...n,
        start,
        duration: Math.max(10, Math.min(n.duration, at - start)),
      };
      p.notes.push(next);
      p.notes.sort((a, b) => a.start - b.start);
      selected = p.notes.indexOf(next);
    });
  $("delete").onclick = () =>
    change((p) => {
      p.notes.splice(selected, 1);
      selected = Math.min(selected, p.notes.length - 1);
    });
  $("undo").onclick = () => history(undo, redo);
  $("redo").onclick = () => history(redo, undo);
  $("tonic").replaceChildren(...pitches.map((key, i) => new Option(key, i)));
  $("pitch").replaceChildren(
    ...Array.from(
      { length: 61 },
      (_, i) => new Option(pitchName(i + 36), i + 36),
    ),
  );
  const parts = channels.map((name, i) => {
    const row = make("div", undefined, "part");
    const check = make("input"),
      level = make("input"),
      title = make("label"),
      value = make("output");
    check.type = "checkbox";
    check.id = "on-" + name;
    title.htmlFor = check.id;
    level.type = "range";
    level.id = "volume-" + name;
    value.setAttribute("for", level.id);
    check.onchange = () =>
      change(
        (p) =>
          (p.levels[name] = check.checked
            ? Number(level.dataset.prev) || 70
            : 0),
      );
    level.oninput = () => {
      value.textContent = level.value;
    };
    level.onchange = () => change((p) => (p.levels[name] = +level.value));
    row.append(check, title, level, value);
    $("parts").append(row);
    return () => {
      const n = project?.levels[name] || 0;
      title.textContent = t[name];
      label(check, t[name] + " · " + t.select);
      label(level, t[name] + " · " + t.volume);
      check.checked = n > 0;
      level.value = n;
      value.textContent = n;
      if (n) level.dataset.prev = n;
      row.classList.toggle("off", !check.checked);
    };
  });
  function state() {
    $("state").textContent = project ? (preview ? t.ready : t.dirty) : "";
    $("state").classList.toggle("fresh", !!preview);
  }
  function paint() {
    const idle = !project;
    $("title").textContent = textTitle();
    $("title").title = textTitle();
    $("meta").textContent = project
      ? (project.duration / 1000).toFixed(1) + t.second + " · 22.05 kHz"
      : "";
    $("clipped").hidden = !clipped;
    $("editor").hidden = idle;
    $("toStudio").hidden = idle || project.mode !== "melody";
    $("mixer").inert = idle;
    for (const id of [
      "clear",
      "play",
      "seek",
      "listen",
      "analyze",
      "mix",
      "original",
      "export",
    ])
      $(id).disabled = idle;
    $("undo").disabled = !undo.length;
    $("redo").disabled = !redo.length;
    const config = project || {
      bpm: 100,
      scale: "major",
      tonic: 0,
      style: "folk",
      strength: 45,
      snap: 60,
    };
    for (const key of ["bpm", "tonic", "scale", "strength", "snap"])
      $(key).value = config[key];
    for (const id of ["strength", "snap"])
      $(id + "Val").textContent = $(id).value + "%";
    for (const style of Object.keys(styles))
      press($(style), config.style === style);
    parts.forEach((update) => update());
    roll();
    waveform();
    transport();
    state();
  }
  $("toStudio").onclick = () => {
    if (project?.mode !== "melody") return;
    stop();
    const { notes, bpm, tonic, scale, mode } = project;
    const data = {
      notes,
      bpm: clamp(bpm, 52, 192),
      tonic,
      scale,
      mode,
      title: textTitle().slice(0, 75),
    };
    try {
      // A new same-origin tab receives a private sessionStorage copy. Remove
      // the hand-off here immediately. Audio data never leaves the recorder.
      sessionStorage.setItem("sori-take", JSON.stringify(data));
      const tab = window.open("/studio#take", "_blank");
      if (tab) tab.opener = null;
      else message("failed");
    } catch {
      message("failed");
    } finally {
      try {
        sessionStorage.removeItem("sori-take");
      } catch {}
    }
  };
  function localize(locale) {
    lang = locale;
    t = Sori.words[locale];
    document.documentElement.lang = lang;
    document.title = t.brand + " · " + t.tagline;
    document
      .querySelectorAll("[data-t]")
      .forEach((el) => (el.textContent = t[el.dataset.t]));
    document
      .querySelectorAll("[data-l]")
      .forEach((el) => label(el, t[el.dataset.l]));
    for (const id of ["onset", "duration"])
      $(id).parentNode.firstChild.textContent = t[id] + " (ms)";
    $("language").value = lang;
    $("demo").replaceChildren(
      new Option(t.demo, ""),
      new Option(t.demo1, "melody"),
      new Option(t.demo2, "rhythm"),
    );
    $("demo").firstChild.disabled = true;
    paint();
  }
  $("language").onchange = (e) => localize(e.target.value);
  for (const key of ["bpm", "tonic", "scale", "strength", "snap"]) {
    const el = $(key);
    if (el.type === "range")
      el.oninput = () => ($(key + "Val").textContent = el.value + "%");
    el.onchange = () => {
      if (!project) return;
      const value =
        key === "scale"
          ? el.value
          : key === "bpm"
            ? clamp(+el.value || project.bpm, 50, 200)
            : Number(el.value);
      change((p) => (p[key] = value));
    };
  }
  for (const style of Object.keys(styles))
    $(style).onclick = () =>
      change((p) => {
        p.style = style;
      });
  $("reset").onclick = () => change((p) => (p.levels = recommended(p.style)));
  $("analyze").onclick = () => {
    if (!confirm(t.reanalyze)) return;
    audio.pause();
    work("analysis", async (signal) => {
      const result = await api(
        "analyze",
        {
          audio: data.audio,
          mode: $("mode").value,
          strength: project.strength,
        },
        signal,
      );
      signal.throwIfAborted();
      change((p) => {
        Object.assign(p, result);
        selected = 0;
      });
    });
  };
  $("clear").onclick = () => {
    if (confirm(t.clearPrompt)) reset();
  };
  $("demo").onchange = (e) => {
    const mode = e.target.value;
    e.target.value = "";
    if (ask()) loadSound(mode, mode === "melody" ? "demo1" : "demo2");
  };
  $("upload").onclick = () => $("audioInput").click();
  $("audioInput").onchange = (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (file && ask()) loadSound(file, "", file.name.slice(0, 90));
  };
  $("open").onclick = () => $("project").click();
  $("project").onchange = (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    restore(file);
  };
  $("mic").onclick = () => {
    if (ask()) {
      audio.pause();
      stopExcerpt();
      recorder.start();
    }
  };
  const practiceSettings = { beats: 4, click: false };

  function practicePanel(body) {
    const panel = make("fieldset", undefined, "rehearsal");
    panel.append(make("legend", t.practice));
    const enabled = channels.slice(1).some((name) => project.levels[name] > 0);
    if (!enabled) {
      panel.append(make("p", t.noBacking));
      body.append(panel);
      return;
    }
    const intro = make("p", t.practiceHint);
    const options = make("div", undefined, "count-options");
    const count = make("select");
    count.id = "count-in";
    label(count, t.countIn);
    for (const beats of [4, 8])
      count.add(new Option(t.countIn + " · " + beats, String(beats)));
    count.value = String(practiceSettings.beats);
    const keep = make("input");
    keep.type = "checkbox";
    keep.id = "keep-click";
    keep.checked = practiceSettings.click;
    const keepLabel = make("label");
    keepLabel.append(keep, document.createTextNode(t.keepBeat));
    options.append(count, keepLabel);
    const duration = make("output");
    duration.id = "intro-time";
    duration.setAttribute("for", "count-in");
    const note = make("p");
    note.setAttribute("role", "status");
    note.hidden = true;
    const play = make("button", t.tryPractice);
    play.id = "hear-practice";
    play.prepend(icon("play"));
    const player = make("audio");
    player.controls = true;
    player.hidden = true;
    player.id = "practice-player";
    label(player, t.practice);
    let controller, url;
    const closeSignal = new AbortController();
    function discard() {
      controller?.abort();
      controller = null;
      player.pause();
      player.removeAttribute("src");
      player.load();
      player.hidden = true;
      if (url) URL.revokeObjectURL(url);
      url = null;
      note.hidden = true;
      play.disabled = false;
      play.hidden = false;
    }
    function update() {
      discard();
      practiceSettings.beats = Number(count.value);
      practiceSettings.click = keep.checked;
      const seconds = ((60 * practiceSettings.beats) / project.bpm).toFixed(2);
      duration.textContent = `${project.bpm} BPM · ${t.firstBeat} ${seconds} ${t.second}`;
    }
    count.onchange = keep.onchange = update;
    play.onclick = async () => {
      audio.pause();
      const job = new AbortController();
      controller = job;
      play.disabled = true;
      note.textContent = t.working;
      note.hidden = false;
      try {
        const rendered = await render("practice", job.signal);
        if (job !== controller || !$("dialog").open) return;
        url = URL.createObjectURL(rendered);
        player.src = url;
        player.hidden = false;
        play.hidden = true;
        note.hidden = true;
        await player.play();
      } catch (error) {
        if (job !== controller || job.signal.aborted) return;
        note.textContent = Object.hasOwn(t, error.message)
          ? t[error.message]
          : url
            ? t.noPlay
            : t.failed;
        note.hidden = false;
        play.disabled = false;
      }
    };
    const downloads = make("div", undefined, "practice-files");
    for (const kind of ["practice", "practice-midi"]) {
      const midi = kind === "practice-midi";
      const button = make("button", midi ? "MIDI" : "WAV");
      button.id = "get-" + kind;
      button.prepend(icon("down"));
      label(button, t.practice + " · " + (midi ? "MIDI" : "WAV"));
      button.onclick = () => {
        discard();
        $("dialog").close();
        work("working", async (signal) => {
          const file = await render(kind, signal);
          Sori.download(file, "Sorieum-backing." + (midi ? "mid" : "wav"));
        });
      };
      downloads.append(button);
    }
    panel.append(intro, options, duration, play, note, player, downloads);
    body.append(panel);
    update();
    $("dialog").addEventListener(
      "close",
      () => {
        discard();
        closeSignal.abort();
      },
      { once: true },
    );
    window.addEventListener("pagehide", discard, {
      once: true,
      signal: closeSignal.signal,
    });
  }

  function modal(kind) {
    stopExcerpt();
    $("modalTitle").textContent = t[kind];
    const body = $("body");
    body.replaceChildren();
    if (kind === "guide") {
      const list = make("ol");
      t.instructions.forEach((s) => list.append(make("li", s)));
      body.append(list, make("p", t.privacy));
    } else {
      const ext = {
        mix: ".wav",
        midi: ".mid",
        pack: ".zip",
        clean: ".wav",
        project: ".sorieum.json",
      };
      for (const [format, suffix] of Object.entries(ext)) {
        const button = make("button", t[format + "File"]);
        button.id = "get-" + format;
        button.prepend(icon("down"));
        button.onclick = () => {
          $("dialog").close();
          const name = "Sorieum-" + format + suffix;
          if (format === "project") {
            const raw = {
              version: "sorieum-1",
              name: textTitle(),
              audio: data.audio,
              project,
            };
            Sori.download(
              new Blob([JSON.stringify(raw)], { type: "application/json" }),
              name,
            );
          } else
            work("working", async (signal) => {
              Sori.download(await render(format, signal), name);
            });
        };
        body.append(button);
      }
      practicePanel(body);
      body.append(make("p", t.privacy));
    }
    $("dialog").showModal();
  }
  $("guide").onclick = () => modal("guide");
  $("export").onclick = () => modal("export");
  $("close").onclick = () => $("dialog").close();
  window.addEventListener("beforeunload", (e) => {
    if (dirty || recordState !== "idle") {
      e.preventDefault();
      e.returnValue = "";
    }
  });
  document.addEventListener("visibilitychange", () => {
    stopExcerpt();
    if (document.hidden && recordState !== "idle") cancel();
  });
  window.addEventListener("pagehide", () => {
    stopExcerpt();
    cancel();
    audio.pause();
  });
  localize(lang);
  loadSound("melody", "demo1").then(() => {
    if (/tutorial$|instrument$/.test(location.pathname)) modal("guide");
    else if (project && /compose_finish$/.test(location.pathname))
      modal("export");
  });
})();
