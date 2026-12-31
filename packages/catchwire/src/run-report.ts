import type { Diagnostic, FailureReason } from "@usepico/catchwire-protocol";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import { diagnosticText } from "./diagnostic-catcher.ts";
import type { Unsolicited } from "./harness-process.ts";
import type { Assigned } from "./mutant-run.ts";
import { place, quoted, shownPath } from "./problem.ts";
import { type Checked, printProblems } from "./repo-check.ts";
import type { Planned } from "./selection.ts";
import { type Verdict, verdictKinds, verdictText } from "./verdict.ts";

export interface BaselineFailure {
  readonly entry: Assigned;
  readonly reason: FailureReason;
  readonly diagnostic: Diagnostic | undefined;
  readonly output: ReadonlyArray<string>;
}

export interface RunContext {
  readonly started: number;
  readonly dirty: boolean;
  readonly jobs: number;
  readonly cache?: true;
  readonly changed?: {
    readonly gained: number;
    readonly unmutated: number;
    readonly changed: number;
    readonly selected: number;
  };
}

export interface Reporter {
  readonly problems: (checked: Checked) => Effect.Effect<void>;
  readonly baselineFailures: (failures: ReadonlyArray<BaselineFailure>) => Effect.Effect<void>;
  readonly mutant: (entry: Assigned, verdict: Verdict, ms: number) => Effect.Effect<void>;
  readonly finished: (
    verdicts: ReadonlyArray<Verdict>,
    unsolicited: ReadonlyArray<Unsolicited>,
  ) => Effect.Effect<void>;
}

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;

export const duration = (ms: number): string => {
  if (ms < 59_950) return `${(ms / 1000).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
};

const dirtyNote = (dirty: boolean): string =>
  dirty ? "; the working tree has uncommitted changes, and the run included them" : "";

export const verdictLines = ({ mutant, catalog, line }: Planned, verdict: Verdict) => [
  `${place(catalog, line)}: ${quoted(mutant.id)}: ${verdictText(verdict)}`,
  ...(verdict.kind === "broken" ? verdict.stderr.map((stderr) => `  ${stderr}`) : []),
];

export const unsolicitedText = ({ line, more }: Unsolicited): string =>
  more === 0
    ? `wrote a line that answers no request: ${line}`
    : `wrote ${more + 1} lines that answer no request, the first: ${line}`;

const baselineFailureLines = ({
  entry: {
    mutant: { catcher },
  },
  reason,
  diagnostic,
  output,
}: BaselineFailure): ReadonlyArray<string> => [
  `${shownPath(catcher.test)}${"title" in catcher ? `: ${quoted(catcher.title)}` : ""}: fails on the unmutated source (${reason})`,
  ...(diagnostic === undefined ? [] : [`  ${diagnosticText(diagnostic)}`]),
  ...output.map((line) => (line === "" ? "" : `  ${line}`)),
];

const baselineSummary = (failures: number, dirty: boolean): string =>
  `${count(failures, "catcher")} ${failures === 1 ? "fails" : "fail"} on the unmutated source, so catchwire applied no mutant${dirtyNote(dirty)}`;

export const fromCache = (verdicts: ReadonlyArray<Verdict>): number =>
  verdicts.filter((verdict) => verdict.kind === "caught" && verdict.cached).length;

const runSummary = (
  verdicts: ReadonlyArray<Verdict>,
  ms: number,
  dirty: boolean,
  cache: boolean,
): string => {
  const cached = fromCache(verdicts);
  const counts = verdictKinds
    .map((kind) => ({ kind, n: verdicts.filter((verdict) => verdict.kind === kind).length }))
    .filter(({ n }) => n > 0)
    .map(({ kind, n }) => `${n} ${kind}`);
  return `${count(verdicts.length - cached, "mutant")} tested in ${duration(ms)}${cache ? `, ${cached} from the cache` : ""}${counts.length === 0 ? "" : `: ${counts.join(", ")}`}${dirtyNote(dirty)}`;
};

const printAll = (lines: ReadonlyArray<string>) =>
  Effect.forEach(lines, (line) => Console.log(line), { discard: true });

export const humanReporter = ({ started, dirty, cache }: RunContext): Reporter => ({
  problems: printProblems,
  baselineFailures: (failures) =>
    Effect.andThen(
      printAll(failures.flatMap(baselineFailureLines)),
      Console.log(baselineSummary(failures.length, dirty)),
    ),
  mutant: (entry, verdict) => printAll(verdictLines(entry, verdict)),
  finished: (verdicts, unsolicited) =>
    Effect.gen(function* () {
      yield* printAll(
        unsolicited.map((extra) => `harness ${quoted(extra.harness)} ${unsolicitedText(extra)}`),
      );
      const ms = (yield* Clock.currentTimeMillis) - started;
      yield* Console.log(runSummary(verdicts, ms, dirty, cache === true));
    }),
});
