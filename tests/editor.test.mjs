import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { EditHistory, EditQueue } from "../web/edit-history.js";
import {
  closestGap,
  insertNote,
  removeNote,
  splitNote,
  joinNote,
  intervalFor,
  fitPhrase,
  comparisonRange,
  trimBounds,
  crop,
} from "../web/hum-edit.js";
import { clamp, pitchName, noteName, time } from "../web/music-display.js";
import { Preview } from "../web/hum-player.js";
import { matchLead, studioArchive } from "../web/studio-archive.js";
import { request } from "../web/hum-api.js";
import { RenderJob } from "../web/studio-render.js";
import { withLevel, defaultMix } from "../web/studio-mixer.js";
import {
  exampleVerse,
  lyricText,
  lyricsAfterEdit,
  syllables,
} from "../web/studio-lyrics.js";

import {
  clearTake,
  hasMelody,
  newSession,
  protectedTail,
  putTake,
  readyToFill,
  sized,
  vacant,
} from "../web/band-seats.js";
import { levels, promote, update } from "../web/band-state.js";
import { assigned, moveTo, planFiles } from "../web/band-mapping.js";

test("pitch spelling differs by workspace and timeline edits preserve fractions", () => {
  assert.equal(noteName(61), "도♯4");
  assert.equal(pitchName(61), "C♯4");
  assert.equal(time(62.4), "1:02.4");
  assert.equal(clamp(0.376, 0, 1), 0.376);
  assert.equal(clamp(-2, 0, 1), 0);
  assert.equal(clamp(2, 0, 1), 1);
});

test("bounded undo and redo retain the recording identity, a fresh edit clears redo", () => {
  for (const limit of [40, 60, 64]) {
    const history = new EditHistory(limit);
    const source = { samples: new Float32Array(20) };
    for (let i = 0; i <= limit; i++) history.remember({ i, source });
    let step = { i: limit + 1, source };
    for (let i = limit; i > 0; i--) {
      step = history.move(true, step);
      assert.equal(step.i, i);
      assert.equal(step.source, source);
    }
    assert.equal(history.move(true, step), undefined);
    assert.equal(history.canUndo, false);
    assert.equal(history.move(false, step).i, 2);
    history.remember(step);
    assert.equal(history.canRedo, false);
    history.clear();
    assert.equal(history.canUndo, false);
  }
});

test("a stale validation cannot consume a newer history entry", () => {
  const history = new EditHistory(2);
  history.remember({ title: "처음" });
  const old = history.peek(true);
  history.remember({ title: "새 곡" });
  assert.equal(history.move(true, {}, old), undefined);
  assert.equal(history.peek(true).title, "새 곡");
  assert.equal(history.canRedo, false);
});

test("save waits for edits added during validation even if an earlier edit failed", async () => {
  const queue = new EditQueue(),
    calls = [];
  const failed = queue.run(async () => {
    calls.push("first");
    await setImmediate();
    queue.run(async () => {
      await setImmediate();
      calls.push("last");
    });
    throw Error("invalid");
  });
  const rejected = assert.rejects(failed, /invalid/);
  queue.run(() => calls.push("next"));
  await queue.settle();
  assert.deepEqual(calls, ["first", "next", "last"]);
  await rejected;
});

const note = (start, duration, pitch = 65) => ({
  start,
  duration,
  pitch,
  curve: [-20, 0, 20],
  levels: [50, 100, 70],
});

test("closest gap uses its start, preserves ties and ignores gaps shorter than 60 ms", () => {
  const score = { duration: 459, notes: [note(100, 100), note(300, 100)] };
  assert.deepEqual(closestGap(score, 0.1), { j: 0, start: 0, end: 100 });
  assert.deepEqual(closestGap(score, 0.43), { j: 1, start: 200, end: 300 });
  assert.equal(insertNote(score, 0, 0.43), 1);
  assert.deepEqual(intervalFor(score, 1), [200, 300]);
  assert.equal(score.notes[1].start, 240);
  assert.equal(score.notes[1].duration, 60);
  assert.equal(insertNote(score, 1, 0.002), 0);
  assert.equal(closestGap(score, 0.0), null);
});

test("insertion rounds the player clock directly to the existing 10 ms grid", () => {
  const score = { duration: 800, notes: [note(500, 300)] };
  assert.equal(insertNote(score, 0, 0.145), 0);
  assert.equal(score.notes[0].start, 140);
});

test("trim preserves pickup and tail, cropping interpolates dynamics and bounds pitch", () => {
  const n = note(400, 600);
  assert.deepEqual(
    trimBounds({ duration: 2000, notes: [n] }),
    [260, 1180, 1080],
  );
  const half = crop(n, 550, 300, 2);
  assert.equal(half.pitch, 67);
  assert.deepEqual([half.curve[0], half.curve.at(-1)], [-200, -190]);
  assert.deepEqual([half.levels[0], half.levels.at(-1)], [75, 85]);
  assert.deepEqual(n, note(400, 600));
});

test("split uses the midpoint near either edge, join retains the bend and final level", () => {
  const score = { duration: 800, notes: [note(100, 401)] };
  assert.equal(splitNote(score, 0, 0.105), 1);
  assert.deepEqual(
    score.notes.map((n) => [n.start, n.duration]),
    [
      [100, 201],
      [301, 200],
    ],
  );
  assert.equal(score.notes[0].curve.at(-1), score.notes[1].curve[0]);
  score.notes[1].pitch += 6;
  joinNote(score, 0);
  assert.equal(score.notes.length, 1);
  assert.equal(score.notes[0].duration, 401);
  assert.equal(score.notes[0].curve.at(-1), 200);
  assert.equal(score.notes[0].levels.at(-1), 70);
  assert.equal(removeNote(score, 0), 0);
  assert.equal(score.notes.length, 1);
  assert.equal(splitNote(score, 0, 0.15), 1);
  assert.equal(score.notes[0].duration, 50);
  assert.equal(splitNote(score, 0, 0.125), 0);
  assert.equal(removeNote(score, 1), 0);
});

test("a full score rejects both insertion and splitting", () => {
  const score = {
    duration: 30000,
    notes: Array.from({ length: 240 }, (_, i) => note(i * 110, 100)),
  };
  const old = structuredClone(score);
  assert.equal(insertNote(score, 0, 29.8), null);
  assert.equal(splitNote(score, 0, 0.05), 0);
  assert.deepEqual(score, old);
});

test("changing instruments ignores old bytes, canceled errors, and pending timers", async () => {
  const preview = new Preview(),
    results = [];
  const collect = (value) => results.push(value);
  const start = () =>
    new Promise((resolve) => {
      preview.schedule(
        (signal) =>
          new Promise((finish, fail) => resolve({ signal, finish, fail })),
        collect,
        collect,
        0,
      );
    });
  preview.schedule(() => "skipped", collect, collect, 0);
  const first = await start();
  const second = await start();
  assert.ok(first.signal.aborted);
  first.finish("old");
  await setImmediate();
  assert.ok(!second.signal.aborted);
  const third = await start();
  second.fail(Error("stale error"));
  third.finish("last");
  await setImmediate();
  const lost = await start();
  preview.cancel();
  lost.finish("forgotten");
  await setImmediate();
  assert.deepEqual(results, ["last"]);
});

test("changing a lineup skips obsolete previews and leaves edits free to proceed", async (t) => {
  const sent = [];
  let answer;
  const first = new AbortController(),
    second = new AbortController();
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const { take } = JSON.parse(options.body);
    sent.push(take);
    if (take === 1)
      await new Promise((resolve) => {
        answer = resolve;
      });
    return { ok: true, take };
  });
  const one = request("band/play", { take: 1 }, first.signal);
  first.abort();
  const two = request("band/play", { take: 2 }, second.signal);
  second.abort();
  const latest = request("band/play", { take: 3 });
  assert.equal((await request("band/check", { take: 4 })).take, 4);
  assert.deepEqual(sent, [1, 4]);
  answer();
  await Promise.all([
    assert.rejects(one, { name: "AbortError" }),
    assert.rejects(two, { name: "AbortError" }),
  ]);
  assert.equal((await latest).take, 3);
  assert.deepEqual(sent, [1, 4, 3]);
});

test("a stalled cancelled preview releases the latest request even without headers", async (t) => {
  const first = new AbortController();
  let expire;
  t.mock.method(globalThis, "setTimeout", (fn) => {
    expire = fn;
  });
  t.mock.method(globalThis, "fetch", async (_, { signal, body }) => {
    if (JSON.parse(body).take === 1) {
      await new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        }),
      );
    }
    return { ok: true };
  });
  const one = request("band/play", { take: 1 }, first.signal);
  first.abort();
  const next = request("band/play", { take: 2 });
  expire();
  await assert.rejects(one, { name: "AbortError" });
  assert.ok((await next).ok);
});

test("a read-only example can open when the previous preview releases its slot", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "setTimeout", (resume) => queueMicrotask(resume));
  t.mock.method(globalThis, "fetch", async (_, options) => {
    assert.equal(options.method, undefined);
    if (++calls <= 11)
      return { ok: false, status: 429, json: async () => ({ error: "busy" }) };
    return { ok: true };
  });
  assert.ok((await request("example/wind")).ok);
  assert.equal(calls, 12);
});

test("a busy file open has a limit and closing the tab cancels a pending retry", async (t) => {
  const delays = [];
  let calls = 0;
  const abort = new AbortController();
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return { ok: false, status: 429, json: async () => ({ error: "busy" }) };
  });
  t.mock.method(globalThis, "setTimeout", (resume, ms) => {
    delays.push(ms);
    queueMicrotask(resume);
  });
  await assert.rejects(request("band/check", {}), /busy/);
  assert.equal(calls, 21);
  assert.equal(
    delays.reduce((a, b) => a + b, 0),
    15500,
  );
  const take = request("listen", {}, abort.signal);
  abort.abort();
  await assert.rejects(take, { name: "AbortError" });
  assert.equal(calls, 22);
});

test("a busy renderer retries only the current preview, using the original request body", async (t) => {
  const delays = [],
    bodies = [];
  const input = { title: "처음" };
  t.mock.method(globalThis, "setTimeout", (resume, ms) => {
    delays.push(ms);
    input.title = "바꿈";
    queueMicrotask(resume);
  });
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    bodies.push(options.body);
    return { ok: false, status: 429, json: async () => ({ error: "busy" }) };
  });
  await assert.rejects(request("band/play", input), /busy/);
  assert.equal(bodies.length, 11);
  assert.equal(
    delays.reduce((a, b) => a + b, 0),
    5500,
  );
  assert.deepEqual([...new Set(bodies)], [JSON.stringify({ title: "처음" })]);
  for (const path of [
    "band/pack",
    "band/mid",
    "band/project",
    "file/wav",
    "song/pack",
  ]) {
    const n = bodies.length;
    await assert.rejects(request(path, input), /busy/);
    assert.equal(bodies.length, n + 1);
  }
});

test("an abandoned preview never wakes up and issues a stale request", async (t) => {
  const abort = new AbortController();
  let sent = 0;
  t.mock.method(globalThis, "fetch", async () => {
    sent++;
    return { ok: false, status: 429, json: async () => ({ error: "busy" }) };
  });
  t.mock.method(globalThis, "setTimeout", (resume) => {
    abort.abort();
    queueMicrotask(resume);
  });
  await assert.rejects(request("play", {}, abort.signal), {
    name: "AbortError",
  });
  assert.equal(sent, 1);
});

test("failure of the current preview is reported and a retry still works", async () => {
  const preview = new Preview();
  const render = (task) =>
    new Promise((resolve) => preview.schedule(task, resolve, resolve, 0));
  const failure = Error("busy");
  assert.equal(
    await render(() => {
      throw failure;
    }),
    failure,
  );
  assert.equal(await render(() => "retry"), "retry");
});

test("Korean lyrics preserve words, tags, held syllables and edits during composition", () => {
  const song = {
    lead: "singer",
    meter: 4,
    bars: [{ section: "verse" }, { section: "chorus" }],
    notes: [
      { at: 0, length: 4, lyric: "한" },
      { at: 4, length: 4, lyric: "+" },
      { at: 8, length: 4, lyric: "날", word: true },
      { at: 16, length: 4, lyric: "봄" },
    ],
  };
  assert.equal(lyricText(song), "[절]\n한+ 날\n[후렴]\n봄");
  assert.equal(syllables(lyricText(song)), 4);
  assert.deepEqual(
    lyricsAfterEdit(song, "새 가사", true, "전 가사", {
      lyrics: "이전",
      draft: false,
    }),
    { text: "새 가사", draft: true },
  );
  assert.equal(lyricsAfterEdit(song, "초안", true, "초안", {}), null);
  assert.deepEqual(
    lyricsAfterEdit(song, "초안", true, "초안", { replaceLyrics: true }),
    { text: lyricText(song), draft: false },
  );
});

test("a sample verse is only offered for the matching untouched instrumental tune", () => {
  const tune = {
    title: "잔물결",
    lead: "haegeum",
    notes: Array(15).fill({ lyric: "라" }),
  };
  assert.equal(lyricText(tune), "");
  // 12 syllables across 15 notes. The singer stretches three vowels.
  assert.equal(syllables(exampleVerse(tune, true, "")), 12);
  assert.equal(exampleVerse(tune, true, "쓰는 중"), "");
  assert.equal(exampleVerse(tune, false, ""), "");
  tune.notes.pop();
  assert.equal(exampleVerse(tune, true, ""), "");
});

test("an early cancellation waits for and cancels the correct server token once", async () => {
  const calls = [];
  let started;
  const pending = new Promise((resolve) => {
    started = resolve;
  });
  const job = new RenderJob(async (path, body) => {
    calls.push([path, body]);
    if (path === "render") return pending;
  });
  const song = { lead: "gayageum" };
  const result = job.run(song, assert.fail, assert.fail);
  job.cancel();
  job.cancel();
  started({ token: "new" });
  assert.equal(await result, undefined);
  assert.deepEqual(calls, [
    ["render", { song }],
    ["cancel", { token: "new" }],
  ]);
});

test("a cancellation while decoding discards every track and skips the next request", async () => {
  const calls = [];
  let network;
  const job = new RenderJob(async (path, body, binary, signal) => {
    calls.push(path);
    if (path === "render") return { token: "token" };
    assert.equal(body.token, "token");
    if (path === "status")
      return { state: "done", channels: ["lead", "gugak", "drums"] };
    if (path === "cancel") return;
    network = signal;
    assert.equal(binary, true);
    return { arrayBuffer: async () => path };
  });
  const result = await job.run(
    { lead: "singer" },
    async (bytes) => {
      if (bytes === "listen/gugak") job.cancel();
      return bytes;
    },
    () => {},
  );
  assert.equal(result, undefined);
  assert.equal(network.aborted, true);
  assert.deepEqual(calls, [
    "render",
    "status",
    "listen/lead",
    "listen/gugak",
    "cancel",
  ]);
});

test("a finished render releases the complete set with its own progress and token", async () => {
  let waiting = true;
  const job = new RenderJob(async (path) => {
    if (path === "render") return { token: "t" };
    if (path === "status") {
      if (waiting) {
        waiting = false;
        return {
          state: "working",
          stages: { orchestra: [1, 1], vocal: [1, 2] },
        };
      }
      return { state: "done", channels: ["lead", "gugak"] };
    }
    return { arrayBuffer: async () => path };
  });
  const progress = [];
  const result = await job.run(
    { lead: "singer" },
    async (bytes) => bytes.split("/").pop(),
    (label, value) => progress.push([label, value]),
  );
  assert.deepEqual(progress[0], ["가창 1 / 2", 40]);
  assert.deepEqual(progress.at(-1), ["트랙 불러오기 2 / 2", 100]);
  assert.deepEqual(result, {
    token: "t",
    buffers: { lead: "lead", gugak: "gugak" },
  });
});

test("a failed job does not attempt to decode incomplete tracks", async () => {
  const job = new RenderJob(async (path) =>
    path === "render"
      ? { token: "t" }
      : { state: "failed", error: "연주 오류" },
  );
  await assert.rejects(
    job.run({ lead: "singer" }, assert.fail, assert.fail),
    /연주 오류/,
  );
});

test("a mixer preview never mutates the old score and treats zero as a value", () => {
  const lead = { level: 80, pan: -15, solo: true, mute: false };
  const other = { ...lead };
  const song = { mix: { lead, other } };
  const muted = withLevel(song, "lead", "mute");
  const silent = withLevel(muted, "lead", "level", 0);
  assert.equal(song.mix.lead.mute, false);
  assert.equal(muted.mix.lead.mute, true);
  assert.equal(muted.mix.lead.level, 80);
  assert.equal(silent.mix.lead.level, 0);
  assert.equal(silent.mix.other, other);
  assert.equal(withLevel(silent, "lead", "level", 0), silent);
  assert.equal(withLevel(silent, "missing", "mute"), silent);
  const reset = defaultMix(silent);
  assert.deepEqual(reset.lead, {
    level: 100,
    pan: 0,
    solo: false,
    mute: false,
  });
  assert.notEqual(reset.lead, reset.other);
});

const sung = (start, duration, pitch) => ({
  pitch,
  start,
  duration,
  velocity: 86,
  style: "auto",
  certainty: 90,
  curve: [-10, 30, 20],
  levels: [50, 100, 80],
});
test("re-sung phrases keep their neighbours, expression, internal rests and exact end", () => {
  const notes = [
    sung(200, 180, 55),
    sung(450, 200, 56),
    sung(750, 600, 57),
    sung(1350, 850, 58),
  ];
  const take = [sung(600, 250, 60), sung(950, 100, 62)];
  const snap = structuredClone({ notes, take });
  const result = fitPhrase({ notes }, 1, 2, take);
  assert.deepEqual(result, [
    notes[0],
    sung(450, 500, 60),
    sung(1150, 200, 62),
    notes[3],
  ]);
  result[1].curve[0] = 83;
  assert.deepEqual({ notes, take }, snap);
});
test("a one-note retake can compress or extend its contour without exceeding shape limits", () => {
  const long = sung(800, 26000, 65);
  long.curve = Array.from({ length: 900 }, (_, i) => Math.round(i / 10));
  const [small] = fitPhrase({ notes: [sung(10, 40, 57)] }, 0, 0, [long]);
  assert.deepEqual(small.curve, [0, 90]);
  assert.equal(small.start, 10);
  assert.equal(small.duration, 40);
  assert.equal(small.pitch, 65);
});
test("short runs fit exactly without overlap even when a pause consumes most of the take", () => {
  const score = { notes: [sung(80, 120, 50)] };
  const take = [sung(0, 100, 60), sung(105, 2600, 61), sung(5020, 200, 62)];
  const result = fitPhrase(score, 0, 0, take);
  assert.deepEqual(
    result.map((n) => [n.start, n.duration]),
    [
      [80, 40],
      [120, 40],
      [160, 40],
    ],
  );
  assert.throws(
    () => fitPhrase(score, 0, 0, [...take, sung(5600, 100, 62)]),
    /들어가지/,
  );
  assert.throws(() => fitPhrase(score, 1, 0, take), /범위/);
  assert.throws(() => fitPhrase(score, 0, 0, []), /범위/);
  const full = {
    notes: Array.from({ length: 240 }, (_, i) => sung(i * 120, 120, 60)),
  };
  assert.throws(() => fitPhrase(full, 239, 239, take), /240/);
});

test("comparison covers both recorded and snapped timings, with short context", () => {
  const score = {
    notes: [
      { start: 50, duration: 1700 },
      { start: 1900, duration: 300 },
      { start: 2500, duration: 900 },
    ],
  };
  const played = [
    [0, 1650, 60],
    [1800, 470, 64],
    [2500, 1000, 65],
  ];
  assert.deepEqual(comparisonRange(score, played, 1, null, 4), [1.04, 3.15]);
  assert.deepEqual(comparisonRange(score, played, 0, null, 4), [0, 2.45]);
  assert.deepEqual(comparisonRange(score, played, 2, null, 3.65), [1.74, 3.65]);
});

test("a comparison reuses the exact loop without mutating the play range", () => {
  const loop = [1.103, 1.856];
  const span = comparisonRange(null, null, 0, loop, 3);
  assert.deepEqual(span, loop);
  assert.notEqual(span, loop);
});

test("a single short note has a bounded margin on both sides", () => {
  assert.deepEqual(
    comparisonRange(
      { notes: [{ start: 15, duration: 80 }] },
      [[30, 85, 51]],
      0,
      null,
      1,
    ),
    [0, 0.295],
  );
});

const exampleInput = (title) => ({
  score: { title, instrument: "gayageum" },
  input: { id: title },
});

test("a seated performance can precede the lead and is never cut by a smaller preset", () => {
  const initial = newSession(12);
  const input = exampleInput("last");
  const picked = putTake(initial, 11, input);
  assert.equal(hasMelody(picked.band), false);
  assert.deepEqual(readyToFill(picked.band), []);
  assert.equal(protectedTail(picked.band, 8), true);
  assert.throws(() => sized(picked.band, 8));
  const blank = clearTake(picked, 11);
  assert.deepEqual(blank.inputs, initial.inputs);
  assert.equal(sized(blank.band, 8).layers.length, 8);
  assert.strictEqual(picked.inputs.at(-1), input.input);
  assert.strictEqual(picked.band.layers.at(-1).score, input.score);
  assert.equal(initial.inputs.at(-1), null);
  for (const n of [0, 13, 1.5, NaN])
    assert.throws(() => sized(initial.band, n));
});

test("the original and its score change places together when a take becomes the lead", () => {
  const old = putTake(newSession(), 2, exampleInput("third"));
  const main = promote(old, 2);
  assert.deepEqual(readyToFill(main.band), [1, 2, 3, 4]);
  assert.equal(main.band.layers[0].patch, "daegeum");
  assert.equal(main.band.layers[2].role, "empty");
  assert.strictEqual(main.inputs[0], old.inputs[2]);
  assert.equal(main.inputs[2], null);
  assert.equal(old.band.layers[0].role, "empty");
  const two = putTake(main, 3, exampleInput("fourth"));
  const swap = promote(two, 3);
  assert.equal(swap.band.layers[3].score.title, "third");
  assert.equal(swap.inputs[3].id, "third");
  assert.throws(() => clearTake(swap, 0));
});

test("switching off backing excludes paused solos from playback and import protects locked rows", () => {
  const { band } = putTake(newSession(), 0, exampleInput("lead"));
  const backing = update(band, 1, { role: "mirror", solo: true });
  const both = update(backing, 2, { role: "held", locked: true });
  assert.deepEqual(vacant(both), [3, 4]);
  assert.deepEqual(vacant({ ...both, accompany: false }), [1, 3, 4]);
  assert.equal(levels(both.layers).mix.lead, 0);
  assert.equal(levels(both.layers, -1, false, false).mix.lead, 96);
  assert.equal(levels(both.layers, -1, false, false).mix.t1, 0);
  assert.equal(levels(both.layers, 1).mix.lead, 96);
  assert.equal(levels(both.layers, -1, true).mix.hum, 72);
});

test("file assignment is atomic and never aliases the original, the raw inputs or a protected row", () => {
  const start = putTake(newSession(3), 1, exampleInput("protected"));
  const takes = [exampleInput("a"), exampleInput("b"), exampleInput("c")];
  const plan = planFiles(start, takes);
  assert.deepEqual(plan.destinations, [0, 2, 3]);
  assert.throws(() => moveTo(plan, 0, 1));
  assert.throws(() => moveTo(plan, 1, 7));
  assert.throws(() => moveTo(plan, -1, 0));
  const swapped = moveTo(plan, 2, 0);
  assert.deepEqual(swapped.destinations, [3, 2, 0]);
  assert.deepEqual(plan.destinations, [0, 2, 3]);
  const result = assigned(swapped, takes, { instruments: {} });
  assert.deepEqual(
    result.inputs.map((x) => x.id),
    ["c", "protected", "b", "a"],
  );
  assert.deepEqual(
    result.band.layers.map((x) => x.score.title),
    result.inputs.map((x) => x.id),
  );
  assert.equal(start.band.layers.length, 3);
  assert.strictEqual(result.band.layers[1], start.band.layers[1]);
  assert.throws(() =>
    assigned({ ...plan, destinations: [0, 0, 3] }, takes, {}),
  );
  assert.equal(plan.inputs.filter(Boolean).length, 1);
});

test("automatic alignment is per-take, reversible and off for a take recorded with a guide", () => {
  const first = putTake(newSession(), 0, exampleInput("lead"));
  const next = putTake(first, 2, exampleInput("overdub"));
  assert.equal(next.band.blend, true);
  assert.equal(next.band.layers[2].sync, "follow");
  assert.equal(next.band.layers[2].auto_mix, true);
  const user = {
    ...next,
    band: update(next.band, 2, {
      sync: "first",
      offset: 125,
      auto_mix: false,
      gain: 42,
    }),
  };
  const changed = putTake(user, 2, {
    input: user.inputs[2],
    score: exampleInput("edit").score,
  });
  assert.equal(changed.band.layers[2].sync, "first");
  assert.equal(changed.band.layers[2].offset, 125);
  const guide = putTake(changed, 2, {
    ...exampleInput("guided"),
    guided: true,
  });
  assert.equal(guide.band.layers[2].sync, "raw");
  assert.equal(guide.band.layers[2].offset, 0);
  assert.equal(guide.band.layers[2].gain, 42);
  assert.equal(guide.band.layers[2].auto_mix, false);
  assert.equal(
    putTake(
      { ...first, band: { ...first.band, blend: false } },
      2,
      exampleInput("legacy"),
    ).band.layers[2].sync,
    "raw",
  );
});

test("a studio excerpt needs a matching melody, tempo and common time offset", () => {
  // Use one repeated measurement so this checks only grid rounding.
  const header = {
    version: "sorieum-studio-1",
    tempo: 100,
    notes: [
      { at: 1, pitch: 60 },
      { at: 3, pitch: 60 },
      { at: 5, pitch: 60 },
    ],
  };
  const rows = [
    [170, 100, 72],
    [461, 100, 72],
    [780, 100, 72],
  ];
  assert.equal(matchLead(header, rows, 100), 882);
  assert.throws(() => matchLead(header, rows.slice(1), 100), /주선율/);
  assert.throws(() => matchLead(header, rows, 104), /박자/);
  for (const bad of [
    [170, 100, 71],
    [564, 100, 72],
    [1100, 100, 72],
  ])
    assert.throws(
      () => matchLead(header, [bad, ...rows.slice(1)], 100),
      /주선율/,
    );
  assert.throws(
    () => matchLead({ ...header, version: "other" }, rows, 100),
    /ZIP/,
  );
});

test("studio input is bounded before decoding and honors cancellation", async () => {
  const stop = new AbortController();
  await assert.rejects(
    studioArchive({ size: 129 * 1024 * 1024 }, {}, stop.signal),
    /128 MiB/,
  );
  for (const blob of [new Blob(), new Blob([new Uint8Array(50)])])
    await assert.rejects(studioArchive(blob, {}, stop.signal), /ZIP/);
  stop.abort();
  await assert.rejects(studioArchive(new Blob(), {}, stop.signal), {
    name: "AbortError",
  });
});
