import * as Toml from "effect/encoding/Toml";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { CatalogMutant, fromCatalog, type Mutant } from "./mutant.ts";
import type { Problem } from "./problem.ts";
import { issueMessages } from "./schema-issues.ts";

const CatalogTable = Schema.Struct({ mutant: Schema.Array(Schema.Unknown) });

const options = { onExcessProperty: "error", errors: "all" } as const;
const checkTable = Schema.decodeUnknownResult(CatalogTable, options);
const decodeTable = Schema.decodeUnknownResult(CatalogTable, { errors: "all" });
const decodeMutant = Schema.decodeUnknownResult(CatalogMutant, options);

export interface Catalog {
  readonly path: string;
  readonly problems: ReadonlyArray<Problem>;
  readonly entries: ReadonlyArray<Result.Result<Mutant, ReadonlyArray<Problem>>>;
}

export const mutantsOf = (catalog: Catalog): ReadonlyArray<Mutant> =>
  catalog.entries.flatMap((entry) => (Result.isSuccess(entry) ? [entry.success] : []));

const mutantProblem = (path: string, raw: unknown, index: number, message: string): Problem =>
  Predicate.isObject(raw) && typeof raw["id"] === "string" && raw["id"] !== ""
    ? { file: path, mutant: raw["id"], message }
    : { file: path, message: `mutant ${index + 1}: ${message}` };

export const parseCatalog = (path: string, text: string): Catalog => {
  const parsed = Toml.parse(text);
  if (Result.isFailure(parsed))
    return {
      path,
      problems: [{ file: path, message: `not valid TOML: ${parsed.failure.message}` }],
      entries: [],
    };
  const checked = checkTable(parsed.success);
  const table = decodeTable(parsed.success);
  return {
    path,
    problems: Result.isFailure(checked)
      ? issueMessages(checked.failure.issue).map((message) => ({ file: path, message }))
      : [],
    entries: (Result.isSuccess(table) ? table.success.mutant : []).map((raw, index) =>
      Result.mapBoth(decodeMutant(raw), {
        onSuccess: fromCatalog,
        onFailure: (error) =>
          issueMessages(error.issue).map((message) => mutantProblem(path, raw, index, message)),
      }),
    ),
  };
};
