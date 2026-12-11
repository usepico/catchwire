import type { Diagnostic, RunReply } from "@usepico/catchwire-protocol";
import type { Files, TestFile } from "./files.ts";
import type { DiagnosticCatcher } from "./mutant.ts";
import { type Finding, quoted, shownPath } from "./problem.ts";
import { isOutsideRoot, normalizedPath } from "./repo-path.ts";
import type { Verdict } from "./verdict.ts";

const linesEqualTo = (text: string, pin: string): ReadonlyArray<number> =>
  text.split(/\r?\n/u).flatMap((line, index) => (line === pin ? [index + 1] : []));

export const pinProblems = (
  { test, lines: pins }: DiagnosticCatcher,
  state: TestFile,
  files: Files,
): ReadonlyArray<Finding> => {
  if (pins.length === 0) return [];
  if (state === "directory")
    return [
      {
        key: ["catcher", "lines"],
        message: `the catcher's test ${shownPath(test)} is a directory, so it has no lines to pin`,
      },
    ];
  const source = files.sources.get(test) ?? { problem: "does not exist" };
  if ("problem" in source)
    return [
      {
        key: ["catcher", "lines"],
        message: `the catcher's test ${shownPath(test)} ${source.problem}`,
      },
    ];
  return pins.flatMap((pin, index) => {
    const count = linesEqualTo(source.text, pin).length;
    return count === 1
      ? []
      : [
          {
            key: ["catcher", "lines", index],
            message: `the pinned line ${quoted(pin)} matches ${count} lines in ${shownPath(test)}`,
          },
        ];
  });
};

export const diagnosticText = ({ file, line, message }: Diagnostic): string =>
  `${shownPath(file)}:${line}: ${message}`;

export const diagnosticsOf = (
  reply: Extract<RunReply, { readonly status: "failed" }>,
): ReadonlyArray<Diagnostic> =>
  (reply.diagnostics ?? []).map((diagnostic) => ({
    ...diagnostic,
    file: normalizedPath(diagnostic.file),
  }));

const isUnder = (file: string, test: string): boolean =>
  !isOutsideRoot(file) && (test === "." || file === test || file.startsWith(`${test}/`));

export const diagnosticVerdict = (
  { test, lines: pins }: DiagnosticCatcher,
  reply: Extract<RunReply, { readonly status: "failed" }>,
  testText: string,
): Verdict => {
  const diagnostics = diagnosticsOf(reply);
  const under = diagnostics.filter(({ file }) => isUnder(file, test));
  const [first] = under;
  if (first === undefined) {
    const [elsewhere] = diagnostics;
    return {
      kind: "broken",
      why:
        elsewhere === undefined
          ? `the harness reported a failure (${reply.reason}) without a diagnostic`
          : `every diagnostic lands outside ${shownPath(test)}, the first at ${diagnosticText(elsewhere)}`,
      stderr: [],
    };
  }
  const missed = pins.find((pin) => {
    const [line] = linesEqualTo(testText, pin);
    return !under.some((diagnostic) => diagnostic.file === test && diagnostic.line === line);
  });
  return missed === undefined
    ? { kind: "caught", reason: reply.reason }
    : {
        kind: "survived",
        why: `no diagnostic on the pinned line ${quoted(missed)}; the first in ${shownPath(test)} is at ${diagnosticText(first)}`,
      };
};
