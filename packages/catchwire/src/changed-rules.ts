import * as Equal from "effect/Equal";
import * as Glob from "effect/Glob";
import { type Catalog, mutantsOf } from "./catalog.ts";
import type { RepoConfig } from "./repo-config.ts";
import { type Planned, plannedMutants } from "./selection.ts";

const matcher = (patterns: ReadonlyArray<string>): ((path: string) => boolean) => {
  const globs = patterns.map((pattern) => Glob.make(pattern));
  return (path) => globs.some((glob) => Glob.match(glob, path));
};

export const sourceRule = ({ changed, catalogs, harness }: RepoConfig) => {
  if (changed === undefined) return () => false;
  const source = matcher(changed.source);
  const never = matcher([
    ...(changed.exclude ?? []),
    ...catalogs,
    ...Object.values(harness).flatMap(({ tests }) => tests),
  ]);
  return (path: string): boolean => source(path) && !never(path);
};

export const codeRule = ({ changed }: RepoConfig) => {
  const ignore = (changed?.ignore ?? []).map((pattern) => new RegExp(pattern, "u"));
  return (added: ReadonlyArray<string>): boolean =>
    added.some((line) => line.trim() !== "" && !ignore.some((regex) => regex.test(line)));
};

export const addedMutants = (
  head: ReadonlyArray<Catalog>,
  base: ReadonlyMap<string, Catalog>,
): ReadonlyArray<Planned> =>
  head.flatMap((catalog) => {
    const before = base.get(catalog.path);
    const kept = before === undefined ? [] : mutantsOf(before);
    return plannedMutants([catalog]).filter(
      ({ mutant }) => !kept.some((old) => Equal.equals(old, mutant)),
    );
  });

export const uncovered = (
  gained: ReadonlyArray<string>,
  added: ReadonlyArray<Planned>,
): ReadonlyArray<string> =>
  gained.filter((path) => !added.some(({ mutant }) => mutant.edits[0].file === path));
