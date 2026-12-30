import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { plannedKey } from "./cache-key.ts";
import { runWithCache } from "./cached-run.ts";
import { addedMutants, codeRule, sourceRule, uncovered } from "./changed-rules.ts";
import { catalogsAt, changeSince, versionsOf } from "./git-change.ts";
import { shownPath } from "./problem.ts";
import { printJson } from "./json-report.ts";
import { pathSelected } from "./path-selection.ts";
import { checkRepo, ProblemsFound } from "./repo-check.ts";
import { configFile, repoConfig } from "./repo-config.ts";
import { catcherKey } from "./mutant-run.ts";
import {
  assignedIn,
  jobsFlag,
  jsonFlag,
  reporterOf,
  runMutants,
  shardFlag,
} from "./run-command.ts";
import { RunFailed } from "./run-workers.ts";
import { plannedMutants, type Shard, shardOf, UsageError } from "./selection.ts";
import { hasUncommittedChanges } from "./working-tree.ts";

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;

const dirtyNote = (dirty: boolean): string =>
  dirty ? "; the working tree has uncommitted changes, and the comparison included them" : "";

const uncoveredLine = (path: string): string =>
  `${shownPath(path)}: gained code, and no added or changed mutant names it as its file`;

interface Counts {
  readonly gained: number;
  readonly unmutated: number;
  readonly changed: number;
  readonly selected: number;
}

const shardNote = (shard: Option.Option<Shard>, held: number, total: number): string =>
  Option.match(shard, {
    onNone: () => "",
    onSome: ({ index, count: parts }) =>
      `; shard ${index}/${parts} holds ${held} of ${count(total, "mutant")}`,
  });

const changedSummary = (base: string, counts: Counts, note: string, dirty: boolean): string =>
  counts.gained === 0 && counts.changed === 0 && counts.selected === 0
    ? `no source file gained code since ${base}, no mutant was added or changed, and no changed file selects a mutant, so there is nothing to check${dirtyNote(dirty)}`
    : `${count(counts.gained, "source file")} gained code since ${base}${counts.unmutated === 0 ? "" : `, ${counts.unmutated} with no added or changed mutant`}; ${count(counts.changed, "mutant")} added or changed, ${counts.selected} selected by changed files${note}${dirtyNote(dirty)}`;

const changed = (options: {
  readonly base: string;
  readonly jobs: number;
  readonly json: boolean;
  readonly direct: boolean;
  readonly force: boolean;
  readonly shard: Option.Option<Shard>;
}) =>
  Effect.gen(function* () {
    const { base, jobs, json, direct, force } = options;
    if (force && !direct) return yield* new UsageError({ message: "--force requires --direct" });
    const started = yield* Clock.currentTimeMillis;
    const { config, lineOf } = yield* repoConfig;
    const change = yield* changeSince(base);
    const isSource = sourceRule(config);
    const gainsCode = codeRule(config);
    const gained = yield* Effect.filter(
      change.files.filter(({ to }) => isSource(to)),
      (file) => Effect.map(versionsOf(change.since, file), gainsCode),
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
    const addedKeys = new Set(added.map(plannedKey));
    const selected = pathSelected(head, config.select?.always ?? [], change.paths, direct).filter(
      (planned) => !addedKeys.has(plannedKey(planned)),
    );
    const counts: Counts = {
      gained: gained.length,
      unmutated: missing.length,
      changed: added.length,
      selected: selected.length,
    };
    const reporter = reporterOf(json, {
      started,
      dirty,
      jobs,
      changed: counts,
      ...(direct ? { cache: true } : {}),
    });
    const keys = new Set([...addedKeys, ...selected.map(plannedKey)]);
    const all = assignedIn(
      config,
      plannedMutants(head).filter((planned) => keys.has(plannedKey(planned))),
    );
    const chosen = Option.match(options.shard, {
      onNone: () => all,
      onSome: (shard) => shardOf(all, catcherKey, shard),
    });
    const chosenKeys = new Set(chosen.map(plannedKey));
    if (json)
      for (const path of missing) yield* printJson({ catchwire: 1, kind: "unmutated", file: path });
    else {
      for (const path of missing) yield* Console.log(uncoveredLine(path));
      yield* Console.log(
        changedSummary(base, counts, shardNote(options.shard, chosen.length, all.length), dirty),
      );
    }
    if (chosen.length > 0 && direct)
      yield* runWithCache(config, lineOf, chosen, { jobs, reporter, force });
    else if (chosen.length > 0)
      yield* runMutants(config, lineOf, {
        selects: (planned) => chosenKeys.has(plannedKey(planned)),
        shard: Option.none(),
        jobs,
        reporter,
      });
    else if (json || all.length > 0) yield* reporter.finished([], []);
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
    direct: Flag.Boolean("direct").pipe(
      Flag.withDescription(
        "Select existing mutants only by a changed file they edit or a change to their catcher's test, not by the select globs of catalogs and mutants; [select] always still selects every mutant.",
      ),
      Flag.withDefault(false),
    ),
    shard: shardFlag,
    force: Flag.Boolean("force").pipe(
      Flag.withDescription(
        "With --direct, run every selected mutant even when the cache holds its caught verdict, and store the new verdicts.",
      ),
      Flag.withDefault(false),
    ),
  },
  changed,
).pipe(
  Command.withDescription(
    `Check the change since the merge base of <base> and HEAD, uncommitted files included: each source file that gained code ([changed] in ${configFile}) needs an added or changed mutant, and those mutants run as in catchwire run, with the existing mutants the changed files select.`,
  ),
);
