import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

export const caps = { source: 300, test: 600 } as const;

const isTest = (path: string): boolean => path.endsWith(".test.ts") || /(?:^|\/)test\//u.test(path);

const codeLines = (text: string): number =>
  text.split("\n").filter((line) => line.trim() !== "").length;

const advice = {
  source: `Split it by concept, one concept per file, each named for its concept; never into numbered parts.`,
  test: `Delete a test another test already pins, move shared setup into the package's test/ helpers, or split the file by behavior group.`,
} as const;

export const lineCapProblem = (path: string, text: string): string | undefined => {
  const kind = isTest(path) ? "test" : "source";
  const lines = codeLines(text);
  if (lines <= caps[kind]) return undefined;
  return `${path} has ${lines} lines; a ${kind} file may have ${caps[kind]} (blank lines not counted). ${advice[kind]} Do not raise the limit.`;
};

class LineCapsExceeded extends Schema.TaggedError<
  LineCapsExceeded,
  { readonly brand: unique symbol }
>()("LineCapsExceeded", {}) {}

const listedFiles = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const handle = yield* spawner.spawn(
    ChildProcess.make("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]),
  );
  const listed = yield* Stream.mkString(Stream.decodeText(handle.stdout));
  const code = yield* handle.exitCode;
  if (code !== 0) return yield* Effect.die(new Error(`git ls-files exited with ${code}`));
  return listed.split("\0").filter((path) => path.endsWith(".ts"));
}).pipe(Effect.scoped);

const checkLineCaps = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  let failed = false;
  for (const path of (yield* listedFiles).toSorted()) {
    if (!(yield* fs.exists(path))) continue;
    const problem = lineCapProblem(path, yield* fs.readFileString(path));
    if (problem === undefined) continue;
    failed = true;
    yield* Console.error(problem);
  }
  if (failed) return yield* new LineCapsExceeded();
});

if (import.meta.main)
  BunRuntime.runMain(checkLineCaps.pipe(Effect.provide(BunServices.layer)), {
    disableErrorReporting: true,
  });
