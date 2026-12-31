import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import type { Files } from "./files.ts";
import { harnessProcesses, type HarnessSpec } from "./harness-process.ts";
import {
  type Assigned,
  type Baseline,
  baselineRun,
  catcherKey,
  mutantVerdict,
  type Worker,
} from "./mutant-run.ts";
import type { BaselineFailure, Reporter } from "./run-report.ts";
import { onWorkers } from "./worker-pool.ts";

export class RunFailed extends Schema.TaggedError<RunFailed, { readonly brand: unique symbol }>()(
  "RunFailed",
  {},
) {}

const firstOfEach = (selected: ReadonlyArray<Assigned>): ReadonlyArray<Assigned> => {
  const firsts = new Map<string, Assigned>();
  for (const entry of selected)
    if (!firsts.has(catcherKey(entry))) firsts.set(catcherKey(entry), entry);
  return [...firsts.values()];
};

const timed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const started = yield* Clock.currentTimeMillis;
    const result = yield* effect;
    return { result, ms: (yield* Clock.currentTimeMillis) - started };
  });

const workersIn = (copies: ReadonlyArray<string>, specs: ReadonlyMap<string, HarnessSpec>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* Effect.forEach(copies, (copy) =>
      Effect.gen(function* () {
        const root = yield* fs.realPath(copy);
        return { root, harnesses: yield* harnessProcesses(copy, specs) } satisfies Worker;
      }),
    );
  });

export const runOnWorkers = (
  copies: ReadonlyArray<string>,
  specs: ReadonlyMap<string, HarnessSpec>,
  selected: ReadonlyArray<Assigned>,
  files: Files,
  reporter: Reporter,
) =>
  Effect.acquireUseRelease(
    Scope.make("parallel"),
    (scope) =>
      Effect.gen(function* () {
        const workers = yield* workersIn(copies, specs).pipe(Scope.provide(scope));
        const baselines = new Map<string, Baseline>();
        const failures: BaselineFailure[] = [];
        const ran = yield* onWorkers(workers, firstOfEach(selected), (worker, entry) =>
          Effect.map(baselineRun(worker, entry), (baseline) => ({ entry, baseline })),
        );
        for (const { entry, baseline } of ran) {
          baselines.set(catcherKey(entry), baseline);
          if (baseline.kind === "failed")
            failures.push({
              entry,
              reason: baseline.reason,
              diagnostic: baseline.diagnostic,
              output: baseline.output,
            });
        }
        if (failures.length > 0) {
          yield* reporter.baselineFailures(failures);
          return yield* new RunFailed();
        }

        const verdicts = yield* onWorkers(
          workers,
          selected,
          (worker, entry) => {
            const baseline = baselines.get(catcherKey(entry));
            return baseline?.kind === "empty" || baseline?.kind === "broken"
              ? Effect.succeed({ result: baseline, ms: 0 })
              : timed(mutantVerdict(worker, entry, files));
          },
          (entry, { result, ms }) => reporter.mutant(entry, result, ms),
        );
        const unsolicited = (yield* Effect.forEach(workers, ({ harnesses }) => harnesses.close, {
          concurrency: "unbounded",
        })).flat();
        yield* reporter.finished(
          verdicts.map(({ result }) => result),
          unsolicited,
        );
        if (unsolicited.length > 0 || verdicts.some(({ result }) => result.kind !== "caught"))
          return yield* new RunFailed();
      }),
    (scope, exit) => Scope.close(scope, exit),
  );
