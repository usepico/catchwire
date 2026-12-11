import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { closeStaleCopies } from "./copy-ledger.ts";
import { harnessesOf, harnessOf } from "./harness-choice.ts";
import { harnessProcesses, type HarnessSpec } from "./harness-process.ts";
import {
  type Assigned,
  baselineVerdict,
  catcherKey,
  mutantVerdict,
  onUnmutatedSource,
} from "./mutant-run.ts";
import { catalogPaths, checkRepo, reportProblems } from "./repo-check.ts";
import { configFile, type RepoConfig, repoConfig } from "./repo-config.ts";
import { repoCopy } from "./repo-copy.ts";
import { baselineFailureLine, baselineSummary, runSummary, verdictLines } from "./run-report.ts";
import { catalogFilter, parseShard, plannedMutants, type Shard, shardOf } from "./selection.ts";
import type { Verdict } from "./verdict.ts";
import { hasUncommittedChanges } from "./working-tree.ts";

export class RunFailed extends Schema.TaggedError<RunFailed, { readonly brand: unique symbol }>()(
  "RunFailed",
  {},
) {}

const defaultTimeoutSeconds = 120;

const harnessSpecs = (config: RepoConfig): ReadonlyMap<string, HarnessSpec> =>
  new Map(
    Object.entries(config.harness).map(([name, { command, timeout }]) => [
      name,
      { name, command, timeoutMs: (timeout ?? defaultTimeoutSeconds) * 1000 },
    ]),
  );

const assigned = (
  config: RepoConfig,
  specs: ReadonlyMap<string, HarnessSpec>,
  planned: ReturnType<typeof plannedMutants>,
): ReadonlyArray<Assigned> => {
  const harnesses = harnessesOf(config);
  return planned.map((entry) => {
    const harness = harnessOf(entry.mutant.catcher, harnesses) ?? "";
    return { ...entry, harness, timeoutMs: specs.get(harness)?.timeoutMs ?? 0 };
  });
};

const run = (options: {
  readonly paths: ReadonlyArray<string>;
  readonly shard: Option.Option<Shard>;
}) =>
  Effect.gen(function* () {
    const started = yield* Clock.currentTimeMillis;
    const { config, lineOf } = yield* repoConfig;
    const selects = catalogFilter(
      options.paths,
      (yield* catalogPaths(".", config.catalogs, lineOf)).paths,
    );
    if (Result.isFailure(selects)) return yield* selects.failure;
    const dirty = yield* hasUncommittedChanges;
    yield* closeStaleCopies.pipe(
      Effect.catch((error) => Console.error(`catchwire: ${error.message}`)),
    );
    const copy = yield* repoCopy(config);
    const checked = yield* checkRepo(copy, config, lineOf);
    if (checked.problems.length > 0) return yield* reportProblems(checked);
    const specs = harnessSpecs(config);
    const all = assigned(
      config,
      specs,
      plannedMutants(checked.catalogs).filter(({ catalog }) => selects.success(catalog)),
    );
    const selected = Option.match(options.shard, {
      onNone: () => all,
      onSome: (shard) => shardOf(all, catcherKey, shard),
    });
    const harnesses = yield* harnessProcesses(copy, specs);

    const baselines = new Map<string, Verdict>();
    const failures: string[] = [];
    for (const entry of selected) {
      const key = catcherKey(entry);
      if (baselines.has(key)) continue;
      const verdict = yield* baselineVerdict(harnesses, entry);
      baselines.set(key, onUnmutatedSource(verdict));
      if (verdict.kind === "caught")
        failures.push(baselineFailureLine(entry.mutant.catcher, verdict.reason));
    }
    if (failures.length > 0) {
      for (const line of failures) yield* Console.log(line);
      yield* Console.log(baselineSummary(failures.length, dirty));
      return yield* new RunFailed();
    }

    const verdicts: Verdict[] = [];
    for (const entry of selected) {
      const baseline = baselines.get(catcherKey(entry));
      const verdict =
        baseline === undefined || baseline.kind === "survived"
          ? yield* mutantVerdict(harnesses, entry, checked.files)
          : baseline;
      for (const line of verdictLines(entry, verdict)) yield* Console.log(line);
      verdicts.push(verdict);
    }
    yield* Console.log(runSummary(verdicts, (yield* Clock.currentTimeMillis) - started, dirty));
    if (verdicts.some(({ kind }) => kind !== "caught")) return yield* new RunFailed();
  }).pipe(Effect.scoped);

export const runCommand = Command.make(
  "run",
  {
    paths: Argument.String("path").pipe(
      Argument.withDescription("Run only the mutants of the catalogs under these paths."),
      Argument.variadic(),
    ),
    shard: Flag.String("shard").pipe(
      Flag.withDescription(
        "Run shard <index>/<count> of the mutants, such as 1/4: catchwire groups the mutants by catcher and deals the groups round-robin.",
      ),
      Flag.filterMap(
        (text) => Option.fromUndefinedOr(parseShard(text)),
        () => "<index>/<count> with 1 <= index <= count, such as 1/3",
      ),
      Flag.optional,
    ),
  },
  run,
).pipe(
  Command.withDescription(
    `Run every mutant the catalogs in ${configFile} name, in a copy of the repo: each catcher first runs on the unmutated source, then once with each of its mutants applied.`,
  ),
);
