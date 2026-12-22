export const sections = {
  intro: "전주",
  verse: "절",
  lift: "프리코러스",
  chorus: "후렴",
  break: "간주",
  bridge: "브리지",
  outro: "마무리",
};

export function lyricText(s) {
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

export function exampleVerse(song, gugak, text) {
  if (!gugak || text.trim()) return "";
  const draft = exampleVerses.get(song.title);
  return draft?.[0] === song.notes.length ? draft[1] : "";
}

export function syllables(text) {
  const t = text.replace(/\[[^\]]*\]/g, "");
  return (t.match(/[가-힣+]/gu) || []).length;
}

// A response belongs to the text that was sent. Keep newer typing even
// when undoing or replacing an entire song.
export function lyricsAfterEdit(song, current, draft, requested, options) {
  if (requested !== undefined && current !== requested)
    return { text: current, draft: current !== lyricText(song) };
  if (options.lyrics != null)
    return { text: options.lyrics, draft: options.draft };
  if (!draft || options.replaceLyrics)
    return { text: lyricText(song), draft: false };
  return null;
}
