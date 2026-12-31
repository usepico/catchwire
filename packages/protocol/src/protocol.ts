import * as Schema from "effect/Schema";

export const protocolVersion = 1;

export const Handshake = Schema.Struct({ catchwire: Schema.Int });

export const RunRequest = Schema.Struct({
  id: Schema.Int,
  run: Schema.Struct({
    test: Schema.String,
    title: Schema.optionalKey(Schema.String),
    changed: Schema.Array(Schema.String),
    timeoutMs: Schema.Int,
  }),
});

export type RunRequest = typeof RunRequest.Type;

export const FailureReason = Schema.Literals(["assertion", "thrown", "timeout", "diagnostic"]);

export type FailureReason = typeof FailureReason.Type;

export const Diagnostic = Schema.Struct({
  file: Schema.String,
  line: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  message: Schema.String,
});

export type Diagnostic = typeof Diagnostic.Type;

export const RunReply = Schema.Union([
  Schema.Struct({
    id: Schema.Int,
    status: Schema.Literal("failed"),
    reason: FailureReason,
    diagnostics: Schema.optionalKey(Schema.Array(Diagnostic)),
    error: Schema.optionalKey(Schema.String),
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
