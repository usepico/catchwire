import type { Catalog } from "./catalog.ts";
import { matcher } from "./changed-rules.ts";
import type { Mutant } from "./mutant.ts";
import { isExclusion, isUnder } from "./repo-path.ts";
import { type Planned, plannedMutants } from "./selection.ts";

export const selectRule = (globs: ReadonlyArray<string>): ((path: string) => boolean) => {
  const included = matcher(globs.filter((glob) => !isExclusion(glob)));
  const excluded = matcher(globs.filter(isExclusion).map((glob) => glob.slice(1)));
  return (path) => included(path) && !excluded(path);
};

const mutantRule = (
  catalog: Catalog,
  mutant: Mutant,
  direct: boolean,
): ((path: string) => boolean) => {
  const named = new Set<string>(mutant.edits.map(({ file }) => file));
  const selected = direct ? () => false : selectRule([...catalog.select, ...mutant.select]);
  return (path) => named.has(path) || isUnder(path, mutant.catcher.test) || selected(path);
};

export const pathSelected = (
  catalogs: ReadonlyArray<Catalog>,
  always: ReadonlyArray<string>,
  paths: ReadonlyArray<string>,
  direct: boolean,
): ReadonlyArray<Planned> => {
  const everything = paths.some(selectRule(always));
  return catalogs.flatMap((catalog) =>
    plannedMutants([catalog]).filter(
      ({ mutant }) => everything || paths.some(mutantRule(catalog, mutant, direct)),
    ),
  );
};
