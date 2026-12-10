import type { Files } from "./files.ts";
import type { Edit } from "./mutant.ts";
import { quoted } from "./problem.ts";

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

// An edit's find must match once in the file as committed, so the catalog points at real code,
// and once in the text the mutant's earlier edits left, so the edit lands where it says.
export const editProblems = (edits: ReadonlyArray<Edit>, files: Files): ReadonlyArray<string> => {
  const applied = new Map<string, { readonly original: string; readonly mutated: string }>();
  const problems: string[] = [];
  for (const { file, find, replace } of edits) {
    const state = files.get(file) ?? "missing";
    if (typeof state === "string") {
      problems.push(`${file} ${state === "missing" ? "does not exist" : "is not a file"}`);
      continue;
    }
    const original = applied.get(file)?.original ?? state.text;
    const current = applied.get(file)?.mutated ?? original;
    const found = occurrences(original, find);
    const left = occurrences(current, find);
    if (found !== 1 || left !== 1)
      problems.push(
        `find ${shown(find)} matches ${times(found)} in ${file}` +
          (left === found ? "" : ` (${times(left)} after the mutant's earlier edits)`),
      );
    else if (find === replace) problems.push(`replace equals find ${shown(find)} in ${file}`);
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
