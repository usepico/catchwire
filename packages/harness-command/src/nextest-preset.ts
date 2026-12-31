import type { FailureReason, RunRequest } from "@usepico/catchwire-protocol";
import * as Effect from "effect/Effect";
import * as Toml from "effect/encoding/Toml";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { errorOf, type Failure, testCases } from "./junit-report.ts";
import { CannotRun, type Outcome } from "./serve.ts";
import { outputTail, runTestCommand } from "./test-command.ts";

export const defaultLauncher = ["cargo", "nextest", "run"] as const;

const encodeString = Schema.encodeSync(Schema.fromJsonString(Schema.String));

const literalMatcher = (title: string): string =>
  title.replace(/[^\w:]/gu, (character) => `\\u{${(character.codePointAt(0) ?? 0).toString(16)}}`);

const reasonOf = ({ type, text }: Failure): FailureReason =>
  type === "test timeout"
    ? "timeout"
    : /panicked at [^\n]*\nassertion/u.test(text)
      ? "assertion"
      : "thrown";

const decodePackage = Schema.decodeUnknownOption(
  Schema.Struct({ package: Schema.Struct({ name: Schema.String }) }),
);

const packageName = (manifest: string): Option.Option<string> =>
  Result.getSuccess(Toml.parse(manifest)).pipe(
    Option.flatMap(decodePackage),
    Option.map(({ package: { name } }) => name),
  );

const owningPackage = (test: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    for (let dir = path.dirname(test); ; dir = path.dirname(dir)) {
      const manifest = path.resolve(dir, "Cargo.toml");
      const text = yield* fs.readFileString(manifest).pipe(Effect.option);
      const name = Option.getOrUndefined(text.pipe(Option.flatMap(packageName)));
      if (name !== undefined) return { manifest, name };
      if (dir === path.dirname(dir))
        return yield* new CannotRun({
          message: `could not find a \`Cargo.toml\` with a \`[package]\` table in \`${path.dirname(test)}\` or any parent directory`,
        });
    }
  });

const outcomeOf = (xml: string, code: number, output: string): Outcome | CannotRun => {
  const cases = testCases(xml);
  const failure = cases.find(({ failure }) => failure !== undefined)?.failure;
  if (failure !== undefined)
    return { status: "failed", reason: reasonOf(failure), ...errorOf(failure) };
  if (code !== 0)
    return new CannotRun({
      message: `nextest exited with code ${code} and no failed test: ${outputTail(output)}`,
    });
  return { status: cases.length > 0 ? "passed" : "not-found" };
};

export const runNextest = (launcher: ReadonlyArray<string>) => (run: RunRequest["run"]) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { manifest, name } = yield* owningPackage(run.test);
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "catchwire-command-" });
    const report = path.join(dir, "junit.xml");
    const toolConfig = path.join(dir, "nextest.toml");
    yield* fs.writeFileString(
      toolConfig,
      `[profile.catchwire]\njunit.path = ${encodeString(report)}\n`,
    );
    const { code, output } = yield* runTestCommand(launcher, [
      "--target-dir",
      path.resolve("target", "catchwire"),
      "--manifest-path",
      manifest,
      "--package",
      name,
      "--tool-config-file",
      `catchwire:${toolConfig}`,
      "--profile",
      "catchwire",
      "--no-tests=pass",
      "--ignore-default-filter",
      "-E",
      run.title === undefined ? "all()" : `test(~${literalMatcher(run.title)})`,
    ]);
    const xml = yield* fs.readFileString(report).pipe(Effect.option);
    if (xml._tag === "None")
      return yield* new CannotRun({
        message: `nextest exited with code ${code} and wrote no JUnit report: ${outputTail(output)}`,
      });
    const outcome = outcomeOf(xml.value, code, output);
    return outcome instanceof CannotRun ? yield* outcome : outcome;
  }).pipe(
    Effect.scoped,
    Effect.mapError((error) =>
      error instanceof CannotRun ? error : new CannotRun({ message: error.message }),
    ),
  );
