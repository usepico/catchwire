import { Diagnostic, FailureReason } from "@usepico/catchwire-protocol";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Assigned } from "./mutant-run.ts";
import type { Problem } from "./problem.ts";
import { fromCache, type Reporter, type RunContext, unsolicitedText } from "./run-report.ts";
import { type Verdict, verdictDetail, verdictKinds } from "./verdict.ts";

const header = { catchwire: Schema.Literal(1) };

const JsonCatcher = Schema.Struct({
  harness: Schema.String,
  test: Schema.String,
  title: Schema.optionalKey(Schema.String),
  lines: Schema.optionalKey(Schema.Array(Schema.String)),
});

const MutantLine = Schema.Struct({
  ...header,
  kind: Schema.Literal("mutant"),
  catalog: Schema.String,
  line: Schema.optionalKey(Schema.Int),
  id: Schema.String,
  file: Schema.String,
  catcher: JsonCatcher,
  outcome: Schema.Literals(verdictKinds),
  reason: Schema.optionalKey(FailureReason),
  detail: Schema.String,
  output: Schema.optionalKey(Schema.Array(Schema.String)),
  ms: Schema.Finite,
  cached: Schema.optionalKey(Schema.Literal(true)),
});

const BaselineLine = Schema.Struct({
  ...header,
  kind: Schema.Literal("baseline"),
  catcher: JsonCatcher,
  reason: FailureReason,
  diagnostic: Schema.optionalKey(Diagnostic),
  output: Schema.optionalKey(Schema.Array(Schema.String)),
});

const ProblemLine = Schema.Struct({
  ...header,
  kind: Schema.Literal("problem"),
  file: Schema.optionalKey(Schema.String),
  line: Schema.optionalKey(Schema.Int),
  id: Schema.optionalKey(Schema.String),
  harness: Schema.optionalKey(Schema.String),
  message: Schema.String,
});

const UnmutatedLine = Schema.Struct({
  ...header,
  kind: Schema.Literal("unmutated"),
  file: Schema.String,
});

const SummaryLine = Schema.Struct({
  ...header,
  kind: Schema.Literal("summary"),
  mutants: Schema.Int,
  caught: Schema.Int,
  survived: Schema.Int,
  empty: Schema.Int,
  broken: Schema.Int,
  failing: Schema.Int,
  problems: Schema.Int,
  ms: Schema.Finite,
  jobs: Schema.Int,
  uncommitted: Schema.Boolean,
  cached: Schema.optionalKey(Schema.Int),
  gained: Schema.optionalKey(Schema.Int),
  unmutated: Schema.optionalKey(Schema.Int),
  changed: Schema.optionalKey(Schema.Int),
  selected: Schema.optionalKey(Schema.Int),
});

export const JsonLine = Schema.Union([
  MutantLine,
  BaselineLine,
  ProblemLine,
  UnmutatedLine,
  SummaryLine,
]);

const encodeLine = Schema.encodeSync(Schema.fromJsonString(JsonLine));

export const printJson = (line: typeof JsonLine.Type) => Console.log(encodeLine(line));

const catcherOf = (
  { harness, mutant: { catcher } }: Assigned,
  pins: "with lines" | "without lines",
): typeof JsonCatcher.Type => {
  const where = { harness, test: catcher.test };
  if ("title" in catcher) return { ...where, title: catcher.title };
  return pins === "with lines" && catcher.lines.length > 0
    ? { ...where, lines: catcher.lines }
    : where;
};

const mutantLine = (entry: Assigned, verdict: Verdict, ms: number): typeof MutantLine.Type => ({
  catchwire: 1,
  kind: "mutant",
  catalog: entry.catalog,
  ...(entry.line === undefined ? {} : { line: entry.line }),
  id: entry.mutant.id,
  file: entry.mutant.edits[0].file,
  catcher: catcherOf(entry, "with lines"),
  outcome: verdict.kind,
  ...(verdict.kind === "caught" ? { reason: verdict.reason } : {}),
  detail: verdictDetail(verdict),
  ...(verdict.kind === "broken" && verdict.stderr.length > 0 ? { output: verdict.stderr } : {}),
  ms,
  ...(verdict.kind === "caught" && verdict.cached ? { cached: true } : {}),
});

const problemLine = ({ file, line, mutant, message }: Problem): typeof ProblemLine.Type => ({
  catchwire: 1,
  kind: "problem",
  file,
  ...(line === undefined ? {} : { line }),
  ...(mutant === undefined ? {} : { id: mutant }),
  message,
});

export const jsonReporter = ({ started, dirty, jobs, cache, changed }: RunContext): Reporter => {
  const summary = (
    verdicts: ReadonlyArray<Verdict>,
    stops: { readonly failing?: number; readonly problems?: number },
  ) =>
    Effect.gen(function* () {
      const tally = (kind: Verdict["kind"]) =>
        verdicts.filter((verdict) => verdict.kind === kind).length;
      yield* printJson({
        catchwire: 1,
        kind: "summary",
        mutants: verdicts.length,
        caught: tally("caught"),
        survived: tally("survived"),
        empty: tally("empty"),
        broken: tally("broken"),
        failing: stops.failing ?? 0,
        problems: stops.problems ?? 0,
        ms: (yield* Clock.currentTimeMillis) - started,
        jobs,
        uncommitted: dirty,
        ...(cache ? { cached: fromCache(verdicts) } : {}),
        ...changed,
      });
    });
  return {
    problems: ({ problems }) =>
      Effect.andThen(
        Effect.forEach(problems, (problem) => printJson(problemLine(problem)), { discard: true }),
        summary([], { problems: problems.length }),
      ),
    baselineFailures: (failures) =>
      Effect.andThen(
        Effect.forEach(
          failures,
          ({ entry, reason, diagnostic, output }) =>
            printJson({
              catchwire: 1,
              kind: "baseline",
              catcher: catcherOf(entry, "without lines"),
              reason,
              ...(diagnostic === undefined ? {} : { diagnostic }),
              ...(output.length === 0 ? {} : { output }),
            }),
          { discard: true },
        ),
        summary([], { failing: failures.length }),
      ),
    mutant: (entry, verdict, ms) => printJson(mutantLine(entry, verdict, ms)),
    finished: (verdicts, unsolicited) =>
      Effect.andThen(
        Effect.forEach(
          unsolicited,
          (extra) =>
            printJson({
              catchwire: 1,
              kind: "problem",
              harness: extra.harness,
              message: unsolicitedText(extra),
            }),
          { discard: true },
        ),
        summary(verdicts, { problems: unsolicited.length }),
      ),
  };
};
