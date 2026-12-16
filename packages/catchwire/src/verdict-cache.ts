import { FailureReason } from "@usepico/catchwire-protocol";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { quoted } from "./problem.ts";

const Entry = Schema.fromJsonString(
  Schema.Struct({ outcome: Schema.Literal("caught"), reason: FailureReason }),
);

const decodeEntry = Schema.decodeUnknownEffect(Entry);
const encodeEntry = Schema.encodeSync(Entry);

export const cacheDirectory = Effect.gen(function* () {
  const path = yield* Path.Path;
  const xdg = yield* Config.String("XDG_CACHE_HOME").pipe(Config.withDefault(""));
  return path.isAbsolute(xdg)
    ? path.join(xdg, "catchwire")
    : path.join(yield* Config.String("HOME"), ".cache", "catchwire");
});

const entryPath = (directory: string, key: string) =>
  Effect.map(Path.Path, (path) => path.join(directory, `${key}.json`));

export const cachedReason = (directory: string, key: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.readFileString(yield* entryPath(directory, key)).pipe(
      Effect.flatMap(decodeEntry),
      Effect.map(({ reason }): FailureReason | undefined => reason),
      Effect.orElseSucceed(() => undefined),
    );
  });

export const storeCaught = (directory: string, key: string, reason: FailureReason) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const entry = yield* entryPath(directory, key);
    const temporary = `${entry}.${process.pid}.tmp`;
    yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
    yield* fs.writeFileString(temporary, encodeEntry({ outcome: "caught", reason }));
    yield* fs.rename(temporary, entry);
  });

export const forgetVerdict = (directory: string, key: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const entry = yield* entryPath(directory, key);
    yield* fs
      .remove(entry, { force: true })
      .pipe(
        Effect.catch((error) =>
          Console.error(
            `catchwire: cannot remove the cache entry ${quoted(entry)}: ${error.message}\ncatchwire: delete it, or later runs report its mutant caught from the cache`,
          ),
        ),
      );
  });
