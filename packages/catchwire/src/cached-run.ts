import type { FailureReason } from "@usepico/catchwire-protocol";
import * as Cause from "effect/Cause";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import { mutantKeys, plannedKey } from "./cache-key.ts";
import type { Assigned } from "./mutant-run.ts";
import type { RepoConfig } from "./repo-config.ts";
import { assignedIn, runMutants } from "./run-command.ts";
import type { Reporter } from "./run-report.ts";
import type { Planned } from "./selection.ts";
import type { LineOf } from "./toml-document.ts";
import type { Verdict } from "./verdict.ts";
import { cacheDirectory, cachedReason, storeCaught } from "./verdict-cache.ts";

interface Caught {
  readonly entry: Assigned;
  readonly reason: FailureReason;
}

const withCached = (
  reporter: Reporter,
  order: ReadonlyArray<Assigned>,
  cached: ReadonlyMap<string, FailureReason>,
) => {
  const replayed: Verdict[] = [];
  const caught: Caught[] = [];
  let next = 0;
  const replayUntil = (stop: string | undefined) =>
    Effect.suspend(() => {
      const due: Array<readonly [Assigned, Verdict]> = [];
      for (let entry = order[next]; entry !== undefined; entry = order[++next]) {
        const key = plannedKey(entry);
        if (key === stop) {
          next++;
          break;
        }
        const reason = cached.get(key);
        if (reason !== undefined) due.push([entry, { kind: "caught", reason, cached: true }]);
      }
      replayed.push(...due.map(([, verdict]) => verdict));
      return Effect.forEach(due, ([entry, verdict]) => reporter.mutant(entry, verdict, 0), {
        discard: true,
      });
    });
  const wrapped: Reporter = {
    ...reporter,
    mutant: (entry, verdict, ms) =>
      Effect.andThen(
        replayUntil(plannedKey(entry)),
        Effect.suspend(() => {
          if (verdict.kind === "caught") caught.push({ entry, reason: verdict.reason });
          return reporter.mutant(entry, verdict, ms);
        }),
      ),
    finished: (verdicts, unsolicited) =>
      Effect.andThen(
        replayUntil(undefined),
        Effect.suspend(() => reporter.finished([...replayed, ...verdicts], unsolicited)),
      ),
  };
  return { reporter: wrapped, caught: () => caught };
};

const store = (
  directory: string,
  before: ReadonlyMap<string, string>,
  caught: ReadonlyArray<Caught>,
) =>
  Effect.gen(function* () {
    if (caught.length === 0) return;
    const after = yield* mutantKeys(caught.map(({ entry }) => entry));
    yield* Effect.forEach(
      caught,
      ({ entry, reason }) => {
        const key = before.get(plannedKey(entry));
        return key !== undefined && key === after.get(plannedKey(entry))
          ? storeCaught(directory, key, reason)
          : Effect.void;
      },
      { concurrency: 8, discard: true },
    );
  }).pipe(
    Effect.catch((error) => Console.error(`catchwire: cannot write the cache: ${error.message}`)),
  );

export const runWithCache = (
  config: RepoConfig,
  lineOf: LineOf,
  planned: ReadonlyArray<Planned>,
  options: { readonly jobs: number; readonly reporter: Reporter; readonly force: boolean },
) =>
  Effect.gen(function* () {
    const directory = yield* cacheDirectory;
    const before = yield* mutantKeys(planned);
    const cached = new Map<string, FailureReason>();
    if (!options.force)
      yield* Effect.forEach(
        before,
        ([entry, key]) =>
          Effect.map(cachedReason(directory, key), (reason) => {
            if (reason !== undefined) cached.set(entry, reason);
          }),
        { concurrency: 16, discard: true },
      );
    const { reporter, caught } = withCached(options.reporter, assignedIn(config, planned), cached);
    const uncached = planned.filter((entry) => !cached.has(plannedKey(entry)));
    const keys = new Set(uncached.map(plannedKey));
    const run =
      uncached.length === 0
        ? reporter.finished([], [])
        : runMutants(config, lineOf, {
            selects: (entry) => keys.has(plannedKey(entry)),
            shard: Option.none(),
            jobs: options.jobs,
            reporter,
          });
    yield* run.pipe(
      Effect.onExit((exit) =>
        Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
          ? Effect.void
          : store(directory, before, caught()),
      ),
    );
  });
