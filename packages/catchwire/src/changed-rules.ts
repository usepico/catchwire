import * as Equal from "effect/Equal";
import * as Glob from "effect/Glob";
import { type Catalog, mutantsOf } from "./catalog.ts";
import { identityOf } from "./mutant.ts";
import type { RepoConfig } from "./repo-config.ts";
import { type Planned, plannedMutants } from "./selection.ts";

export const matcher = (patterns: ReadonlyArray<string>): ((path: string) => boolean) => {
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

const touchedLines = (text: string, pattern: RegExp): ReadonlySet<number> => {
  const touched = new Set<number>();
  let line = 1;
  let seen = 0;
  for (const { index, 0: match } of text.matchAll(pattern)) {
    line += text.slice(seen, index).split("\n").length - 1;
    seen = index;
    for (const [offset, part] of match.split("\n").entries())
      if (part !== "" || match === "") touched.add(line + offset);
  }
  return touched;
};

export const codeRule = ({ changed }: RepoConfig) => {
  const ignore = (changed?.ignore ?? []).map((pattern) => new RegExp(pattern, "gmu"));
  const codeLines = (text: string): number => {
    const quiet = ignore.map((pattern) => touchedLines(text, pattern));
    return text
      .split("\n")
      .filter(
        (line, index) => line.trim() !== "" && !quiet.some((touched) => touched.has(index + 1)),
      ).length;
  };
  return ({ before, after }: { readonly before: string; readonly after: string }) =>
    codeLines(after) > codeLines(before);
};

export const addedMutants = (
  head: ReadonlyArray<Catalog>,
  base: ReadonlyMap<string, Catalog>,
): ReadonlyArray<Planned> =>
  head.flatMap((catalog) => {
    const before = base.get(catalog.path);
    const kept = before === undefined ? [] : mutantsOf(before);
    return plannedMutants([catalog]).filter(
      ({ mutant }) => !kept.some((old) => Equal.equals(identityOf(old), identityOf(mutant))),
    );
  });

export const uncovered = (
  gained: ReadonlyArray<string>,
  added: ReadonlyArray<Planned>,
): ReadonlyArray<string> =>
  gained.filter((path) => !added.some(({ mutant }) => mutant.edits[0].file === path));

// throwaway
