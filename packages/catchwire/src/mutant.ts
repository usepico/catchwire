import * as Schema from "effect/Schema";
import { RepoPath } from "./repo-path.ts";
import type { KeyPath } from "./toml-document.ts";

const Edit = Schema.Struct({
  file: Schema.optionalKey(RepoPath),
  find: Schema.NonEmptyString,
  replace: Schema.String,
});

const Catcher = Schema.Struct({
  test: RepoPath,
  title: Schema.NonEmptyString,
  harness: Schema.optionalKey(Schema.NonEmptyString),
});

export const CatalogMutant = Schema.Struct({
  id: Schema.NonEmptyString,
  file: RepoPath,
  find: Schema.NonEmptyString,
  replace: Schema.String,
  also: Schema.optionalKey(Schema.Array(Edit)),
  catcher: Catcher,
});

export interface Edit {
  readonly at: KeyPath;
  readonly file: RepoPath;
  readonly find: string;
  readonly replace: string;
}

export type Catcher = typeof Catcher.Type;

export interface Mutant {
  readonly id: string;
  readonly edits: readonly [Edit, ...ReadonlyArray<Edit>];
  readonly catcher: Catcher;
}

export const fromCatalog = ({
  id,
  file,
  find,
  replace,
  also = [],
  catcher,
}: typeof CatalogMutant.Type): Mutant => ({
  id,
  edits: [
    { at: [], file, find, replace },
    ...also.map((edit, index) => ({ ...edit, at: ["also", index], file: edit.file ?? file })),
  ],
  catcher,
});
