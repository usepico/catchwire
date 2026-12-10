import * as Command from "effect/cli/Command";
import * as Effect from "effect/Effect";
import packageJson from "../package.json" with { type: "json" };
import { checkCommand } from "./check-command.ts";
import { reported } from "./exit-code.ts";

const root = Command.make("catchwire").pipe(
  Command.withDescription(
    "Hand-written mutation testing: each mutant names a behavior and the test that must catch it.",
  ),
  Command.withSubcommands([checkCommand]),
);

export const catchwire = Command.run(root, { version: packageJson.version }).pipe(
  Effect.onError(reported),
);
