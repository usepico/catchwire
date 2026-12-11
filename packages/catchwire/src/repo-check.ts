import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { type Catalog, mutantsOf, parseCatalog, unreadableCatalog } from "./catalog.ts";
import { catalogProblems } from "./check.ts";
import { fileText, repoFiles } from "./files.ts";
import { harnessesOf } from "./harness-choice.ts";
import type { Mutant } from "./mutant.ts";
import { type Problem, problemLine, quoted } from "./problem.ts";
import { configFile, type RepoConfig } from "./repo-config.ts";
import { summaryLine } from "./summary.ts";
import type { LineOf } from "./toml-document.ts";

export class ProblemsFound extends Schema.TaggedError<
  ProblemsFound,
  { readonly brand: unique symbol }
>()("ProblemsFound", {}) {}

export const catalogPaths = (root: string, patterns: ReadonlyArray<string>, lineOf: LineOf) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const paths = new Set<string>();
    const problems: Problem[] = [];
    for (const [index, pattern] of patterns.entries()) {
      const matched = yield* Effect.filter(yield* fs.glob(pattern, { root }), (found) =>
        fs.stat(path.join(root, found)).pipe(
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
      for (const found of matched) paths.add(found);
    }
    return { paths: [...paths], problems };
  });

export const readCatalog = (root: string, file: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const read = yield* fileText(path.join(root, file));
    return "problem" in read
      ? unreadableCatalog(file, read.problem)
      : parseCatalog(file, read.text);
  });

const filesOf = (root: string, mutants: ReadonlyArray<Mutant>) =>
  repoFiles(
    root,
    new Set(
      mutants.flatMap(({ edits, catcher }) => [
        ...edits.map(({ file }) => file),
        ...("lines" in catcher && catcher.lines.length > 0 ? [catcher.test] : []),
      ]),
    ),
    new Set(mutants.map(({ catcher }) => catcher.test)),
  );

export const checkRepo = (root: string, config: RepoConfig, lineOf: LineOf) =>
  Effect.gen(function* () {
    const found = yield* catalogPaths(root, config.catalogs, lineOf);
    const catalogs: ReadonlyArray<Catalog> = yield* Effect.forEach(found.paths, (file) =>
      readCatalog(root, file),
    );
    const mutants = catalogs.flatMap(mutantsOf);
    const files = yield* filesOf(root, mutants);
    const problems = [...found.problems, ...catalogProblems(catalogs, harnessesOf(config), files)];
    return { catalogs, mutants, files, problems };
  });

export interface Checked {
  readonly catalogs: ReadonlyArray<Catalog>;
  readonly mutants: ReadonlyArray<Mutant>;
  readonly problems: ReadonlyArray<Problem>;
}

export const printProblems = ({ catalogs, mutants, problems }: Checked) =>
  Effect.gen(function* () {
    for (const problem of problems) yield* Console.log(problemLine(problem));
    yield* Console.log(
      summaryLine(problems, { mutants: mutants.length, catalogs: catalogs.length }),
    );
  });

export const reportProblems = (checked: Checked) =>
  Effect.gen(function* () {
    yield* printProblems(checked);
    if (checked.problems.length > 0) return yield* new ProblemsFound();
  });
