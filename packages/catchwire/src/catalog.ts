import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { CatalogMutant, fromCatalog, type Mutant } from "./mutant.ts";
import type { Finding, Problem } from "./problem.ts";
import { SelectGlobs } from "./repo-path.ts";
import { issueFindings } from "./schema-issues.ts";
import { type KeyPath, type LineOf, parseToml } from "./toml-document.ts";

const Mutants = Schema.Struct({ mutant: Schema.Array(Schema.Unknown) });

const Select = Schema.Struct({ select: Schema.optionalKey(SelectGlobs) });

const options = { onExcessProperty: "error", errors: "all" } as const;
const checkTable = Schema.decodeUnknownResult(
  Schema.Struct({ ...Mutants.fields, ...Select.fields }),
  options,
);
const decodeTable = Schema.decodeUnknownResult(Mutants, { errors: "all" });
const decodeSelect = Schema.decodeUnknownResult(Select);
const decodeMutant = Schema.decodeUnknownResult(CatalogMutant, options);

export interface Catalog {
  readonly path: string;
  readonly lineOf: LineOf;
  readonly problems: ReadonlyArray<Problem>;
  readonly select: ReadonlyArray<string>;
  readonly entries: ReadonlyArray<Result.Result<Mutant, ReadonlyArray<Problem>>>;
}

export const mutantsOf = (catalog: Catalog): ReadonlyArray<Mutant> =>
  catalog.entries.flatMap((entry) => (Result.isSuccess(entry) ? [entry.success] : []));

export const unreadableCatalog = (path: string, message: string): Catalog => ({
  path,
  lineOf: () => undefined,
  problems: [{ file: path, message }],
  select: [],
  entries: [],
});

export const mutantLine = (
  { lineOf }: Pick<Catalog, "lineOf">,
  index: number,
  key: KeyPath,
): number | undefined => lineOf(["mutant", index, ...key]);

const undecodedProblem = (
  catalog: Pick<Catalog, "path" | "lineOf">,
  raw: unknown,
  index: number,
  { key, message }: Finding,
): Problem => {
  const line = mutantLine(catalog, index, key);
  return Predicate.isObject(raw) && typeof raw["id"] === "string" && raw["id"] !== ""
    ? { file: catalog.path, line, mutant: raw["id"], message }
    : { file: catalog.path, line, message: `mutant ${index + 1}: ${message}` };
};

export const parseCatalog = (path: string, text: string): Catalog => {
  const parsed = parseToml(text);
  if (Result.isFailure(parsed)) return unreadableCatalog(path, `not valid TOML: ${parsed.failure}`);
  const { value, lineOf } = parsed.success;
  const checked = checkTable(value);
  const table = decodeTable(value);
  const select = decodeSelect(value);
  return {
    path,
    lineOf,
    problems: Result.isFailure(checked)
      ? issueFindings(checked.failure.issue).map(({ key, message }) => ({
          file: path,
          line: lineOf(key),
          message,
        }))
      : [],
    select: Result.isSuccess(select) ? (select.success.select ?? []) : [],
    entries: (Result.isSuccess(table) ? table.success.mutant : []).map((raw, index) =>
      Result.mapBoth(decodeMutant(raw), {
        onSuccess: fromCatalog,
        onFailure: (error) =>
          issueFindings(error.issue).map((finding) =>
            undecodedProblem({ path, lineOf }, raw, index, finding),
          ),
      }),
    ),
  };
};
