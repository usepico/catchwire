import * as Cause from "effect/Cause";
import * as CliError from "effect/cli/CliError";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as Runtime from "effect/Runtime";
import { ProblemsFound } from "./check-command.ts";
import { ConfigInvalid } from "./repo-config.ts";

// 0: every catalog checks out. 1: the check ran and found problems. 2: no check ran, because
// catchwire.toml or the command line is unusable, or catchwire itself failed. ESLint and Ruff
// split their exit codes the same way.
const exitCodeOf = (cause: Cause.Cause<unknown>): number => {
  if (Cause.hasInterruptsOnly(cause)) return 130;
  const failure = Cause.squash(cause);
  if (failure instanceof ProblemsFound) return 1;
  if (CliError.isCliError(failure) && failure._tag === "ShowHelp")
    return failure.errors.length > 0 ? 2 : 0;
  return 2;
};

export const teardown: Runtime.Teardown = (exit, onExit) =>
  onExit(Exit.isSuccess(exit) ? 0 : exitCodeOf(exit.cause));

export const reported = (cause: Cause.Cause<unknown>) => {
  if (Cause.hasInterruptsOnly(cause)) return Effect.void;
  const failure = Cause.squash(cause);
  if (failure instanceof ProblemsFound || CliError.isCliError(failure)) return Effect.void;
  if (failure instanceof ConfigInvalid)
    return Effect.forEach(failure.problems, (problem) => Console.error(problem), {
      discard: true,
    });
  return Console.error(`catchwire: ${Cause.pretty(cause)}`);
};
