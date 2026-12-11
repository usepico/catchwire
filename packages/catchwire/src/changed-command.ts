import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { addedMutants, codeRule, sourceRule, uncovered } from "./changed-rules.ts";
import { addedLines, catalogsAt, changeSince } from "./git-change.ts";
import { shownPath } from "./problem.ts";
import { printJson } from "./json-report.ts";
import { checkRepo, ProblemsFound } from "./repo-check.ts";
import { configFile, repoConfig } from "./repo-config.ts";
import { jobsFlag, jsonFlag, reporterOf, runMutants } from "./run-command.ts";
import { RunFailed } from "./run-workers.ts";
import { hasUncommittedChanges } from "./working-tree.ts";

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;

const dirtyNote = (dirty: boolean): string =>
  dirty ? "; the working tree has uncommitted changes, and the comparison included them" : "";

const uncoveredLine = (path: string): string =>
  `${shownPath(path)}: gained code, and no added or changed mutant names it as its file`;

const changedSummary = (
  base: string,
  counts: { readonly gained: number; readonly uncovered: number; readonly added: number },
  dirty: boolean,
): string =>
  counts.gained === 0 && counts.added === 0
    ? `no source file gained code since ${base} and no mutant was added or changed, so there is nothing to check${dirtyNote(dirty)}`
    : `${count(counts.gained, "source file")} gained code since ${base}${counts.uncovered === 0 ? "" : `, ${counts.uncovered} with no added or changed mutant`}; ${count(counts.added, "mutant")} added or changed${dirtyNote(dirty)}`;

const changed = (options: {
  readonly base: string;
  readonly jobs: number;
  readonly json: boolean;
}) =>
  Effect.gen(function* () {
    const { base, jobs, json } = options;
    const started = yield* Clock.currentTimeMillis;
    const { config, lineOf } = yield* repoConfig;
    const change = yield* changeSince(base);
    const isSource = sourceRule(config);
    const gainsCode = codeRule(config);
    const gained = yield* Effect.filter(
      change.files.filter(({ to }) => isSource(to)),
      (file) => Effect.map(addedLines(change.since, file), gainsCode),
      { concurrency: 8 },
    );
    const dirty = yield* hasUncommittedChanges;
    const checked = yield* checkRepo(".", config, lineOf);
    if (checked.problems.length > 0) {
      yield* reporterOf(json, { started, dirty, jobs }).problems(checked);
      return yield* new ProblemsFound();
    }
    const head = checked.catalogs;
    const headPaths = new Set(head.map(({ path }) => path));
    const added = addedMutants(
      head,
      yield* catalogsAt(change.since, (path) => headPaths.has(path)),
    );
    const missing = uncovered(
      gained.map(({ to }) => to),
      added,
    );
    const reporter = reporterOf(json, {
      started,
      dirty,
      jobs,
      changed: { gained: gained.length, unmutated: missing.length },
    });
    if (json)
      for (const path of missing) yield* printJson({ catchwire: 1, kind: "unmutated", file: path });
    else {
      for (const path of missing) yield* Console.log(uncoveredLine(path));
      yield* Console.log(
        changedSummary(
          base,
          { gained: gained.length, uncovered: missing.length, added: added.length },
          dirty,
        ),
      );
    }
    if (added.length > 0) {
      const keys = new Set(added.map(({ catalog, mutant }) => `${catalog}\0${mutant.id}`));
      yield* runMutants(config, lineOf, {
        selects: ({ catalog, mutant }) => keys.has(`${catalog}\0${mutant.id}`),
        shard: Option.none(),
        jobs,
        reporter,
      });
    } else if (json) yield* reporter.finished([], []);
    if (missing.length > 0) return yield* new RunFailed();
  });

export const changedCommand = Command.make(
  "changed",
  {
    base: Argument.String("base").pipe(
      Argument.withDescription("The branch or commit to compare with, such as origin/main."),
    ),
    jobs: jobsFlag,
    json: jsonFlag,
  },
  changed,
).pipe(
  Command.withDescription(
    `Check the change since the merge base of <base> and HEAD, uncommitted files included: each source file that gained code ([changed] in ${configFile}) needs an added or changed mutant, and those mutants run as in catchwire run.`,
  ),
);
