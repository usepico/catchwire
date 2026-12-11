import * as CliConfig from "effect/cli/CliConfig";
import * as CliOutput from "effect/cli/CliOutput";
import * as Command from "effect/cli/Command";
import * as GlobalFlag from "effect/cli/GlobalFlag";
import * as TerminalCapabilities from "effect/cli/TerminalCapabilities";
import * as Console from "effect/Console";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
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

const usageOnStderr = CliOutput.layerPresenter({
  present: (event) =>
    event._tag === "InvalidInvocation"
      ? Effect.gen(function* () {
          const context = yield* Effect.context<never>();
          const formatter =
            Context.getOrUndefined(context, CliOutput.Formatter) ??
            CliOutput.defaultFormatter({
              colors: Context.get(context, TerminalCapabilities.TerminalCapabilities).canColor,
            });
          yield* Console.error(formatter.formatHelpDoc(event.helpDoc));
          yield* Console.error(formatter.formatErrors(event.errors));
        })
      : CliOutput.defaultPresenter.present(event),
});

export const catchwire = Command.run(root, { version: packageJson.version }).pipe(
  Effect.onError(reported),
  Effect.provide(
    Layer.merge(
      CliConfig.layer({ builtIns: [GlobalFlag.Help, GlobalFlag.Version] }),
      usageOnStderr,
    ),
  ),
);
