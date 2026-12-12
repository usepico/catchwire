import * as Schema from "effect/Schema";
import { RepoPath, SelectGlobs } from "./repo-path.ts";
import type { KeyPath } from "./toml-document.ts";

const Edit = Schema.Struct({
  file: Schema.optionalKey(RepoPath),
  find: Schema.NonEmptyString,
  replace: Schema.String,
});

const CatalogCatcher = Schema.Struct({
  test: RepoPath,
  title: Schema.optionalKey(Schema.NonEmptyString),
  lines: Schema.optionalKey(Schema.NonEmptyArray(Schema.NonEmptyString)),
  harness: Schema.optionalKey(Schema.NonEmptyString),
}).check(
  Schema.makeFilter(({ title, lines }) =>
    title !== undefined && lines !== undefined
      ? { path: ["lines"], issue: "a catcher with a title runs a test, so it pins no lines" }
      : undefined,
  ),
);

export const CatalogMutant = Schema.Struct({
  id: Schema.NonEmptyString,
  file: RepoPath,
  find: Schema.NonEmptyString,
  replace: Schema.String,
  also: Schema.optionalKey(Schema.Array(Edit)),
  catcher: CatalogCatcher,
  select: Schema.optionalKey(SelectGlobs),
});

export interface Edit {
  readonly at: KeyPath;
  readonly file: RepoPath;
  readonly find: string;
  readonly replace: string;
}

export interface TestCatcher {
  readonly test: RepoPath;
  readonly title: string;
  readonly harness?: string;
}

export interface DiagnosticCatcher {
  readonly test: RepoPath;
  readonly lines: ReadonlyArray<string>;
  readonly harness?: string;
}

export type Catcher = TestCatcher | DiagnosticCatcher;

const catcherOf = ({ title, lines, ...where }: typeof CatalogCatcher.Type): Catcher =>
  title === undefined ? { ...where, lines: lines ?? [] } : { ...where, title };

export interface Mutant {
  readonly id: string;
  readonly edits: readonly [Edit, ...ReadonlyArray<Edit>];
  readonly catcher: Catcher;
  readonly select: ReadonlyArray<string>;
}

export const identityOf = ({ id, edits, catcher }: Mutant) => ({ id, edits, catcher });

export const fromCatalog = ({
  id,
  file,
  find,
  replace,
  also = [],
  catcher,
  select = [],
}: typeof CatalogMutant.Type): Mutant => ({
  id,
  edits: [
    { at: [], file, find, replace },
    ...also.map((edit, index) => ({ ...edit, at: ["also", index], file: edit.file ?? file })),
  ],
  catcher: catcherOf(catcher),
  select,
});
