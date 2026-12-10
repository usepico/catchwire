import * as Toml from "effect/encoding/Toml";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { RepoGlob } from "./repo-path.ts";
import { issueMessages } from "./schema-issues.ts";
import { utf8Text } from "./utf8-text.ts";

export const configFile = "catchwire.toml";

const strings = Schema.Array(Schema.NonEmptyString).check(Schema.isMinLength(1));

const globs = Schema.Array(RepoGlob).check(Schema.isMinLength(1));

const Harness = Schema.Struct({ tests: globs, command: strings });

const RepoConfig = Schema.Struct({
  catalogs: globs,
  harness: Schema.Record(Schema.String, Harness),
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

const invalid = (...problems: ReadonlyArray<string>) =>
  new ConfigInvalid({ problems: problems.map((problem) => `${configFile}: ${problem}`) });

export const repoConfig = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const bytes = yield* fs
    .readFile(configFile)
    .pipe(
      Effect.mapError((error) =>
        invalid(
          error.reason._tag === "NotFound"
            ? "not found in the current directory; run catchwire from the repo root"
            : error.message,
        ),
      ),
    );
  const text = utf8Text(bytes);
  if (text === undefined) return yield* invalid("is not UTF-8 text");
  const parsed = Toml.parse(text);
  if (Result.isFailure(parsed)) return yield* invalid(`not valid TOML: ${parsed.failure.message}`);
  const config = decode(parsed.success);
  if (Result.isFailure(config)) return yield* invalid(...issueMessages(config.failure.issue));
  return config.success;
});
