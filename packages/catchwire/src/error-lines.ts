const escape = String.fromCharCode(0x1b);
const bell = String.fromCharCode(7);
const ansiSequence = new RegExp(
  `${escape}\\[[0-?]*[ -/]*[@-~]|${escape}[()][0-~]|${escape}\\][^${bell}${escape}]*(?:${bell}|${escape}\\\\)`,
  "gu",
);

const shownLines = 40;
const headLines = 20;

export const errorLines = (error: string | undefined): ReadonlyArray<string> => {
  const text = (error ?? "")
    .replace(ansiSequence, "")
    .replaceAll(escape, "")
    .replace(/(?:\r?\n)+$/u, "");
  if (text.trim() === "") return [];
  const lines = text.split(/\r?\n/u);
  if (lines.length <= shownLines) return lines;
  const tail = shownLines - headLines - 1;
  return [
    ...lines.slice(0, headLines),
    `[... ${lines.length - headLines - tail} lines omitted ...]`,
    ...lines.slice(-tail),
  ];
};
