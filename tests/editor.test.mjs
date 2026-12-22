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
  trimBounds,
  crop,
} from "../web/hum-edit.js";
import { Preview } from "../web/hum-player.js";
import {
  exampleVerse,
  lyricText,
  lyricsAfterEdit,
  syllables,
} from "../web/studio-lyrics.js";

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
  assert.deepEqual(closestGap(score, 100), { j: 0, start: 0, end: 100 });
  assert.deepEqual(closestGap(score, 430), { j: 1, start: 200, end: 300 });
  assert.equal(insertNote(score, 0, 430), 1);
  assert.deepEqual(intervalFor(score, 1), [200, 300]);
  assert.equal(score.notes[1].start, 240);
  assert.equal(score.notes[1].duration, 60);
  assert.equal(insertNote(score, 1, 2), 0);
  assert.equal(closestGap(score, 0), null);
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
  assert.equal(splitNote(score, 0, 105), 1);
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
  assert.equal(splitNote(score, 0, 150), 1);
  assert.equal(score.notes[0].duration, 50);
  assert.equal(splitNote(score, 0, 125), 0);
  assert.equal(removeNote(score, 1), 0);
});

test("a full score rejects both insertion and splitting", () => {
  const score = {
    duration: 30000,
    notes: Array.from({ length: 240 }, (_, i) => note(i * 110, 100)),
  };
  const old = structuredClone(score);
  assert.equal(insertNote(score, 0, 29800), null);
  assert.equal(splitNote(score, 0, 50), 0);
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
