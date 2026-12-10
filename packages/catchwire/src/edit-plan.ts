import type { Files } from "./files.ts";
import type { Edit } from "./mutant.ts";
import { quoted, shownPath } from "./problem.ts";
import type { RepoPath } from "./repo-path.ts";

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

export const editProblems = (edits: ReadonlyArray<Edit>, files: Files): ReadonlyArray<string> => {
  const applied = new Map<RepoPath, { readonly original: string; readonly mutated: string }>();
  const problems: string[] = [];
  for (const { file, find, replace } of edits) {
    const source = files.sources.get(file) ?? { problem: "does not exist" };
    if ("problem" in source) {
      problems.push(`${shownPath(file)} ${source.problem}`);
      continue;
    }
    const original = applied.get(file)?.original ?? source.text;
    const current = applied.get(file)?.mutated ?? original;
    const found = occurrences(original, find);
    const left = occurrences(current, find);
    if (found !== 1 || left !== 1)
      problems.push(
        `find ${shown(find)} matches ${times(found)} in ${shownPath(file)}` +
          (left === found ? "" : ` (${times(left)} after the mutant's earlier edits)`),
      );
    else if (find === replace)
      problems.push(`replace equals find ${shown(find)} in ${shownPath(file)}`);
    else {
      const at = current.indexOf(find);
      applied.set(file, {
        original,
        mutated: current.slice(0, at) + replace + current.slice(at + find.length),
      });
    }
  }
  return problems;
};
