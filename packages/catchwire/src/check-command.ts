import * as Command from "effect/cli/Command";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { parseCatalog } from "./catalog.ts";
import { catalogProblems } from "./check.ts";
import type { FileState } from "./files.ts";
import { harnessesOf } from "./harness-choice.ts";
import { type Problem, problemLine, quoted } from "./problem.ts";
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
      const matched = yield* fs.glob(pattern);
      if (matched.length === 0)
        problems.push({
          file: configFile,
          message: `catalog glob ${quoted(pattern)} matches no file`,
        });
      for (const path of matched) paths.add(path);
    }
    return { paths: [...paths], problems };
  });

const fileState = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const info = yield* fs.stat(path).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.undefined,
      ),
    );
    if (info === undefined) return "missing";
    if (info.type !== "File") return "not a file";
    return { text: yield* fs.readFileString(path) };
  });

const check = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const config = yield* repoConfig;
  const found = yield* catalogPaths(config.catalogs);
  const catalogs = yield* Effect.forEach(found.paths, (path) =>
    Effect.map(fs.readFileString(path), (text) => parseCatalog(path, text)),
  );
  const mutants = catalogs.flatMap((catalog) => catalog.mutants);
  const paths = new Set(
    mutants.flatMap(({ edits, catcher }) => [...edits.map(({ file }) => file), catcher.test]),
  );
  const states = yield* Effect.forEach(
    paths,
    (path) => Effect.map(fileState(path), (state): [string, FileState] => [path, state]),
    { concurrency: 16 },
  );
  const problems = [
    ...found.problems,
    ...catalogProblems(catalogs, harnessesOf(config), new Map(states)),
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
