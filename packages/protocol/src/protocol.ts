import * as Schema from "effect/Schema";

export const protocolVersion = 1;

export const Handshake = Schema.Struct({ catchwire: Schema.Int });

export const RunRequest = Schema.Struct({
  id: Schema.Int,
  run: Schema.Struct({
    test: Schema.String,
    title: Schema.String,
    changed: Schema.Array(Schema.String),
    timeoutMs: Schema.Int,
  }),
});

export type RunRequest = typeof RunRequest.Type;

export const FailureReason = Schema.Literals(["assertion", "thrown", "timeout"]);

export type FailureReason = typeof FailureReason.Type;

export const RunReply = Schema.Union([
  Schema.Struct({
    id: Schema.Int,
    status: Schema.Literal("failed"),
    reason: FailureReason,
    ms: Schema.Finite,
  }),
  Schema.Struct({
    id: Schema.Int,
    status: Schema.Literals(["passed", "skipped", "not-found"]),
    ms: Schema.Finite,
  }),
]);

export type RunReply = typeof RunReply.Type;

export const HandshakeLine = Schema.fromJsonString(Handshake);
export const RunRequestLine = Schema.fromJsonString(RunRequest);
export const RunReplyLine = Schema.fromJsonString(RunReply);
