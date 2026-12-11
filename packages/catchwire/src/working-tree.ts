import * as Effect from "effect/Effect";
import { commandOutput } from "./command-output.ts";

export const hasUncommittedChanges = commandOutput([
  "git",
  "--no-optional-locks",
  "status",
  "--porcelain",
]).pipe(
  Effect.map(({ code, stdout }) => code === 0 && stdout !== ""),
  Effect.orElseSucceed(() => false),
);
