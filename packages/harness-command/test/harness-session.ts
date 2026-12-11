import { RunRequestLine } from "@usepico/catchwire-protocol";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

export const harnessMain = `${import.meta.dirname}/../src/main.ts`;
const catchwireMain = `${import.meta.dirname}/../../catchwire/src/main.ts`;
const workspaceModules = `${import.meta.dirname}/../../../node_modules`;

export const exampleRepo = (files: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ prefix: "catchwire-command-example-" }),
    );
    for (const [file, text] of Object.entries(files)) {
      yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true });
      yield* fs.writeFileString(path.join(root, file), text);
    }
    return root;
  });

export const vitestRepo = (files: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* exampleRepo({ "package.json": '{"type":"module"}', ...files });
    yield* fs.symlink(path.resolve(workspaceModules), path.join(root, "node_modules"));
    return root;
  });

const encodeRequest = Schema.encodeSync(RunRequestLine);
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

export const request = (id: number, test: string, title?: string): string =>
  encodeRequest({
    id,
    run: { test, ...(title === undefined ? {} : { title }), changed: [], timeoutMs: 60000 },
  });

export const parsed = (line: string | undefined): unknown =>
  line === undefined ? undefined : decodeJson(line);

// Starts catchwire-command in `cwd` and keeps its stdin open until `close`, as catchwire does.
export const harness = (cwd: string, args: ReadonlyArray<string> = ["vitest"]) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const stdin = yield* Queue.unbounded<string, Cause.Done>();
    const lines = yield* Queue.unbounded<string, Cause.Done | PlatformError.PlatformError>();
    const handle = yield* spawner.spawn(
      ChildProcess.make("bun", [harnessMain, ...args], {
        cwd,
        stdin: Stream.encodeText(Stream.fromQueue(stdin)),
        forceKillAfter: "1 second",
      }),
    );
    yield* Stream.runIntoQueue(Stream.splitLines(Stream.decodeText(handle.stdout)), lines).pipe(
      Effect.forkScoped,
    );
    const stderr = yield* Stream.mkString(Stream.decodeText(handle.stderr)).pipe(Effect.forkScoped);
    const line = Queue.take(lines).pipe(Effect.orElseSucceed(() => undefined));
    return {
      line,
      send: (text: string) => Queue.offer(stdin, `${text}\n`),
      close: Effect.gen(function* () {
        yield* Queue.end(stdin);
        const code = Number(yield* handle.exitCode);
        return { code, stderr: yield* Fiber.join(stderr) };
      }),
    };
  });

export const running = (pids: ReadonlyArray<number>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const alive: number[] = [];
    for (const pid of pids) {
      const handle = yield* spawner.spawn(ChildProcess.make("ps", ["-p", String(pid)]));
      yield* Stream.runDrain(handle.stdout);
      if (Number(yield* handle.exitCode) === 0) alive.push(pid);
    }
    return alive;
  }).pipe(Effect.scoped);

// Kills `pid` and ignores the outcome, for a test's cleanup of a process it expects gone.
export const killed = (pid: number) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(ChildProcess.make("kill", ["-KILL", String(pid)]));
    yield* Stream.runDrain(handle.all);
    yield* handle.exitCode;
  }).pipe(Effect.scoped, Effect.ignore);

export const harnessCommand: ReadonlyArray<string> = ["bun", harnessMain, "vitest"];

export const nextestCommand: ReadonlyArray<string> = ["bun", harnessMain, "nextest"];

// Starts the catchwire CLI in `cwd` with its own TMPDIR, so the run's copy stays out of other tests.
export const startCatchwireRun = (cwd: string, tmp: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    return yield* spawner.spawn(
      ChildProcess.make("bun", [catchwireMain, "run"], {
        cwd,
        env: { TMPDIR: tmp },
        extendEnv: true,
        forceKillAfter: "1 second",
      }),
    );
  });

export const catchwireRun = (cwd: string, tmp: string) =>
  Effect.gen(function* () {
    const handle = yield* startCatchwireRun(cwd, tmp);
    const [stdout, stderr] = yield* Effect.all(
      [
        Stream.mkString(Stream.decodeText(handle.stdout)),
        Stream.mkString(Stream.decodeText(handle.stderr)),
      ],
      { concurrency: 2 },
    );
    return { code: Number(yield* handle.exitCode), stdout, stderr };
  }).pipe(Effect.scoped);

const processGroups = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const handle = yield* spawner.spawn(ChildProcess.make("ps", ["-axo", "pgid=,command="]));
  const listed = yield* Stream.mkString(Stream.decodeText(handle.stdout));
  yield* handle.exitCode;
  return listed
    .split("\n")
    .map((line) => /^\s*(\d+) (.*)$/u.exec(line))
    .flatMap((match) =>
      match?.[1] === undefined ? [] : [{ pgid: Number(match[1]), command: match[2] ?? "" }],
    );
}).pipe(Effect.scoped);

// Runs `effect` while it records the process group of every process whose command line holds
// `marker`, and returns those groups with the processes still in them afterwards.
export const groupsLeftBy = <A, E, R>(marker: string, effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const seen = new Set<number>();
    const watch = yield* Effect.forever(
      Effect.gen(function* () {
        for (const { pgid, command } of yield* processGroups)
          if (command.includes(marker)) seen.add(pgid);
        yield* Effect.sleep("100 millis");
      }),
    ).pipe(Effect.forkScoped);
    const result = yield* effect;
    yield* Fiber.interrupt(watch);
    const left = (yield* processGroups).filter(({ pgid }) => seen.has(pgid));
    return { result, seen: [...seen], left };
  }).pipe(Effect.scoped);
