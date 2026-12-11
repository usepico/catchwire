import * as Effect from "effect/Effect";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";
import { killTree } from "./process-tree.ts";

export const outputTail = (output: string, lines = 20): string =>
  output.trim().split("\n").slice(-lines).join("\n");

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

export const runTestCommand = (
  [command = "", ...launcherArgs]: ReadonlyArray<string>,
  args: ReadonlyArray<string>,
  env: Readonly<Record<string, string>> = {},
) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(
      ChildProcess.make(command, [...launcherArgs, ...args], {
        extendEnv: true,
        env,
        detached: false,
      }),
    );
    const [outputBytes, code] = yield* Effect.all(
      [Stream.runFold(handle.all, () => new Uint8Array(), lastBytes), handle.exitCode],
      { concurrency: 2 },
    ).pipe(Effect.onInterrupt(() => killTree(handle)));
    return {
      code: Number(code),
      output: new TextDecoder().decode(fromCharacterStart(outputBytes)),
    };
  }).pipe(Effect.scoped);
