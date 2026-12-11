import type { Files } from "./files.ts";
import type { Edit } from "./mutant.ts";
import { type Finding, quoted, shownPath } from "./problem.ts";

const occurrences = (text: string, find: string): number => {
  let count = 0;
  for (let at = text.indexOf(find); at !== -1; at = text.indexOf(find, at + 1)) count++;
  return count;
};

const times = (count: number): string => (count === 1 ? "1 time" : `${count} times`);

const shown = (find: string): string => {
  const [first = ""] = find.split("\n");
  return quoted(first === find ? find : `${first}...`);
};

export interface MutatedFile {
  readonly original: string;
  readonly mutated: string;
}

const plan = (edits: ReadonlyArray<Edit>, files: Files) => {
  const applied = new Map<string, MutatedFile>();
  const problems: Finding[] = [];
  for (const { at, file, find, replace } of edits) {
    const source = files.sources.get(file) ?? { problem: "does not exist" };
    if ("problem" in source) {
      problems.push({ key: [...at, "file"], message: `${shownPath(file)} ${source.problem}` });
      continue;
    }
    const original = applied.get(source.realPath)?.original ?? source.text;
    const current = applied.get(source.realPath)?.mutated ?? original;
    const found = occurrences(original, find);
    const left = occurrences(current, find);
    if (found !== 1 || left !== 1)
      problems.push({
        key: [...at, "find"],
        message:
          `find ${shown(find)} matches ${times(found)} in ${shownPath(file)}` +
          (left === found ? "" : ` (${times(left)} after the mutant's earlier edits)`),
      });
    else if (find === replace)
      problems.push({
        key: [...at, "replace"],
        message: `replace equals find ${shown(find)} in ${shownPath(file)}`,
      });
    else {
      const at = current.indexOf(find);
      applied.set(source.realPath, {
        original,
        mutated: current.slice(0, at) + replace + current.slice(at + find.length),
      });
    }
  }
  return { problems, applied };
};

export const editProblems = (edits: ReadonlyArray<Edit>, files: Files): ReadonlyArray<Finding> =>
  plan(edits, files).problems;

export const mutatedFiles = (
  edits: ReadonlyArray<Edit>,
  files: Files,
): ReadonlyMap<string, MutatedFile> => plan(edits, files).applied;
