import * as Command from "effect/cli/Command";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { type Catalog, mutantsOf, parseCatalog } from "./catalog.ts";
import { catalogProblems } from "./check.ts";
import { source, testFile } from "./files.ts";
import { harnessesOf } from "./harness-choice.ts";
import type { Mutant } from "./mutant.ts";
import { type Problem, problemLine, quoted } from "./problem.ts";
import type { RepoPath } from "./repo-path.ts";
import { configFile, repoConfig } from "./repo-config.ts";
import { summaryLine } from "./summary.ts";

export class ProblemsFound extends Schema.TaggedError<
  ProblemsFound,
  { readonly brand: unique symbol }
>()("ProblemsFound", {}) {}

const catalogPaths = (patterns: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = new Set<string>();
    const problems: Problem[] = [];
    for (const pattern of patterns) {
      const matched = yield* Effect.filter(yield* fs.glob(pattern), (path) =>
        Effect.map(fs.stat(path), (info) => info.type === "File"),
      );
      if (matched.length === 0)
        problems.push({
          file: configFile,
          message: `catalog glob ${quoted(pattern)} matches no file`,
        });
      for (const path of matched) paths.add(path);
    }
    return { paths: [...paths], problems };
  });

const catalog = (path: string) =>
  Effect.map(source(path), (read): Catalog =>
    "problem" in read
      ? { path, problems: [{ file: path, message: read.problem }], entries: [] }
      : parseCatalog(path, read.text),
  );

const statesOf = <A, R>(
  paths: Iterable<RepoPath>,
  state: (path: RepoPath) => Effect.Effect<A, never, R>,
) =>
  Effect.map(
    Effect.forEach(paths, (path) => Effect.map(state(path), (a) => [path, a] as const), {
      concurrency: 16,
    }),
    (entries) => new Map(entries),
  );

const filesOf = (mutants: ReadonlyArray<Mutant>) =>
  Effect.all({
    sources: statesOf(
      new Set(mutants.flatMap(({ edits }) => edits.map(({ file }) => file))),
      source,
    ),
    tests: statesOf(new Set(mutants.map(({ catcher }) => catcher.test)), testFile),
  });

const check = Effect.gen(function* () {
  const config = yield* repoConfig;
  const found = yield* catalogPaths(config.catalogs);
  const catalogs = yield* Effect.forEach(found.paths, catalog);
  const mutants = catalogs.flatMap(mutantsOf);
  const problems = [
    ...found.problems,
    ...catalogProblems(catalogs, harnessesOf(config), yield* filesOf(mutants)),
  ];
  for (const problem of problems) yield* Console.log(problemLine(problem));
  yield* Console.log(summaryLine(problems, { mutants: mutants.length, catalogs: catalogs.length }));
  if (problems.length > 0) return yield* new ProblemsFound();
});

export const checkCommand = Command.make("check", {}, () => check).pipe(
  Command.withDescription(
    `Check ${configFile} and every catalog it names without running a test: each find matches once, each id is unique, and each catcher's test exists and falls under one harness.`,
  ),
);
