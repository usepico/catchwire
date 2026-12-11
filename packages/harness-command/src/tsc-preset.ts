import type { Diagnostic } from "@usepico/catchwire-protocol";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";
import { killTree } from "./process-tree.ts";
import { CannotRun, type Outcome } from "./serve.ts";
import { outputTail } from "./test-command.ts";

export const defaultTscCommand = ["tsc", "--noEmit", "--pretty", "false"] as const;

const linesPerStream = 9;

const tscError = /^(.+?)\((\d+),\d+\): (error TS\d+: .*)$/gmu;

export const diagnosticsOf = (output: string): ReadonlyArray<Diagnostic> =>
  [...output.matchAll(tscError)].map(([, file = "", line, message = ""]) => ({
    file,
    line: Number(line),
    message,
  }));

export const runTsc = (command: ReadonlyArray<string>) => () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const searchPath = yield* Config.String("PATH").pipe(Config.withDefault(""));
    const [executable = defaultTscCommand[0], ...args] = command;
    const handle = yield* spawner.spawn(
      ChildProcess.make(executable, args, {
        extendEnv: true,
        env: { PATH: `${path.resolve("node_modules", ".bin")}:${searchPath}` },
        detached: false,
      }),
    );
    const [stdout, stderr, code] = yield* Effect.all(
      [
        Stream.mkString(Stream.decodeText(handle.stdout)),
        Stream.mkString(Stream.decodeText(handle.stderr)),
        handle.exitCode,
      ],
      { concurrency: 3 },
    ).pipe(Effect.onInterrupt(() => killTree(handle)));
    const diagnostics = [...diagnosticsOf(stdout), ...diagnosticsOf(stderr)];
    if (diagnostics.length > 0)
      return { status: "failed", reason: "diagnostic", diagnostics } satisfies Outcome;
    if (code === 0) return { status: "passed" } satisfies Outcome;
    const tails = [stdout, stderr]
      .map((output) => outputTail(output, linesPerStream))
      .filter((tail) => tail !== "");
    return yield* new CannotRun({
      message: `the command exited with code ${code} and reported no diagnostic: ${tails.join("\n")}`,
    });
  }).pipe(
    Effect.scoped,
    Effect.mapError((error) =>
      error instanceof CannotRun ? error : new CannotRun({ message: error.message }),
    ),
  );
