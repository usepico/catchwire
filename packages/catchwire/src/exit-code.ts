import * as Cause from "effect/Cause";
import * as CliError from "effect/cli/CliError";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as Runtime from "effect/Runtime";
import { GitFailed } from "./git-change.ts";
import { HarnessVersionMismatch } from "./harness-process.ts";
import { protocolVersion } from "@usepico/catchwire-protocol";
import { quoted } from "./problem.ts";
import { ProblemsFound } from "./repo-check.ts";
import { ConfigInvalid } from "./repo-config.ts";
import { CopyFailed } from "./repo-copy.ts";
import { RunFailed } from "./run-command.ts";
import { UsageError } from "./selection.ts";

const exitCodeOf = (cause: Cause.Cause<unknown>): number => {
  if (Cause.hasInterruptsOnly(cause)) return 130;
  const failure = Cause.squash(cause);
  if (failure instanceof ProblemsFound || failure instanceof RunFailed) return 1;
  if (CliError.isCliError(failure) && failure._tag === "ShowHelp")
    return failure.errors.length > 0 ? 2 : 0;
  return 2;
};

export const teardown: Runtime.Teardown = (exit, onExit) =>
  onExit(Exit.isSuccess(exit) ? 0 : exitCodeOf(exit.cause));

export const reported = (cause: Cause.Cause<unknown>) => {
  if (Cause.hasInterruptsOnly(cause)) return Effect.void;
  const failure = Cause.squash(cause);
  if (failure instanceof ProblemsFound || failure instanceof RunFailed) return Effect.void;
  if (CliError.isCliError(failure)) return Effect.void;
  if (failure instanceof ConfigInvalid)
    return Effect.forEach(failure.problems, (problem) => Console.error(problem), {
      discard: true,
    });
  if (
    failure instanceof UsageError ||
    failure instanceof CopyFailed ||
    failure instanceof GitFailed
  )
    return Console.error(`catchwire: ${failure.message}`);
  if (failure instanceof HarnessVersionMismatch)
    return Console.error(
      `catchwire: harness ${quoted(failure.harness)} speaks protocol version ${failure.version}, and this catchwire speaks version ${protocolVersion}`,
    );
  return Console.error(`catchwire: ${Cause.pretty(cause)}`);
};
