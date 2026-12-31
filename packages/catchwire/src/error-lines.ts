const escape = String.fromCharCode(0x1b);
const colourAndCursor = new RegExp(`${escape}\\[[0-9;?]*[ -/]*[@-~]`, "gu");

const shownLines = 40;
const headLines = 20;

export const errorLines = (error: string | undefined): ReadonlyArray<string> => {
  const text = (error ?? "").replace(colourAndCursor, "").replaceAll(escape, "").trimEnd();
  if (text === "") return [];
  const lines = text.split(/\r?\n/u).map((line) => line.trimEnd());
  if (lines.length <= shownLines) return lines;
  const tail = shownLines - headLines - 1;
  return [
    ...lines.slice(0, headLines),
    `[... ${lines.length - headLines - tail} lines omitted ...]`,
    ...lines.slice(-tail),
  ];
};
