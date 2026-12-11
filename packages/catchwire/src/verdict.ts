import type { FailureReason } from "@usepico/catchwire-protocol";
import type { RunResult } from "./harness-process.ts";

export type Verdict =
  | { readonly kind: "caught"; readonly reason: FailureReason }
  | { readonly kind: "survived" }
  | { readonly kind: "empty"; readonly status: "skipped" | "not-found" }
  | { readonly kind: "broken"; readonly why: string; readonly stderr: ReadonlyArray<string> };

export type VerdictKind = Verdict["kind"];

export const verdictKinds: ReadonlyArray<VerdictKind> = ["caught", "survived", "empty", "broken"];

export const verdictOf = (result: RunResult): Verdict => {
  if ("broken" in result) return { kind: "broken", why: result.broken, stderr: result.stderr };
  const { reply } = result;
  switch (reply.status) {
    case "failed":
      return { kind: "caught", reason: reply.reason };
    case "passed":
      return { kind: "survived" };
    case "skipped":
    case "not-found":
      return { kind: "empty", status: reply.status };
  }
};

export const verdictText = (verdict: Verdict): string => {
  switch (verdict.kind) {
    case "caught":
      return `caught (${verdict.reason})`;
    case "survived":
      return "survived (every test passed)";
    case "empty":
      return verdict.status === "not-found"
        ? "empty (no test matches the catcher's title)"
        : "empty (the catcher's test is skipped)";
    case "broken":
      return `broken (${verdict.why})`;
  }
};
