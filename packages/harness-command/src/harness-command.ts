import * as Argument from "effect/cli/Argument";
import * as CliConfig from "effect/cli/CliConfig";
import * as Command from "effect/cli/Command";
import * as GlobalFlag from "effect/cli/GlobalFlag";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import packageJson from "../package.json" with { type: "json" };
import { serve } from "./serve.ts";
import { defaultLauncher, runVitest } from "./vitest-preset.ts";

const vitest = Command.make(
  "vitest",
  { launcher: Argument.String("launcher").pipe(Argument.variadic()) },
  ({ launcher }) => serve(runVitest(launcher.length === 0 ? defaultLauncher : launcher)),
).pipe(
  Command.withDescription(
    `Run each requested test with vitest and read its JUnit report. The launcher after -- starts vitest (default: ${defaultLauncher.join(" ")}).`,
  ),
);

const root = Command.make("catchwire-command").pipe(
  Command.withDescription(
    "A catchwire harness: it runs one test per request through a command and reads the JUnit report.",
  ),
  Command.withSubcommands([vitest]),
);

export const harnessCommand = Command.run(root, { version: packageJson.version }).pipe(
  Effect.tapErrorTag("CannotRun", (error) => Console.error(`catchwire-command: ${error.message}`)),
  Effect.provide(CliConfig.layer({ builtIns: [GlobalFlag.Help, GlobalFlag.Version] })),
);
