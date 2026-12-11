import * as Command from "effect/cli/Command";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { mutantsOf, parseCatalog, unreadableCatalog } from "./catalog.ts";
import { catalogProblems } from "./check.ts";
import { fileText, repoFiles } from "./files.ts";
import { harnessesOf } from "./harness-choice.ts";
import type { Mutant } from "./mutant.ts";
import { type Problem, problemLine, quoted } from "./problem.ts";
import { configFile, repoConfig } from "./repo-config.ts";
import { summaryLine } from "./summary.ts";
import type { LineOf } from "./toml-document.ts";

export class ProblemsFound extends Schema.TaggedError<
  ProblemsFound,
  { readonly brand: unique symbol }
>()("ProblemsFound", {}) {}

const catalogPaths = (patterns: ReadonlyArray<string>, lineOf: LineOf) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = new Set<string>();
    const problems: Problem[] = [];
    for (const [index, pattern] of patterns.entries()) {
      const matched = yield* Effect.filter(yield* fs.glob(pattern), (path) =>
        fs.stat(path).pipe(
          Effect.map((info) => info.type === "File"),
          Effect.orElseSucceed(() => true),
        ),
      );
      if (matched.length === 0)
        problems.push({
          file: configFile,
          line: lineOf(["catalogs", index]),
          message: `catalog glob ${quoted(pattern)} matches no file`,
        });
      for (const path of matched) paths.add(path);
    }
    return { paths: [...paths], problems };
  });

const catalog = (path: string) =>
  Effect.map(fileText(path), (read) =>
    "problem" in read ? unreadableCatalog(path, read.problem) : parseCatalog(path, read.text),
  );

const filesOf = (mutants: ReadonlyArray<Mutant>) =>
  repoFiles(
    new Set(mutants.flatMap(({ edits }) => edits.map(({ file }) => file))),
    new Set(mutants.map(({ catcher }) => catcher.test)),
  );

const check = Effect.gen(function* () {
  const { config, lineOf } = yield* repoConfig;
  const found = yield* catalogPaths(config.catalogs, lineOf);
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
