import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { Catalog } from "./catalog.ts";
import { matcher } from "./changed-rules.ts";
import { catalogPairs, decodeProblems, mutantDiff } from "./diff-rules.ts";
import { diffDocument, diffLines, diffSummary, encodeDiff } from "./diff-report.ts";
import { catalogsAt, changeSince, commitOf, fileAt } from "./git-change.ts";
import { problemLine } from "./problem.ts";
import { catalogPaths, ProblemsFound, readCatalog } from "./repo-check.ts";
import { configFile, parseConfig, repoConfig } from "./repo-config.ts";
import { summaryLine } from "./summary.ts";
import { hasUncommittedChanges } from "./working-tree.ts";

const headCatalogs = (head: string | undefined) =>
  Effect.gen(function* () {
    if (head === undefined) {
      const { config, lineOf } = yield* repoConfig;
      const { paths } = yield* catalogPaths(".", config.catalogs, lineOf);
      return { config, catalogs: yield* Effect.forEach(paths, (path) => readCatalog(".", path)) };
    }
    const { config } = yield* parseConfig(yield* fileAt(head, configFile));
    return { config, catalogs: [...(yield* catalogsAt(head, matcher(config.catalogs))).values()] };
  });

const atRev = (rev: string | undefined, catalogs: Iterable<Catalog>) =>
  [...catalogs].flatMap(decodeProblems).map((problem) => ({
    ...problem,
    file: rev === undefined ? problem.file : `${rev}:${problem.file}`,
  }));

const diff = (options: {
  readonly base: string;
  readonly head: Option.Option<string>;
  readonly json: boolean;
}) =>
  Effect.gen(function* () {
    const head = Option.getOrUndefined(options.head);
    const { config, catalogs } = yield* headCatalogs(head);
    const change = yield* changeSince(options.base, head);
    const renamedFrom = new Map(
      change.files.flatMap(({ from, to }) => (from === undefined ? [] : [[to, from] as const])),
    );
    const isCatalog = matcher(config.catalogs);
    const followed = new Set(catalogs.flatMap(({ path }) => renamedFrom.get(path) ?? []));
    const base = yield* catalogsAt(change.since, (path) => isCatalog(path) || followed.has(path));
    const problems = [...atRev(head, catalogs), ...atRev(change.since, base.values())];
    if (problems.length > 0) {
      const print = options.json ? Console.error : Console.log;
      for (const problem of problems) yield* print(problemLine(problem));
      yield* print(summaryLine(problems, { mutants: 0, catalogs: 0 }));
      return yield* new ProblemsFound();
    }
    const result = mutantDiff(catalogPairs(catalogs, base, renamedFrom));
    if (options.json) {
      const sides = {
        base: change.since,
        head: head === undefined ? "working tree" : yield* commitOf(head),
      };
      return yield* Console.log(yield* encodeDiff(diffDocument(sides, result)));
    }
    for (const line of diffLines(result)) yield* Console.log(line);
    const dirty = head === undefined && (yield* hasUncommittedChanges);
    yield* Console.log(diffSummary({ base: options.base, head }, result, dirty));
  });

export const diffCommand = Command.make(
  "diff",
  {
    base: Argument.String("base").pipe(
      Argument.withDescription("The branch or commit to compare with, such as origin/main."),
    ),
    head: Argument.String("head").pipe(
      Argument.withDescription(
        "The commit to compare; without it, the working tree, uncommitted files included.",
      ),
      Argument.optional,
    ),
    json: Flag.Boolean("json").pipe(
      Flag.withDescription("Print the diff as one JSON document."),
      Flag.withDefault(false),
    ),
  },
  diff,
).pipe(
  Command.withDescription(
    `List the mutants added, removed, renamed and changed since the merge base of <base> and <head>, in the catalogs that ${configFile} names at <head>.`,
  ),
);
