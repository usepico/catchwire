import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { place, type Problem, quoted } from "./problem.ts";
import { RepoGlob, SelectGlobs } from "./repo-path.ts";
import { issueFindings } from "./schema-issues.ts";
import { parseToml } from "./toml-document.ts";
import { utf8Text } from "./utf8-text.ts";

export const configFile = "catchwire.toml";

const strings = Schema.Array(Schema.NonEmptyString).check(Schema.isMinLength(1));

const globs = Schema.Array(RepoGlob).check(Schema.isMinLength(1));

const Harness = Schema.Struct({
  tests: globs,
  command: strings,
  timeout: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0.001))),
});

const Copy = Schema.Struct({ open: strings, close: strings });

const regexProblem = (pattern: string): string | undefined => {
  try {
    new RegExp(pattern, "gmu");
    return undefined;
  } catch (error) {
    return `${quoted(pattern)}: ${error instanceof Error ? error.message : String(error)}`;
  }
};

const Changed = Schema.Struct({
  source: globs,
  exclude: Schema.optionalKey(globs),
  ignore: Schema.optionalKey(
    Schema.Array(Schema.NonEmptyString.check(Schema.makeFilter(regexProblem))),
  ),
});

const RepoConfig = Schema.Struct({
  catalogs: globs,
  harness: Schema.Record(Schema.String, Harness),
  copy: Schema.optionalKey(Copy),
  changed: Schema.optionalKey(Changed),
  select: Schema.optionalKey(Schema.Struct({ always: SelectGlobs })),
});

export type RepoConfig = typeof RepoConfig.Type;

const decode = Schema.decodeUnknownResult(RepoConfig, {
  onExcessProperty: "error",
  errors: "all",
});

export class ConfigInvalid extends Schema.TaggedError<
  ConfigInvalid,
  { readonly brand: unique symbol }
>()("ConfigInvalid", {
  problems: Schema.Array(Schema.String),
}) {}

const invalid = (...problems: ReadonlyArray<Pick<Problem, "line" | "message">>) =>
  new ConfigInvalid({
    problems: problems.map(({ line, message }) => `${place(configFile, line)}: ${message}`),
  });

export const parseConfig = (bytes: Uint8Array) =>
  Effect.gen(function* () {
    const text = utf8Text(bytes);
    if (text === undefined) return yield* invalid({ message: "is not UTF-8 text" });
    const parsed = parseToml(text);
    if (Result.isFailure(parsed))
      return yield* invalid({ message: `not valid TOML: ${parsed.failure}` });
    const { value, lineOf } = parsed.success;
    const config = decode(value);
    if (Result.isFailure(config))
      return yield* invalid(
        ...issueFindings(config.failure.issue).map(({ key, message }) => ({
          line: lineOf(key),
          message,
        })),
      );
    return { config: config.success, lineOf };
  });

export const repoConfig = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const bytes = yield* fs.readFile(configFile).pipe(
    Effect.mapError((error) =>
      invalid({
        message:
          error.reason._tag === "NotFound"
            ? "not found in the current directory; run catchwire from the repo root"
            : error.message,
      }),
    ),
  );
  return yield* parseConfig(bytes);
});
