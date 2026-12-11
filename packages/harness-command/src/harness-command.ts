import * as Argument from "effect/cli/Argument";
import * as CliConfig from "effect/cli/CliConfig";
import * as Command from "effect/cli/Command";
import * as GlobalFlag from "effect/cli/GlobalFlag";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import packageJson from "../package.json" with { type: "json" };
import { serve } from "./serve.ts";
import * as NextestPreset from "./nextest-preset.ts";
import * as VitestPreset from "./vitest-preset.ts";

const vitest = Command.make(
  "vitest",
  { launcher: Argument.String("launcher").pipe(Argument.variadic()) },
  ({ launcher }) =>
    serve(VitestPreset.runVitest(launcher.length === 0 ? VitestPreset.defaultLauncher : launcher)),
).pipe(
  Command.withDescription(
    `Run each requested test with vitest and read its JUnit report. The launcher after -- starts vitest (default: ${VitestPreset.defaultLauncher.join(" ")}).`,
  ),
);

const nextest = Command.make(
  "nextest",
  { launcher: Argument.String("launcher").pipe(Argument.variadic()) },
  ({ launcher }) =>
    serve(
      NextestPreset.runNextest(launcher.length === 0 ? NextestPreset.defaultLauncher : launcher),
    ),
).pipe(
  Command.withDescription(
    `Run each requested Rust test with cargo-nextest in the package that holds its file, and read its JUnit report. The launcher after -- starts nextest (default: ${NextestPreset.defaultLauncher.join(" ")}).`,
  ),
);

const root = Command.make("catchwire-command").pipe(
  Command.withDescription(
    "A catchwire harness: it runs one test per request through a command and reads the JUnit report.",
  ),
  Command.withSubcommands([vitest, nextest]),
);

export const harnessCommand = Command.run(root, { version: packageJson.version }).pipe(
  Effect.tapErrorTag("CannotRun", (error) => Console.error(`catchwire-command: ${error.message}`)),
  Effect.provide(CliConfig.layer({ builtIns: [GlobalFlag.Help, GlobalFlag.Version] })),
);
