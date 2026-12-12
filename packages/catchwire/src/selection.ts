import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { type Catalog, mutantLine } from "./catalog.ts";
import type { Mutant } from "./mutant.ts";
import { quoted } from "./problem.ts";
import { RepoPath } from "./repo-path.ts";
import { issueFindings } from "./schema-issues.ts";

export class UsageError extends Schema.TaggedError<UsageError, { readonly brand: unique symbol }>()(
  "UsageError",
  { message: Schema.String },
) {}

export interface Planned {
  readonly mutant: Mutant;
  readonly catalog: string;
  readonly line: number | undefined;
}

export interface Shard {
  readonly index: number;
  readonly count: number;
}

export const parseShard = (text: string): Shard | undefined => {
  const match = /^([1-9]\d*)\/([1-9]\d*)$/u.exec(text);
  if (match === null) return undefined;
  const index = Number(match[1]);
  const count = Number(match[2]);
  return index <= count ? { index, count } : undefined;
};

const decodePath = Schema.decodeUnknownResult(RepoPath);

export const isUnder = (file: string, directory: string): boolean =>
  directory === "." || file === directory || file.startsWith(`${directory}/`);

export const catalogFilter = (
  args: ReadonlyArray<string>,
  catalogs: ReadonlyArray<string>,
): Result.Result<(catalog: string) => boolean, UsageError> => {
  const directories: string[] = [];
  for (const arg of args) {
    const path = decodePath(arg);
    if (Result.isFailure(path))
      return Result.fail(
        new UsageError({
          message: issueFindings(path.failure.issue)
            .map(({ message }) => message)
            .join("; "),
        }),
      );
    if (!catalogs.some((catalog) => isUnder(catalog, path.success)))
      return Result.fail(new UsageError({ message: `no catalog under ${quoted(arg)}` }));
    directories.push(path.success);
  }
  return Result.succeed(
    (catalog) =>
      directories.length === 0 || directories.some((directory) => isUnder(catalog, directory)),
  );
};

export const plannedMutants = (catalogs: ReadonlyArray<Catalog>): ReadonlyArray<Planned> =>
  catalogs.flatMap((catalog) =>
    catalog.entries.flatMap((entry, index) =>
      Result.isSuccess(entry)
        ? [
            {
              mutant: entry.success,
              catalog: catalog.path,
              line: mutantLine(catalog, index, ["id"]),
            },
          ]
        : [],
    ),
  );

export const shardOf = <A>(
  items: ReadonlyArray<A>,
  keyOf: (item: A) => string,
  { index, count }: Shard,
): ReadonlyArray<A> => {
  const keys = [...new Set(items.map(keyOf))];
  const mine = new Set(keys.filter((_, turn) => turn % count === index - 1));
  return items.filter((item) => mine.has(keyOf(item)));
};
