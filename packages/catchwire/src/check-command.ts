import * as Command from "effect/cli/Command";
import * as Effect from "effect/Effect";
import { checkRepo, reportProblems } from "./repo-check.ts";
import { configFile, repoConfig } from "./repo-config.ts";

const check = Effect.gen(function* () {
  const { config, lineOf } = yield* repoConfig;
  yield* reportProblems(yield* checkRepo(".", config, lineOf));
});

export const checkCommand = Command.make("check", {}, () => check).pipe(
  Command.withDescription(
    `Check ${configFile} and every catalog it names without running a test: each find matches once, each id is unique, and each catcher's test exists and falls under one harness.`,
  ),
);
