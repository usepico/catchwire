import * as Glob from "effect/Glob";
import type { Catcher } from "./mutant.ts";
import { configFile, type RepoConfig } from "./repo-config.ts";
import { type Finding, quoted, shownPath } from "./problem.ts";

export interface Harnesses {
  readonly names: ReadonlyArray<string>;
  readonly testsOf: ReadonlyArray<{
    readonly name: string;
    readonly tests: ReadonlyArray<Glob.Glob>;
  }>;
}

export const harnessesOf = (config: RepoConfig): Harnesses => {
  const entries = Object.entries(config.harness);
  return {
    names: entries.map(([name]) => name),
    testsOf: entries.map(([name, { tests }]) => ({
      name,
      tests: tests.map((pattern) => Glob.make(pattern)),
    })),
  };
};

const listed = (names: ReadonlyArray<string>): string => names.map(quoted).join(", ");

const matching = (catcher: Catcher, harnesses: Harnesses): ReadonlyArray<string> =>
  harnesses.testsOf
    .filter(({ tests }) => tests.some((glob) => Glob.match(glob, catcher.test)))
    .map(({ name }) => name);

export const harnessOf = (catcher: Catcher, harnesses: Harnesses): string | undefined => {
  if (catcher.harness !== undefined)
    return harnesses.names.includes(catcher.harness) ? catcher.harness : undefined;
  const [only, ...more] = matching(catcher, harnesses);
  return more.length === 0 ? only : undefined;
};

export const harnessProblems = (catcher: Catcher, harnesses: Harnesses): ReadonlyArray<Finding> => {
  if (catcher.harness !== undefined)
    return harnesses.names.includes(catcher.harness)
      ? []
      : [
          {
            key: ["catcher", "harness"],
            message:
              `the catcher names harness ${quoted(catcher.harness)}, which ${configFile} does not define` +
              (harnesses.names.length === 0 ? "" : ` (it defines ${listed(harnesses.names)})`),
          },
        ];
  const matched = matching(catcher, harnesses);
  if (matched.length === 1) return [];
  return [
    {
      key: ["catcher", "test"],
      message:
        matched.length === 0
          ? `the catcher's test ${shownPath(catcher.test)} matches no harness's tests globs in ${configFile}`
          : `the catcher's test ${shownPath(catcher.test)} matches the tests globs of harnesses ${listed(matched)}; pick one with harness = "..." in the catcher`,
    },
  ];
};
