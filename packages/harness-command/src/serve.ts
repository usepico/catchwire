import {
  type Diagnostic,
  type FailureReason,
  HandshakeLine,
  protocolVersion,
  RunReplyLine,
  type RunRequest,
  RunRequestLine,
} from "@usepico/catchwire-protocol";
import type * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as PlatformError from "effect/PlatformError";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";

export class CannotRun extends Schema.TaggedError<CannotRun, { readonly brand: unique symbol }>()(
  "CannotRun",
  { message: Schema.String },
) {}

export type Outcome =
  | {
      readonly status: "failed";
      readonly reason: FailureReason;
      readonly diagnostics?: ReadonlyArray<Diagnostic>;
      readonly error?: string;
    }
  | { readonly status: "passed" | "skipped" | "not-found" };

const encodeHandshake = Schema.encodeSync(HandshakeLine);
const encodeReply = Schema.encodeSync(RunReplyLine);
const decodeRequest = Schema.decodeUnknownEffect(RunRequestLine);

const nextRequest = (lines: Queue.Dequeue<string, Cause.Done | PlatformError.PlatformError>) =>
  Queue.take(lines).pipe(Effect.option);

export const serve = <R>(
  runTest: (run: RunRequest["run"]) => Effect.Effect<Outcome, CannotRun, R>,
) =>
  Effect.gen(function* () {
    const stdio = yield* Stdio.Stdio;
    const lines = yield* Queue.unbounded<string, Cause.Done | PlatformError.PlatformError>();
    const closed = yield* Deferred.make<void>();
    yield* Console.log(encodeHandshake({ catchwire: protocolVersion }));
    yield* Stream.runIntoQueue(Stream.splitLines(Stream.decodeText(stdio.stdin)), lines).pipe(
      Effect.ensuring(Deferred.succeed(closed, undefined)),
      Effect.forkScoped,
    );
    for (
      let line = yield* nextRequest(lines);
      line._tag === "Some";
      line = yield* nextRequest(lines)
    ) {
      const request = yield* decodeRequest(line.value).pipe(
        Effect.mapError(
          (error) =>
            new CannotRun({ message: `not a run request: ${line.value}: ${error.message}` }),
        ),
      );
      const started = yield* Clock.currentTimeMillis;
      const outcome = yield* Effect.raceFirst(
        runTest(request.run),
        Effect.andThen(Deferred.await(closed), Effect.interrupt),
      );
      const ms = (yield* Clock.currentTimeMillis) - started;
      yield* Console.log(encodeReply({ id: request.id, ...outcome, ms }));
    }
  }).pipe(Effect.scoped);
