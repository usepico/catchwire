import * as Equal from "effect/Equal";
import * as Result from "effect/Result";
import type { Catalog } from "./catalog.ts";
import type { Mutant } from "./mutant.ts";
import type { Problem } from "./problem.ts";
import { type Planned, plannedMutants } from "./selection.ts";

export interface CatalogPair {
  readonly base: Catalog | undefined;
  readonly head: Catalog | undefined;
}

export const catalogPairs = (
  head: ReadonlyArray<Catalog>,
  base: ReadonlyMap<string, Catalog>,
  renamedFrom: ReadonlyMap<string, string>,
): ReadonlyArray<CatalogPair> => {
  const paired = head.map((catalog) => ({
    base: base.get(renamedFrom.get(catalog.path) ?? catalog.path),
    head: catalog,
  }));
  const kept = new Set(paired.map((pair) => pair.base));
  return [
    ...paired,
    ...[...base.values()]
      .filter((catalog) => !kept.has(catalog))
      .map((catalog) => ({ base: catalog, head: undefined })),
  ];
};

export const decodeProblems = (catalog: Catalog): ReadonlyArray<Problem> => [
  ...catalog.problems,
  ...catalog.entries.flatMap((entry) => (Result.isFailure(entry) ? entry.failure : [])),
];

export type Part = "edits" | "catcher";

const partsChanged = (base: Mutant, head: Mutant): ReadonlyArray<Part> => [
  ...(Equal.equals(base.edits, head.edits) ? [] : ["edits" as const]),
  ...(Equal.equals(base.catcher, head.catcher) ? [] : ["catcher" as const]),
];

export interface MutantDiff {
  readonly added: ReadonlyArray<Planned>;
  readonly removed: ReadonlyArray<Planned>;
  readonly renamed: ReadonlyArray<{ readonly from: Planned; readonly to: Planned }>;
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
  const renamed: Array<{ readonly from: Planned; readonly to: Planned }> = [];
  for (const from of removed) {
    const to = added.find(
      (candidate) =>
        !renamed.some((pair) => pair.to === candidate) &&
        partsChanged(from.mutant, candidate.mutant).length === 0,
    );
    if (to !== undefined) renamed.push({ from, to });
  }
  return {
    added: added.filter((planned) => !renamed.some(({ to }) => to === planned)),
    removed: removed.filter((planned) => !renamed.some(({ from }) => from === planned)),
    renamed,
    changed: changed.filter(({ parts }) => parts.length > 0),
    unchanged: changed.filter(({ parts }) => parts.length === 0).length,
  };
};

export const mutantDiff = (pairs: ReadonlyArray<CatalogPair>): MutantDiff => {
  const diffs = pairs.map(pairDiff);
  return {
    added: diffs.flatMap(({ added }) => added),
    removed: diffs.flatMap(({ removed }) => removed),
    renamed: diffs.flatMap(({ renamed }) => renamed),
    changed: diffs.flatMap(({ changed }) => changed),
    unchanged: diffs.reduce((sum, { unchanged }) => sum + unchanged, 0),
  };
};
