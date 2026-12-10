import * as Result from "effect/Result";
import type { Catalog } from "./catalog.ts";
import { editProblems } from "./edit-plan.ts";
import type { Files } from "./files.ts";
import { harnessProblems, type Harnesses } from "./harness-choice.ts";
import { type Problem, shownPath } from "./problem.ts";
import type { RepoPath } from "./repo-path.ts";

const testProblems = (test: RepoPath, files: Files): ReadonlyArray<string> => {
  const state = files.tests.get(test) ?? { problem: "does not exist" };
  return state === "exists" ? [] : [`the catcher's test ${shownPath(test)} ${state.problem}`];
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
        ...(seen === undefined
          ? []
          : [`duplicate id: another mutant in ${shownPath(seen)} has it`]),
        ...editProblems(mutant.edits, files),
        ...testProblems(mutant.catcher.test, files),
        ...harnessProblems(mutant.catcher, harnesses),
      ].map((message) => ({ file: path, mutant: mutant.id, message }));
    }),
  ]);
};
