import * as Equal from "effect/Equal";
import * as Result from "effect/Result";
import { type Catalog, mutantLine } from "./catalog.ts";
import { duplicateIds } from "./check.ts";
import type { Mutant } from "./mutant.ts";
import type { Problem } from "./problem.ts";
import { type Planned, plannedMutants } from "./selection.ts";

interface CatalogPair {
  readonly base: Catalog | undefined;
  readonly head: Catalog | undefined;
}

export const decodeProblems = (
  catalogs: ReadonlyArray<Catalog>,
  shown: (path: string) => string,
): ReadonlyArray<Problem> => {
  const duplicates = duplicateIds(shown);
  return catalogs.flatMap((catalog) => [
    ...catalog.problems,
    ...catalog.entries.flatMap((entry, index) =>
      Result.isFailure(entry)
        ? entry.failure
        : duplicates(catalog, index, entry.success.id).map(({ key, message }) => ({
            file: catalog.path,
            line: mutantLine(catalog, index, key),
            mutant: entry.success.id,
            message,
          })),
    ),
  ]);
};

export type Part = "edits" | "catcher";

const partsChanged = (base: Mutant, head: Mutant): ReadonlyArray<Part> => [
  ...(Equal.equals(base.edits, head.edits) ? [] : ["edits" as const]),
  ...(Equal.equals(base.catcher, head.catcher) ? [] : ["catcher" as const]),
];

interface Renamed {
  readonly from: Planned;
  readonly to: Planned;
  readonly parts: ReadonlyArray<Part>;
}

export interface MutantDiff {
  readonly added: ReadonlyArray<Planned>;
  readonly removed: ReadonlyArray<Planned>;
  readonly renamed: ReadonlyArray<Renamed>;
  readonly changed: ReadonlyArray<{ readonly head: Planned; readonly parts: ReadonlyArray<Part> }>;
  readonly unchanged: number;
}

const pairDiff = ({ base, head }: CatalogPair): MutantDiff => {
  const before = base === undefined ? [] : plannedMutants([base]);
  const after = head === undefined ? [] : plannedMutants([head]);
  const byId = new Map(before.map((planned) => [planned.mutant.id, planned]));
  const headIds = new Set(after.map(({ mutant }) => mutant.id));
  const changed = after.flatMap((planned) => {
    const old = byId.get(planned.mutant.id);
    return old === undefined
      ? []
      : [{ head: planned, parts: partsChanged(old.mutant, planned.mutant) }];
  });
  const added = after.filter(({ mutant }) => !byId.has(mutant.id));
  const removed = before.filter(({ mutant }) => !headIds.has(mutant.id));
  const renamed: Array<Renamed> = [];
  for (const to of added) {
    const from = removed.find(
      (candidate) =>
        !renamed.some((pair) => pair.from === candidate) &&
        Equal.equals(candidate.mutant.edits, to.mutant.edits),
    );
    if (from !== undefined) renamed.push({ from, to, parts: partsChanged(from.mutant, to.mutant) });
  }
  return {
    added: added.filter((planned) => !renamed.some(({ to }) => to === planned)),
    removed: removed.filter((planned) => !renamed.some(({ from }) => from === planned)),
    renamed,
    changed: changed.filter(({ parts }) => parts.length > 0),
    unchanged: changed.filter(({ parts }) => parts.length === 0).length,
  };
};

export const catalogDiff = (
  head: ReadonlyArray<Catalog>,
  base: ReadonlyMap<string, Catalog>,
  renamedFrom: ReadonlyMap<string, string>,
): MutantDiff => {
  const moved = new Set(renamedFrom.values());
  const baseOf = (path: string): Catalog | undefined => {
    const from = renamedFrom.get(path);
    if (from !== undefined) return base.get(from);
    return moved.has(path) ? undefined : base.get(path);
  };
  const paired = head.map((catalog) => ({ base: baseOf(catalog.path), head: catalog }));
  const kept = new Set(paired.map((pair) => pair.base));
  const diffs = [
    ...paired,
    ...[...base.values()]
      .filter((catalog) => !kept.has(catalog))
      .map((catalog) => ({ base: catalog, head: undefined })),
  ].map((pair) => ({ pair, diff: pairDiff(pair) }));
  const byBase = new Map(diffs.map(({ pair, diff }) => [pair.base, diff]));
  return {
    added: diffs.flatMap(({ diff }) => diff.added),
    removed: [...base.values()].flatMap((catalog) => byBase.get(catalog)?.removed ?? []),
    renamed: diffs.flatMap(({ diff }) => diff.renamed),
    changed: diffs.flatMap(({ diff }) => diff.changed),
    unchanged: diffs.reduce((sum, { diff }) => sum + diff.unchanged, 0),
  };
};
