import * as Result from "effect/Result";
import { type Catalog, mutantLine } from "./catalog.ts";
import { pinProblems } from "./diagnostic-catcher.ts";
import { editProblems } from "./edit-plan.ts";
import type { Files } from "./files.ts";
import { harnessProblems, type Harnesses } from "./harness-choice.ts";
import type { Catcher } from "./mutant.ts";
import { type Finding, place, type Problem, quoted, shownPath } from "./problem.ts";
import { isExclusion } from "./repo-path.ts";

export const selectFindings = (
  globs: ReadonlyArray<string>,
  files: Pick<Files, "matchedGlobs">,
): ReadonlyArray<Finding> =>
  globs.flatMap((glob, index) =>
    isExclusion(glob) || files.matchedGlobs.has(glob)
      ? []
      : [{ key: [index], message: `select glob ${quoted(glob)} matches no file` }],
  );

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

export const duplicateIds = (shown = (path: string): string => path) => {
  const firstSeen = new Map<string, { readonly catalog: Catalog; readonly index: number }>();
  return (catalog: Catalog, index: number, id: string): ReadonlyArray<Finding> => {
    const seen = firstSeen.get(id);
    if (seen === undefined) {
      firstSeen.set(id, { catalog, index });
      return [];
    }
    return [
      {
        key: ["id"],
        message: `duplicate id: another mutant at ${place(shown(seen.catalog.path), mutantLine(seen.catalog, seen.index, ["id"]))} has it`,
      },
    ];
  };
};

export const catalogProblems = (
  catalogs: ReadonlyArray<Catalog>,
  harnesses: Harnesses,
  files: Files,
): ReadonlyArray<Problem> => {
  const duplicates = duplicateIds();
  return catalogs.flatMap((catalog) => [
    ...catalog.problems,
    ...selectFindings(catalog.select, files).map(({ key, message }) => ({
      file: catalog.path,
      line: catalog.lineOf(["select", ...key]),
      message,
    })),
    ...catalog.entries.flatMap((entry, index) => {
      if (Result.isFailure(entry)) return entry.failure;
      const mutant = entry.success;
      const findings: ReadonlyArray<Finding> = [
        ...duplicates(catalog, index, mutant.id),
        ...editProblems(mutant.edits, files),
        ...testProblems(mutant.catcher, files),
        ...harnessProblems(mutant.catcher, harnesses),
        ...selectFindings(mutant.select, files).map(({ key, message }) => ({
          key: ["select", ...key],
          message,
        })),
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
