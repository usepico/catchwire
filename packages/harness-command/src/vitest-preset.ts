import type { FailureReason, RunRequest } from "@usepico/catchwire-protocol";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";
import { type Failure, type TestCase, testCases } from "./junit-report.ts";
import { CannotRun, type Outcome } from "./serve.ts";
import { killTree } from "./process-tree.ts";

export const defaultLauncher = ["vitest", "run"] as const;

const literalPattern = (title: string): string => title.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

const reasonOf = (type: string): FailureReason =>
  type === "AssertionError"
    ? "assertion"
    : type === "TestTimeoutError" || type === "HookTimeoutError"
      ? "timeout"
      : "thrown";

const tail = (output: string): string => output.trim().split("\n").slice(-20).join("\n");

const keptBytes = 64 * 1024;

const lastBytes = (kept: Uint8Array, chunk: Uint8Array): Uint8Array => {
  const joined = new Uint8Array(kept.length + chunk.length);
  joined.set(kept);
  joined.set(chunk, kept.length);
  return joined.slice(-keptBytes);
};

const isContinuationByte = (byte: number | undefined): boolean =>
  byte !== undefined && (byte & 0xc0) === 0x80;

const fromCharacterStart = (bytes: Uint8Array): Uint8Array => {
  let start = 0;
  while (start < 3 && isContinuationByte(bytes[start])) start++;
  return bytes.subarray(start);
};

// vitest's file filter matches every path that starts with the requested one, so a run of
// src/add.test.ts reports the tests of src/add.test.tsx too.
const ofOtherFile = (requested: string, classname: string): boolean => {
  const parts = requested.split("/");
  return parts.some((_, index) => {
    const end = parts.slice(index).join("/");
    return classname !== end && classname.startsWith(end);
  });
};

// vitest reports a test file that fails to load as its only testcase, named after the file and
// timed 0. A failing hook gets a testcase named after its suite too, after the tests it skipped.
const loadErrorOf = (cases: ReadonlyArray<TestCase>): Failure | undefined => {
  const [only, ...others] = cases;
  return only !== undefined &&
    others.length === 0 &&
    only.name === only.classname &&
    only.seconds === 0
    ? only.failure
    : undefined;
};

export const outcomeOf = (
  cases: ReadonlyArray<TestCase>,
  run: {
    readonly title: string;
    readonly code: number;
    readonly output: string;
    readonly failedElsewhere: boolean;
  },
): Outcome | CannotRun => {
  const loadError = loadErrorOf(cases);
  const failure =
    loadError === undefined
      ? cases.find(({ failure }) => failure !== undefined)?.failure
      : undefined;
  if (failure !== undefined) return { status: "failed", reason: reasonOf(failure.type) };
  // vitest exits 0 when the title matches no test, so only the report tells passed from not run.
  if (loadError !== undefined || (run.code !== 0 && !run.failedElsewhere))
    return new CannotRun({
      message: `vitest exited with code ${run.code} and no failed test: ${loadError === undefined ? tail(run.output) : `${loadError.type}: ${loadError.message}`}`,
    });
  if (cases.some(({ skipped }) => !skipped)) return { status: "passed" };
  return { status: cases.some(({ name }) => name.includes(run.title)) ? "skipped" : "not-found" };
};

export const runVitest = (launcher: ReadonlyArray<string>) => (run: RunRequest["run"]) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const searchPath = yield* Config.String("PATH").pipe(Config.withDefault(""));
    const cwd = path.resolve(".");
    const report = path.join(
      yield* fs.makeTempDirectoryScoped({ prefix: "catchwire-command-" }),
      "junit.xml",
    );
    const [command = defaultLauncher[0], ...args] = launcher;
    const handle = yield* spawner.spawn(
      ChildProcess.make(
        command,
        [
          ...args,
          path.join(cwd, run.test),
          `--testNamePattern=${literalPattern(run.title)}`,
          "--reporter=junit",
          `--outputFile.junit=${report}`,
        ],
        {
          extendEnv: true,
          env: { PATH: `${path.join(cwd, "node_modules", ".bin")}:${searchPath}` },
          detached: false,
        },
      ),
    );
    const [outputBytes, code] = yield* Effect.all(
      [Stream.runFold(handle.all, () => new Uint8Array(), lastBytes), handle.exitCode],
      { concurrency: 2 },
    ).pipe(Effect.onInterrupt(() => killTree(handle)));
    const output = new TextDecoder().decode(fromCharacterStart(outputBytes));
    const xml = yield* fs.readFileString(report).pipe(Effect.option);
    if (xml._tag === "None")
      return yield* new CannotRun({
        message: `vitest exited with code ${code} and wrote no JUnit report: ${tail(output)}`,
      });
    const requested = path.join(cwd, run.test);
    const all = testCases(xml.value);
    const cases = all.filter(({ classname }) => !ofOtherFile(requested, classname));
    const failedElsewhere = all.some(
      ({ classname, failure }) => failure !== undefined && ofOtherFile(requested, classname),
    );
    const outcome = outcomeOf(cases, { title: run.title, code, output, failedElsewhere });
    return outcome instanceof CannotRun ? yield* outcome : outcome;
  }).pipe(
    Effect.scoped,
    Effect.mapError((error) =>
      error instanceof CannotRun ? error : new CannotRun({ message: error.message }),
    ),
  );
