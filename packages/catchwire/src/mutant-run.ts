import type { FailureReason } from "@usepico/catchwire-protocol";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { mutatedFiles } from "./edit-plan.ts";
import type { Files } from "./files.ts";
import type { harnessProcesses, RunResult } from "./harness-process.ts";
import type { Planned } from "./selection.ts";
import { type Verdict, verdictOf } from "./verdict.ts";

export interface Assigned extends Planned {
  readonly harness: string;
  readonly timeoutMs: number;
}

type Harnesses = Effect.Success<ReturnType<typeof harnessProcesses>>;

export const catcherKey = ({ harness, mutant: { catcher } }: Assigned): string =>
  [harness, catcher.test, catcher.title].join("\0");

const request = ({ mutant, timeoutMs }: Assigned, changed: ReadonlyArray<string>) => ({
  run: { test: mutant.catcher.test, title: mutant.catcher.title, changed, timeoutMs },
});

export type Baseline =
  | { readonly kind: "passed" }
  | { readonly kind: "failed"; readonly reason: FailureReason }
  | Extract<Verdict, { readonly kind: "empty" | "broken" }>;

const baselineOf = (result: RunResult): Baseline => {
  if ("broken" in result)
    return {
      kind: "broken",
      why: `on the unmutated source, ${result.broken}`,
      stderr: result.stderr,
    };
  const { reply } = result;
  switch (reply.status) {
    case "failed":
      return { kind: "failed", reason: reply.reason };
    case "passed":
      return { kind: "passed" };
    case "skipped":
    case "not-found":
      return { kind: "empty", status: reply.status };
  }
};

export const baselineRun = (harnesses: Harnesses, assigned: Assigned) =>
  Effect.map(harnesses.run(assigned.harness, request(assigned, [])), baselineOf);

export const mutantVerdict = (harnesses: Harnesses, assigned: Assigned, files: Files) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const notReady = yield* harnesses.ready(assigned.harness);
    if (notReady !== undefined) return verdictOf(notReady);
    const mutated = [...mutatedFiles(assigned.mutant.edits, files)];
    const changed = [...new Set(assigned.mutant.edits.map(({ file }) => file))];
    return yield* Effect.acquireUseRelease(
      Effect.forEach(mutated, ([path, { mutated }]) => fs.writeFileString(path, mutated), {
        discard: true,
      }),
      () => Effect.map(harnesses.run(assigned.harness, request(assigned, changed)), verdictOf),
      () =>
        Effect.orDie(
          Effect.forEach(mutated, ([path, { original }]) => fs.writeFileString(path, original), {
            discard: true,
          }),
        ),
    );
  });
