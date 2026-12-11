import * as CliConfig from "effect/cli/CliConfig";
import * as Command from "effect/cli/Command";
import * as GlobalFlag from "effect/cli/GlobalFlag";
import * as Effect from "effect/Effect";
import packageJson from "../package.json" with { type: "json" };
import { changedCommand } from "./changed-command.ts";
import { checkCommand } from "./check-command.ts";
import { diffCommand } from "./diff-command.ts";
import { reported } from "./exit-code.ts";
import { runCommand } from "./run-command.ts";

const root = Command.make("catchwire").pipe(
  Command.withDescription(
    "Hand-written mutation testing: each mutant names a behavior and the test that must catch it.",
  ),
  Command.withSubcommands([checkCommand, runCommand, changedCommand, diffCommand]),
);

export const catchwire = Command.run(root, { version: packageJson.version }).pipe(
  Effect.onError(reported),
  Effect.provide(CliConfig.layer({ builtIns: [GlobalFlag.Help, GlobalFlag.Version] })),
);
