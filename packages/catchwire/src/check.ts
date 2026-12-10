import * as Result from "effect/Result";
import type { Catalog } from "./catalog.ts";
import { editProblems } from "./edit-plan.ts";
import type { Files } from "./files.ts";
import { harnessProblems, type Harnesses } from "./harness-choice.ts";
import type { Problem } from "./problem.ts";

const testProblems = (test: string, files: Files): ReadonlyArray<string> => {
  const state = files.get(test) ?? "missing";
  if (state === "missing") return [`the catcher's test ${test} does not exist`];
  return state === "not a file" ? [`the catcher's test ${test} is not a file`] : [];
};

export const catalogProblems = (
  catalogs: ReadonlyArray<Catalog>,
  harnesses: Harnesses,
  files: Files,
): ReadonlyArray<Problem> => {
  const firstSeen = new Map<string, string>();
  return catalogs.flatMap(({ path, problems, entries }) => [
    ...problems,
    ...entries.flatMap((entry) => {
      if (Result.isFailure(entry)) return entry.failure;
      const mutant = entry.success;
      const seen = firstSeen.get(mutant.id);
      if (seen === undefined) firstSeen.set(mutant.id, path);
      return [
        ...(seen === undefined ? [] : [`duplicate id: another mutant in ${seen} has it`]),
        ...editProblems(mutant.edits, files),
        ...testProblems(mutant.catcher.test, files),
        ...harnessProblems(mutant.catcher, harnesses),
      ].map((message) => ({ file: path, mutant: mutant.id, message }));
    }),
  ]);
};
