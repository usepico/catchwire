import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { closeStaleCopies } from "./copy-ledger.ts";
import { harnessesOf, harnessOf } from "./harness-choice.ts";
import type { HarnessSpec } from "./harness-process.ts";
import { jsonReporter } from "./json-report.ts";
import { type Assigned, catcherKey } from "./mutant-run.ts";
import { catalogPaths, checkRepo, ProblemsFound } from "./repo-check.ts";
import { configFile, type RepoConfig, repoConfig } from "./repo-config.ts";
import { copyDirectory, withRepoCopies } from "./repo-copy.ts";
import { humanReporter, type Reporter, type RunContext } from "./run-report.ts";
import { runOnWorkers } from "./run-workers.ts";
import {
  catalogFilter,
  parseShard,
  type Planned,
  plannedMutants,
  type Shard,
  shardOf,
} from "./selection.ts";
import type { LineOf } from "./toml-document.ts";
import { hasUncommittedChanges } from "./working-tree.ts";

const defaultTimeoutSeconds = 120;

const harnessSpecs = (config: RepoConfig): ReadonlyMap<string, HarnessSpec> =>
  new Map(
    Object.entries(config.harness).map(([name, { command, timeout }]) => [
      name,
      { name, command, timeoutMs: Math.round((timeout ?? defaultTimeoutSeconds) * 1000) },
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

export const assignedIn = (config: RepoConfig, planned: ReturnType<typeof plannedMutants>) =>
  assigned(config, harnessSpecs(config), planned);

const runInCopy = (
  copy: string,
  config: RepoConfig,
  lineOf: LineOf,
  directory: string,
  options: RunOptions,
) =>
  Effect.gen(function* () {
    const checked = yield* checkRepo(copy, config, lineOf);
    if (checked.problems.length > 0) {
      yield* options.reporter.problems(checked);
      return yield* new ProblemsFound();
    }
    const specs = harnessSpecs(config);
    const all = assigned(config, specs, plannedMutants(checked.catalogs).filter(options.selects));
    const selected = Option.match(options.shard, {
      onNone: () => all,
      onSome: (shard) => shardOf(all, catcherKey, shard),
    });
    const others = Array.from(
      { length: Math.max(1, Math.min(options.jobs, selected.length)) - 1 },
      (_, index) => index + 2,
    );
    yield* withRepoCopies(config, directory, { beside: [copy], indexes: others }, (copies) =>
      runOnWorkers([copy, ...copies], specs, selected, checked.files, options.reporter),
    );
  });

interface RunOptions {
  readonly selects: (planned: Planned) => boolean;
  readonly shard: Option.Option<Shard>;
  readonly jobs: number;
  readonly reporter: Reporter;
}

export const runMutants = (config: RepoConfig, lineOf: LineOf, options: RunOptions) =>
  Effect.gen(function* () {
    const directory = yield* copyDirectory;
    yield* closeStaleCopies(directory).pipe(
      Effect.catch((error) => Console.error(`catchwire: ${error.message}`)),
    );
    yield* withRepoCopies(config, directory, { indexes: [1] }, ([copy]) =>
      runInCopy(copy, config, lineOf, directory, options),
    );
  });

export const reporterOf = (json: boolean, context: RunContext): Reporter =>
  json ? jsonReporter(context) : humanReporter(context);

export const defaultJobs = Math.max(1, Math.floor(navigator.hardwareConcurrency / 2));

export const jobsFlag = Flag.Int("jobs").pipe(
  Flag.withDescription(
    `Run the mutants on <n> workers at once, each with its own copy of the repo and its own harnesses (default: half the CPUs, here ${defaultJobs}).`,
  ),
  Flag.filter(
    (jobs) => jobs >= 1,
    () => "a positive integer, such as 4",
  ),
  Flag.withDefault(defaultJobs),
);

export const jsonFlag = Flag.Boolean("json").pipe(
  Flag.withDescription(
    "Print JSON Lines on stdout: one object per mutant in catalog order, then a summary object.",
  ),
  Flag.withDefault(false),
);

export const shardFlag = Flag.String("shard").pipe(
  Flag.withDescription(
    "Run shard <index>/<count> of the mutants, such as 1/4: catchwire groups the mutants by catcher and deals the groups round-robin.",
  ),
  Flag.filterMap(
    (text) => Option.fromUndefinedOr(parseShard(text)),
    () => "<index>/<count> with 1 <= index <= count, such as 1/3",
  ),
  Flag.optional,
);

const run = (options: {
  readonly paths: ReadonlyArray<string>;
  readonly shard: Option.Option<Shard>;
  readonly jobs: number;
  readonly json: boolean;
}) =>
  Effect.gen(function* () {
    const started = yield* Clock.currentTimeMillis;
    const { config, lineOf } = yield* repoConfig;
    const selects = catalogFilter(
      options.paths,
      (yield* catalogPaths(".", config.catalogs, lineOf)).paths,
    );
    if (Result.isFailure(selects)) return yield* selects.failure;
    const inCatalogs = selects.success;
    const context = { started, dirty: yield* hasUncommittedChanges, jobs: options.jobs };
    yield* runMutants(config, lineOf, {
      selects: ({ catalog }) => inCatalogs(catalog),
      shard: options.shard,
      jobs: options.jobs,
      reporter: reporterOf(options.json, context),
    });
  });

export const runCommand = Command.make(
  "run",
  {
    paths: Argument.String("path").pipe(
      Argument.withDescription("Run only the mutants of the catalogs under these paths."),
      Argument.variadic(),
    ),
    shard: shardFlag,
    jobs: jobsFlag,
    json: jsonFlag,
  },
  run,
).pipe(
  Command.withDescription(
    `Run every mutant the catalogs in ${configFile} name, in a copy of the repo: each catcher first runs on the unmutated source, then once with each of its mutants applied.`,
  ),
);
