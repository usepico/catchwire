import type { Diagnostic, FailureReason } from "@usepico/catchwire-protocol";
import { diagnosticText } from "./diagnostic-catcher.ts";
import type { Unsolicited } from "./harness-process.ts";
import type { Catcher } from "./mutant.ts";
import { place, quoted, shownPath } from "./problem.ts";
import type { Planned } from "./selection.ts";
import { type Verdict, verdictKinds, verdictText } from "./verdict.ts";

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

export const unsolicitedLine = ({ harness, line, more }: Unsolicited): string =>
  more === 0
    ? `harness ${quoted(harness)} wrote a line that answers no request: ${line}`
    : `harness ${quoted(harness)} wrote ${more + 1} lines that answer no request, the first: ${line}`;

export const baselineFailureLines = (
  catcher: Catcher,
  reason: FailureReason,
  diagnostic: Diagnostic | undefined,
): ReadonlyArray<string> => [
  `${shownPath(catcher.test)}${"title" in catcher ? `: ${quoted(catcher.title)}` : ""}: fails on the unmutated source (${reason})`,
  ...(diagnostic === undefined ? [] : [`  ${diagnosticText(diagnostic)}`]),
];

export const baselineSummary = (failures: number, dirty: boolean): string =>
  `${count(failures, "catcher")} ${failures === 1 ? "fails" : "fail"} on the unmutated source, so catchwire applied no mutant${dirtyNote(dirty)}`;

export const runSummary = (
  verdicts: ReadonlyArray<Verdict>,
  ms: number,
  dirty: boolean,
): string => {
  const counts = verdictKinds
    .map((kind) => ({ kind, n: verdicts.filter((verdict) => verdict.kind === kind).length }))
    .filter(({ n }) => n > 0)
    .map(({ kind, n }) => `${n} ${kind}`);
  return `${count(verdicts.length, "mutant")} tested in ${duration(ms)}${counts.length === 0 ? "" : `: ${counts.join(", ")}`}${dirtyNote(dirty)}`;
};
