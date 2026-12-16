import type { FailureReason } from "@usepico/catchwire-protocol";
import { diagnosticVerdict } from "./diagnostic-catcher.ts";
import type { RunResult } from "./harness-process.ts";
import type { Catcher } from "./mutant.ts";

export type Verdict =
  | { readonly kind: "caught"; readonly reason: FailureReason; readonly cached?: true }
  | { readonly kind: "survived"; readonly why: string }
  | { readonly kind: "empty"; readonly status: "skipped" | "not-found" }
  | { readonly kind: "broken"; readonly why: string; readonly stderr: ReadonlyArray<string> };

export type VerdictKind = Verdict["kind"];

export const verdictKinds: ReadonlyArray<VerdictKind> = ["caught", "survived", "empty", "broken"];

export const verdictOf = (catcher: Catcher, result: RunResult, testText: string): Verdict => {
  if ("broken" in result) return { kind: "broken", why: result.broken, stderr: result.stderr };
  const { reply } = result;
  switch (reply.status) {
    case "failed":
      return "lines" in catcher
        ? diagnosticVerdict(catcher, reply, testText)
        : { kind: "caught", reason: reply.reason };
    case "passed":
      return {
        kind: "survived",
        why: "lines" in catcher ? "the harness reported no diagnostic" : "every test passed",
      };
    case "skipped":
    case "not-found":
      return { kind: "empty", status: reply.status };
  }
};

export const verdictDetail = (verdict: Verdict): string => {
  switch (verdict.kind) {
    case "caught":
      return verdict.reason;
    case "survived":
    case "broken":
      return verdict.why;
    case "empty":
      return verdict.status === "not-found"
        ? "no test matches the catcher's title"
        : "the catcher's test is skipped";
  }
};

export const verdictText = (verdict: Verdict): string =>
  `${verdict.kind} (${verdictDetail(verdict)})${verdict.kind === "caught" && verdict.cached ? ", from the cache" : ""}`;
