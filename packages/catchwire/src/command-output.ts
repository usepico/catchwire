import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as PlatformError from "effect/PlatformError";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";

export interface CommandOutput<Stdout> {
  readonly code: number;
  readonly stdout: Stdout;
  readonly stderr: string;
}

type Output = Stream.Stream<Uint8Array, PlatformError.PlatformError>;

const text = (stream: Output) => Stream.mkString(Stream.decodeText(stream));

const spawned = <Stdout>(
  argv: ReadonlyArray<string>,
  cwd: string | undefined,
  read: (stream: Output) => Effect.Effect<Stdout, PlatformError.PlatformError>,
) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const [command = "", ...args] = argv;
    const handle = yield* spawner.spawn(
      ChildProcess.make(command, args, { cwd, forceKillAfter: Duration.seconds(1) }),
    );
    const [stdout, stderr, code] = yield* Effect.all(
      [read(handle.stdout), text(handle.stderr), handle.exitCode],
      { concurrency: 3 },
    );
    return { code: Number(code), stdout, stderr } satisfies CommandOutput<Stdout>;
  }).pipe(Effect.scoped);

export const commandOutput = (argv: ReadonlyArray<string>, cwd?: string) =>
  spawned(argv, cwd, text);

export const commandBytes = (argv: ReadonlyArray<string>, cwd?: string) =>
  spawned(argv, cwd, Stream.mkUint8Array);
