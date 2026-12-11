import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { commandOutput } from "./command-output.ts";

const Entry = Schema.Struct({
  pid: Schema.Int,
  name: Schema.String,
  close: Schema.Array(Schema.String),
  cwd: Schema.String,
});

export type CopyEntry = typeof Entry.Type;

const EntryJson = Schema.fromJsonString(Entry);
const encodeEntry = Schema.encodeEffect(EntryJson);
const decodeEntry = Schema.decodeUnknownEffect(EntryJson);

export const temporaryDirectory = Config.String("TMPDIR").pipe(Config.withDefault("/tmp"));

const ledger = Effect.gen(function* () {
  const path = yield* Path.Path;
  return path.join(yield* temporaryDirectory, "catchwire-copies");
});

const entryFile = (name: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    return path.join(yield* ledger, `${name}.json`);
  });

export const recordCopy = (entry: CopyEntry) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = yield* entryFile(entry.name);
    yield* fs.makeDirectory(yield* ledger, { recursive: true });
    yield* fs.writeFileString(`${file}.tmp`, yield* encodeEntry(entry));
    yield* fs.rename(`${file}.tmp`, file);
  });

export const closeCopy = (entry: CopyEntry) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const closed = yield* commandOutput(entry.close, entry.cwd).pipe(
      Effect.map(({ code, stderr }) => (code === 0 ? undefined : stderr.trim())),
      Effect.catch((error) => Effect.succeed(error.message)),
    );
    if (closed !== undefined)
      yield* Console.error(
        `catchwire: could not close the copy ${entry.name} with ${entry.close.join(" ")}: ${closed}`,
      );
    yield* fs.remove(yield* entryFile(entry.name), { force: true });
  });

const isRunning = (pid: number) =>
  commandOutput(["ps", "-p", String(pid)]).pipe(
    Effect.map(({ code }) => code === 0),
    Effect.orElseSucceed(() => true),
  );

const stale = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const entry = yield* fs.readFileString(file).pipe(Effect.flatMap(decodeEntry), Effect.option);
    if (entry._tag === "None" || (yield* isRunning(entry.value.pid))) return undefined;
    return entry.value;
  });

const pidOf = (name: string): number | undefined => {
  const pid = /^catchwire-(\d+)-/u.exec(name)?.[1];
  return pid === undefined ? undefined : Number(pid);
};

export const closeStaleCopies = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* ledger;
  const names = yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed(() => []));
  for (const name of names) {
    const file = path.join(directory, name);
    if (name.endsWith(".json")) {
      const entry = yield* stale(file);
      if (entry !== undefined) yield* closeCopy(entry);
    } else if (name.endsWith(".json.tmp")) {
      const pid = pidOf(name);
      if (pid !== undefined && !(yield* isRunning(pid))) yield* fs.remove(file, { force: true });
    }
  }
});
