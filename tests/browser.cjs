const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const { chromium } = require("playwright");
const root = process.env.TEST_URL || "http://127.0.0.1:5010";
let browser;
before(async () => {
  browser = await chromium.launch({
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
    args: [
      "--mute-audio",
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
    ],
  });
});
after(async () => browser?.close());
async function setup(t, width = 1220, path = "/record") {
  const page = await browser.newPage({ viewport: { width, height: 840 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => d.accept());
  page.on("request", (r) => {
    if (
      !r.url().startsWith("blob:") &&
      new URL(r.url()).origin !== new URL(root).origin
    )
      errors.push("external request");
  });
  page.setDefaultTimeout(5500);
  await page.goto(new URL(path, root).href);
  await page.waitForSelector("#roll button");
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  return page;
}
async function get(page, kind) {
  await page.click("#export");
  const download = page.waitForEvent("download");
  await page.click("#get-" + kind);
  return readFile(await (await download).path());
}
for (const [language, path, width] of [
  ["ko", "/record", 320],
  ["en", "/en_main", 390],
  ["ja", "/jpn", 790],
  ["zh", "/zh_main", 1376],
]) {
  test("note editing, mixer, and playback in " + language, async (t) => {
    const p = await setup(t, width, path);
    assert.equal(await p.locator("html").getAttribute("lang"), language);
    assert.equal(await p.locator("#roll button").count(), 16);
    assert.equal(await p.inputValue("#bpm"), "120");
    assert.equal(
      await p.evaluate(() => document.documentElement.scrollWidth),
      width,
    );
    await p.click("#guide");
    await p.click("#close");
    await p.locator("#roll button").first().focus();
    await p.keyboard.press("ArrowRight");
    assert.equal(await p.inputValue("#pitch"), "64");
    await p.selectOption("#pitch", "67");
    await p.click("#undo");
    assert.equal(await p.inputValue("#pitch"), "64");
    await p.click("#redo");
    assert.equal(await p.inputValue("#pitch"), "67");
    await p.click("#add");
    assert.equal(await p.locator("#roll button").count(), 17);
    await p.click("#delete");
    await p.click("#air");
    await p.click("#reset");
    assert.equal(await p.isChecked("#on-flute"), true);
    await p.click("#preview");
    await p.waitForFunction(() => !document.querySelector("#player").paused);
    assert.equal(await p.getAttribute("#mix", "aria-pressed"), "true");
    await p.click("#original");
    await p.click("#play");
    await p.click("#on-drum");
    assert.equal(await p.locator("#state.fresh").count(), 0);
    await p.selectOption("#demo", "rhythm");
    await p.waitForSelector("#roll.rhythmic");
    assert.equal(await p.locator("#roll button").count(), 23);
    assert.equal(await p.isDisabled("#pitch"), true);
  });
}
test("four render outputs and editable project round trip", async (t) => {
  const p = await setup(t);
  await p.fill("#bpm", "132");
  await p.locator("#bpm").blur();
  await p.selectOption("#scale", "minor");
  for (const [kind, header] of [
    ["mix", "RIFF"],
    ["pack", "PK"],
    ["midi", "MThd"],
    ["clean", "RIFF"],
  ]) {
    const file = await get(p, kind);
    assert.equal(file.toString("ascii", 0, header.length), header);
  }
  const data = await get(p, "project");
  assert.equal(JSON.parse(data).project.bpm, 132);
  await p.click("#clear");
  assert.equal(await p.locator("#roll button").count(), 0);
  await p.setInputFiles("#project", {
    name: "score.json",
    mimeType: "application/json",
    buffer: data,
  });
  await p.waitForSelector("#roll button");
  assert.equal(await p.inputValue("#bpm"), "132");
  assert.equal(await p.inputValue("#scale"), "minor");
  assert.equal(await p.evaluate(() => localStorage.length), 0);
});
test("invalid and silent files preserve work, then valid audio replaces it", async (t) => {
  const p = await setup(t, 390);
  await p.setInputFiles("#project", {
    name: "x.json",
    mimeType: "application/json",
    buffer: Buffer.from("nothing"),
  });
  await p.waitForSelector("#alert");
  assert.equal(await p.locator("#roll button").count(), 16);
  const source = await (
    await p.request.get(new URL("/api/demo/rhythm", root).href)
  ).body();
  const copy = Buffer.from(source);
  copy.fill(0, 44);
  await p.setInputFiles("#audioInput", {
    name: "silent.wav",
    mimeType: "audio/wav",
    buffer: copy,
  });
  await p.waitForFunction(() =>
    document.querySelector("#alert").textContent.includes("작아요"),
  );
  assert.equal(await p.locator("#roll button").count(), 16);
  await p.setInputFiles("#audioInput", {
    name: "lesson.wav",
    mimeType: "audio/wav",
    buffer: source,
  });
  await p.waitForSelector("#roll.rhythmic");
  assert.equal(await p.locator("#title").textContent(), "lesson.wav");
  await p.selectOption("#mode", "melody");
  await p.click("#analyze");
  await p.waitForSelector("#busy", { state: "hidden" });
  assert.ok((await p.locator("#roll button").count()) > 0);
});
test("fake microphone cancellation and finish both release the stream", async (t) => {
  const p = await setup(t);
  await p.evaluate(() => {
    const open = navigator.mediaDevices.getUserMedia.bind(
      navigator.mediaDevices,
    );
    navigator.mediaDevices.getUserMedia = async (options) => (
      (window.requestedAudio = options.audio),
      (window.stream = await open(options))
    );
  });
  await p.click("#mic");
  await p.waitForSelector("#finish");
  assert.deepEqual(await p.evaluate(() => window.requestedAudio), {
    echoCancellation: { ideal: false },
    noiseSuppression: { ideal: false },
    autoGainControl: { ideal: false },
  });
  await p.click("#cancel");
  assert.equal(await p.evaluate(() => window.stream.active), false);
  await p.click("#mic");
  await p.waitForSelector("#finish");
  await p.waitForFunction(() =>
    document.querySelector("#activity").textContent.includes("1 / 30"),
  );
  await p.click("#finish");
  await p.waitForSelector("#busy", { state: "hidden" });
  assert.equal(await p.evaluate(() => window.stream.active), false);
  assert.equal(await p.locator("#title").textContent(), "직접 녹음");
});
test("restore works with every channel muted. invalid mix rejected", async (t) => {
  const p = await setup(t);
  for (const id of ["source", "guitar", "drum", "cello"])
    await p.uncheck("#on-" + id);
  await p.click("#preview");
  await p.waitForSelector("#alert");
  assert.match(await p.locator("#alert").textContent(), /믹서/);
  const data = await get(p, "project");
  await p.click("#clear");
  await p.setInputFiles("#project", {
    name: "work.json",
    mimeType: "application/json",
    buffer: data,
  });
  await p.waitForSelector("#roll button");
  assert.equal(await p.locator("#parts input:checked").count(), 0);
});

test("practice count-in, audition, WAV, MIDI, and source-only export", async (t) => {
  const p = await setup(t, 375);
  await p.click("#export");
  await p.selectOption("#count-in", "8");
  await p.check("#keep-click");
  assert.match(await p.textContent("#intro-time"), /4\.00/);
  await p.click("#hear-practice");
  await p.waitForFunction(
    () => document.querySelector("#practice-player").duration > 11,
  );
  assert.equal(
    await p.evaluate(() => document.querySelector("#player").paused),
    true,
  );
  await p.selectOption("#count-in", "4");
  assert.ok(await p.isHidden("#practice-player"));
  assert.equal(await p.getAttribute("#practice-player", "src"), null);
  await p.selectOption("#count-in", "8");
  await p.click("#close");
  const wav = await get(p, "practice");
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.readUInt16LE(22), 2);
  assert.equal(wav.readUInt32LE(24), 22050);
  assert.ok(wav.readUInt32LE(40) / (4 * 22050) > 11);
  const mid = await get(p, "practice-midi");
  assert.equal(mid.toString("ascii", 0, 4), "MThd");
  assert.ok(mid.includes(Buffer.from("count-in")));
  assert.ok(!mid.includes(Buffer.from("source")));
  const zip = await get(p, "pack");
  for (const member of [
    "practice/backing.wav",
    "practice/backing.mid",
    "SHA256SUMS.txt",
  ])
    assert.ok(zip.includes(Buffer.from(member)));
  assert.ok(zip.includes(wav) && zip.includes(mid));
  for (const id of ["guitar", "drum", "cello"]) await p.uncheck("#on-" + id);
  await p.click("#export");
  assert.equal(await p.locator("#get-practice").count(), 0);
  assert.match(await p.textContent("fieldset.rehearsal"), /악기/);
  await p.click("#close");
  const original = await get(p, "pack");
  assert.ok(!original.includes(Buffer.from("backing.wav")));
});

test("cancelled practice preview never starts when the old reply arrives", async (t) => {
  const p = await setup(t, 320, "/en_main");
  let resolve;
  const pending = new Promise((r) => (resolve = r));
  let release;
  const gate = new Promise((r) => (release = r));
  await p.route("**/api/render/practice", async (route) => {
    resolve();
    await gate;
    await route.abort().catch(() => {});
  });
  await p.click("#export");
  await p.click("#hear-practice");
  await pending;
  await p.click("#close");
  release();
  await p.click("#export");
  assert.ok(await p.isHidden("#practice-player"));
  assert.ok(await p.isEnabled("#hear-practice"));
  assert.equal(
    await p.evaluate(
      () =>
        document.querySelector("#dialog").scrollWidth <=
        document.querySelector("#dialog").clientWidth,
    ),
    true,
  );
});

test("selected audio uses the original samples, stops on navigation and releases the clip", async (t) => {
  const p = await setup(t, 320);
  const result = await p.evaluate(async () => {
    const button = document.querySelector("#excerpt");
    const player = document.querySelector("#player");
    const start = Number(document.querySelector("#onset").value);
    const length = Number(document.querySelector("#duration").value);
    const make = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    let blob, clip, released;
    URL.createObjectURL = (b) => {
      blob = b;
      return (clip = make(b));
    };
    URL.revokeObjectURL = (url) => {
      released = url;
      revoke(url);
    };
    const before = player.currentTime;
    button.click();
    const active = button.getAttribute("aria-pressed");
    document.querySelector("#next").click();
    const inactive = button.getAttribute("aria-pressed");
    const demo = await (await fetch("/api/demo/melody")).blob();
    const original = await (await Sori.decode(demo)).blob.arrayBuffer();
    const excerpt = await blob.arrayBuffer();
    const first = Math.max(0, Math.floor(((start - 40) * Sori.rate) / 1000));
    const last = Math.ceil(((start + length + 80) * Sori.rate) / 1000);
    const expected = new Int16Array(original, 44).subarray(first, last);
    const got = new Int16Array(excerpt, 44);
    return {
      active,
      inactive,
      released: !!clip && released === clip,
      same:
        got.length === expected.length &&
        got.every((v, i) => v === expected[i]),
      unchanged:
        before === player.currentTime &&
        document.querySelector("#undo").disabled,
    };
  });
  assert.deepEqual(result, {
    active: "true",
    inactive: "false",
    released: true,
    same: true,
    unchanged: true,
  });
  await p.click("#excerpt");
  await p.waitForSelector('#excerpt[aria-pressed="false"]');
  assert.equal(await p.locator("#alert").isVisible(), false);
});
