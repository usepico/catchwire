import * as Result from "effect/Result";
import { type Catalog, mutantLine } from "./catalog.ts";
import { pinProblems } from "./diagnostic-catcher.ts";
import { editProblems } from "./edit-plan.ts";
import type { Files } from "./files.ts";
import { harnessProblems, type Harnesses } from "./harness-choice.ts";
import type { Catcher } from "./mutant.ts";
import { type Finding, place, type Problem, shownPath } from "./problem.ts";

const testProblems = (catcher: Catcher, files: Files): ReadonlyArray<Finding> => {
  const state = files.tests.get(catcher.test) ?? { problem: "does not exist" };
  const problem =
    typeof state === "object"
      ? state.problem
      : state === "directory" && "title" in catcher
        ? "is not a file"
        : undefined;
  if (problem !== undefined)
    return [
      {
        key: ["catcher", "test"],
        message: `the catcher's test ${shownPath(catcher.test)} ${problem}`,
      },
    ];
  return "lines" in catcher ? pinProblems(catcher, state, files) : [];
};

export const catalogProblems = (
  catalogs: ReadonlyArray<Catalog>,
  harnesses: Harnesses,
  files: Files,
): ReadonlyArray<Problem> => {
  const firstSeen = new Map<string, { readonly catalog: Catalog; readonly index: number }>();
  return catalogs.flatMap((catalog) => [
    ...catalog.problems,
    ...catalog.entries.flatMap((entry, index) => {
      if (Result.isFailure(entry)) return entry.failure;
      const mutant = entry.success;
      const seen = firstSeen.get(mutant.id);
      if (seen === undefined) firstSeen.set(mutant.id, { catalog, index });
      const findings: ReadonlyArray<Finding> = [
        ...(seen === undefined
          ? []
          : [
              {
                key: ["id"],
                message: `duplicate id: another mutant at ${place(seen.catalog.path, mutantLine(seen.catalog, seen.index, ["id"]))} has it`,
              },
            ]),
        ...editProblems(mutant.edits, files),
        ...testProblems(mutant.catcher, files),
        ...harnessProblems(mutant.catcher, harnesses),
      ];
      return findings.map(({ key, message }) => ({
        file: catalog.path,
        line: mutantLine(catalog, index, key),
        mutant: mutant.id,
        message,
      }));
    }),
  ]);
};
