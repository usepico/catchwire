import type { Diagnostic, FailureReason } from "@usepico/catchwire-protocol";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { type MutatedFile, mutatedFiles } from "./edit-plan.ts";
import type { Files } from "./files.ts";
import type { harnessProcesses, RunResult } from "./harness-process.ts";
import type { Catcher } from "./mutant.ts";
import type { Planned } from "./selection.ts";
import { type Verdict, verdictOf } from "./verdict.ts";

export interface Assigned extends Planned {
  readonly harness: string;
  readonly timeoutMs: number;
}

type Harnesses = Effect.Success<ReturnType<typeof harnessProcesses>>;

const titleOf = (catcher: Catcher): string | undefined =>
  "title" in catcher ? catcher.title : undefined;

export const catcherKey = ({ harness, mutant: { catcher } }: Assigned): string =>
  [harness, catcher.test, titleOf(catcher)].join("\0");

const request = ({ mutant: { catcher }, timeoutMs }: Assigned, changed: ReadonlyArray<string>) => {
  const title = titleOf(catcher);
  return {
    run: { test: catcher.test, ...(title === undefined ? {} : { title }), changed, timeoutMs },
  };
};

export type Baseline =
  | { readonly kind: "passed" }
  | {
      readonly kind: "failed";
      readonly reason: FailureReason;
      readonly diagnostic: Diagnostic | undefined;
    }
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
      return { kind: "failed", reason: reply.reason, diagnostic: reply.diagnostics?.[0] };
    case "passed":
      return { kind: "passed" };
    case "skipped":
    case "not-found":
      return { kind: "empty", status: reply.status };
  }
};

export const baselineRun = (harnesses: Harnesses, assigned: Assigned) =>
  Effect.map(harnesses.run(assigned.harness, request(assigned, [])), baselineOf);

// The harness reports a pinned file's diagnostics by the line numbers of its mutated text.
const testText = (catcher: Catcher, files: Files, mutated: ReadonlyMap<string, MutatedFile>) => {
  const source = files.sources.get(catcher.test);
  return source === undefined || "problem" in source
    ? ""
    : (mutated.get(source.realPath)?.mutated ?? source.text);
};

export const mutantVerdict = (harnesses: Harnesses, assigned: Assigned, files: Files) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const notReady = yield* harnesses.ready(assigned.harness);
    const { catcher } = assigned.mutant;
    if (notReady !== undefined) return verdictOf(catcher, notReady, "");
    const planned = mutatedFiles(assigned.mutant.edits, files);
    const text = testText(catcher, files, planned);
    const mutated = [...planned];
    const changed = [...new Set(assigned.mutant.edits.map(({ file }) => file))];
    return yield* Effect.acquireUseRelease(
      Effect.forEach(mutated, ([path, { mutated }]) => fs.writeFileString(path, mutated), {
        discard: true,
      }),
      () =>
        Effect.map(harnesses.run(assigned.harness, request(assigned, changed)), (result) =>
          verdictOf(catcher, result, text),
        ),
      () =>
        Effect.orDie(
          Effect.forEach(mutated, ([path, { original }]) => fs.writeFileString(path, original), {
            discard: true,
          }),
        ),
    );
  });
