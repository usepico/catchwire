import {
  HandshakeLine,
  protocolVersion,
  type RunReply,
  RunReplyLine,
  type RunRequest,
  RunRequestLine,
} from "@usepico/catchwire-protocol";
import type * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import type * as PlatformError from "effect/PlatformError";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { descendants, killAll } from "./process-tree.ts";

export interface HarnessSpec {
  readonly name: string;
  readonly command: ReadonlyArray<string>;
  readonly timeoutMs: number;
}

export interface Broken {
  readonly broken: string;
  readonly stderr: ReadonlyArray<string>;
}

export interface Unsolicited {
  readonly harness: string;
  readonly line: string;
  readonly more: number;
}

export type RunResult = { readonly reply: RunReply } | Broken;

export class HarnessVersionMismatch extends Schema.TaggedError<
  HarnessVersionMismatch,
  { readonly brand: unique symbol }
>()("HarnessVersionMismatch", { harness: Schema.String, version: Schema.Int }) {}

interface Live {
  readonly scope: Scope.Closeable;
  readonly handle: ChildProcessSpawner.ChildProcessHandle;
  readonly stdin: Queue.Queue<string, Cause.Done>;
  readonly lines: Queue.Queue<string, Cause.Done | PlatformError.PlatformError>;
  readonly stderr: Fiber.Fiber<void>;
  readonly stderrTail: Array<string>;
}

const grace = Duration.seconds(1);
const stderrTailLines = 20;

const decodeHandshake = Schema.decodeUnknownOption(HandshakeLine);
const decodeReply = Schema.decodeUnknownOption(RunReplyLine);
const encodeRequest = Schema.encodeSync(RunRequestLine);

const clipped = (line: string): string => (line.length > 200 ? `${line.slice(0, 200)}...` : line);

const nextLine = (live: Live, timeoutMs: number) =>
  Queue.take(live.lines).pipe(
    Effect.map((line): { readonly line: string } | "closed" => ({ line })),
    Effect.orElseSucceed(() => "closed" as const),
    Effect.timeoutOption(Duration.millis(timeoutMs)),
  );

// A descendant in a process group of its own escapes the group kill, so the tree is read before.
const closeTree = <A, E, R>(live: Live, before: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const tree = yield* descendants(live.handle.pid);
    const result = yield* before;
    yield* Scope.close(live.scope, Exit.void);
    yield* killAll(tree);
    return result;
  }).pipe(Effect.uninterruptible);

const stop = (live: Live, broken: string) =>
  closeTree(live, Effect.succeed({ broken, stderr: [...live.stderrTail] } satisfies Broken));

const exited = (live: Live, before: string) =>
  Effect.gen(function* () {
    const code = yield* live.handle.exitCode.pipe(Effect.timeoutOption(grace), Effect.option);
    yield* Fiber.join(live.stderr).pipe(Effect.timeoutOption(grace));
    const how = Option.flatten(code).pipe(
      Option.match({
        onNone: () => "closed its output",
        onSome: (exitCode) => `exited with code ${exitCode}`,
      }),
    );
    return yield* stop(live, `the harness ${how} ${before}`);
  });

const silent = (live: Live, timeoutMs: number, what: string) =>
  stop(live, `the harness sent no ${what} within ${timeoutMs / 1000}s, so catchwire stopped it`);

const awaitHandshake = (live: Live, spec: HarnessSpec) =>
  Effect.gen(function* () {
    const first = yield* nextLine(live, spec.timeoutMs);
    if (Option.isNone(first)) return yield* silent(live, spec.timeoutMs, "handshake");
    if (first.value === "closed") return yield* exited(live, "before its handshake");
    const handshake = decodeHandshake(first.value.line);
    if (Option.isNone(handshake))
      return yield* stop(
        live,
        `the harness's first line is not a catchwire handshake: ${clipped(first.value.line)}`,
      );
    if (handshake.value.catchwire !== protocolVersion)
      return yield* new HarnessVersionMismatch({
        harness: spec.name,
        version: handshake.value.catchwire,
      });
    return live;
  });

const start = (spec: HarnessSpec, cwd: string) =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const stdin = yield* Queue.unbounded<string, Cause.Done>();
      const lines = yield* Queue.unbounded<string, Cause.Done | PlatformError.PlatformError>();
      const [command = "", ...args] = spec.command;
      const spawned = yield* spawner
        .spawn(
          ChildProcess.make(command, args, {
            cwd,
            stdin: Stream.encodeText(Stream.fromQueue(stdin)),
            forceKillAfter: grace,
          }),
        )
        .pipe(Scope.provide(scope), Effect.result);
      if (spawned._tag === "Failure") {
        yield* Scope.close(scope, Exit.void);
        return {
          broken: `catchwire could not start the harness: ${spawned.failure.message}`,
          stderr: [],
        } satisfies Broken;
      }
      const handle = spawned.success;
      yield* Stream.runIntoQueue(Stream.splitLines(Stream.decodeText(handle.stdout)), lines).pipe(
        Effect.forkIn(scope),
      );
      const stderrTail: Array<string> = [];
      const stderr = yield* Stream.splitLines(Stream.decodeText(handle.stderr)).pipe(
        Stream.runForEach((line) =>
          Effect.sync(() => {
            stderrTail.push(line);
            if (stderrTail.length > stderrTailLines) stderrTail.shift();
          }),
        ),
        Effect.ignore,
        Effect.forkIn(scope),
      );
      const live: Live = { scope, handle, stdin, lines, stderr, stderrTail };
      return yield* restore(awaitHandshake(live, spec)).pipe(
        Effect.onError(() => closeTree(live, Effect.void)),
      );
    }),
  );

const unsolicited = (line: string) =>
  `the harness wrote a line that answers no request: ${clipped(line)}`;

const shutdown = (live: Live) =>
  closeTree(
    live,
    Effect.gen(function* () {
      yield* Queue.end(live.stdin);
      yield* live.handle.exitCode.pipe(Effect.timeoutOption(grace), Effect.ignore);
      const deadline = (yield* Clock.currentTimeMillis) + Duration.toMillis(grace);
      const extra: string[] = [];
      for (;;) {
        const left = deadline - (yield* Clock.currentTimeMillis);
        const next = left > 0 ? yield* nextLine(live, left) : Option.none();
        if (Option.isNone(next) || next.value === "closed") break;
        extra.push(next.value.line);
      }
      return extra;
    }),
  );

const isBroken = (value: Live | Broken): value is Broken => "broken" in value;

export const harnessProcesses = (cwd: string, specs: ReadonlyMap<string, HarnessSpec>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const withSpawner = Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner);
    const running = yield* Effect.acquireRelease(
      Effect.sync(() => new Map<string, Live>()),
      (lives) => withSpawner(Effect.forEach(lives.values(), shutdown, { discard: true })),
    );
    let nextId = 1;

    const ready = (name: string) =>
      Effect.gen(function* () {
        const live = running.get(name);
        if (live !== undefined) {
          const extra = yield* Queue.poll(live.lines);
          if (Option.isNone(extra)) return live;
          running.delete(name);
          return yield* stop(live, unsolicited(extra.value));
        }
        const spec = specs.get(name);
        if (spec === undefined) return yield* Effect.die(`no harness named ${name}`);
        const started = yield* start(spec, cwd);
        if (!isBroken(started)) running.set(name, started);
        return started;
      }).pipe(withSpawner);

    const failed = <R>(name: string, broken: Effect.Effect<Broken, never, R>) =>
      Effect.tap(broken, () => Effect.sync(() => running.delete(name)));

    const run = (name: string, request: Omit<RunRequest, "id">) =>
      Effect.gen(function* () {
        const live = yield* ready(name);
        if (isBroken(live)) return live;
        const { timeoutMs } = request.run;
        const id = nextId++;
        yield* Queue.offer(live.stdin, `${encodeRequest({ id, ...request })}\n`);
        const next = yield* nextLine(live, timeoutMs);
        if (Option.isNone(next)) return yield* failed(name, silent(live, timeoutMs, "reply"));
        if (next.value === "closed") return yield* failed(name, exited(live, "before replying"));
        const reply = decodeReply(next.value.line);
        if (Option.isNone(reply))
          return yield* failed(
            name,
            stop(
              live,
              `the harness replied with a line that is not a reply: ${clipped(next.value.line)}`,
            ),
          );
        if (reply.value.id !== id)
          return yield* failed(
            name,
            stop(live, `the harness replied to request ${reply.value.id}, not to request ${id}`),
          );
        return { reply: reply.value } satisfies RunResult;
      }).pipe(withSpawner);

    const close = Effect.gen(function* () {
      const extra: Array<Unsolicited> = [];
      for (const [name, live] of running) {
        running.delete(name);
        const [first, ...rest] = yield* shutdown(live);
        if (first !== undefined)
          extra.push({ harness: name, line: clipped(first), more: rest.length });
      }
      return extra;
    }).pipe(withSpawner);

    return {
      ready: (name: string) =>
        Effect.map(ready(name), (live) => (isBroken(live) ? live : undefined)),
      run,
      close,
    };
  });
