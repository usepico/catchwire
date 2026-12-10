import * as Toml from "effect/encoding/Toml";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { CatalogMutant, fromCatalog, type Mutant } from "./mutant.ts";
import type { Problem } from "./problem.ts";
import { issueMessages } from "./schema-issues.ts";

const CatalogTable = Schema.Struct({ mutant: Schema.Array(Schema.Unknown) });

const options = { onExcessProperty: "error", errors: "all" } as const;
const decodeTable = Schema.decodeUnknownResult(CatalogTable, options);
const decodeMutant = Schema.decodeUnknownResult(CatalogMutant, options);

export interface Catalog {
  readonly path: string;
  readonly mutants: ReadonlyArray<Mutant>;
  readonly problems: ReadonlyArray<Problem>;
}

const mutantProblem = (path: string, raw: unknown, index: number, message: string): Problem =>
  Predicate.isObject(raw) && typeof raw["id"] === "string" && raw["id"] !== ""
    ? { file: path, mutant: raw["id"], message }
    : { file: path, message: `mutant ${index + 1}: ${message}` };

export const parseCatalog = (path: string, text: string): Catalog => {
  const parsed = Toml.parse(text);
  if (Result.isFailure(parsed))
    return {
      path,
      mutants: [],
      problems: [{ file: path, message: `not valid TOML: ${parsed.failure.message}` }],
    };
  const table = decodeTable(parsed.success);
  if (Result.isFailure(table))
    return {
      path,
      mutants: [],
      problems: issueMessages(table.failure.issue).map((message) => ({ file: path, message })),
    };
  const mutants: Mutant[] = [];
  const problems: Problem[] = [];
  table.success.mutant.forEach((raw, index) => {
    const decoded = decodeMutant(raw);
    if (Result.isSuccess(decoded)) mutants.push(fromCatalog(decoded.success));
    else
      for (const message of issueMessages(decoded.failure.issue))
        problems.push(mutantProblem(path, raw, index, message));
  });
  return { path, mutants, problems };
};
