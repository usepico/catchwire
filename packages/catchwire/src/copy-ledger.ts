import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { commandOutput } from "./command-output.ts";

const Entry = Schema.Struct({
  name: Schema.String,
  close: Schema.Array(Schema.String),
  cwd: Schema.String,
  path: Schema.optionalKey(Schema.String),
});

export type CopyEntry = typeof Entry.Type;

const EntryJson = Schema.fromJsonString(Entry);
const encodeEntry = Schema.encodeEffect(EntryJson);
const decodeEntry = Schema.decodeUnknownEffect(EntryJson);

export const ownPid = process.pid;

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

const closeFailure = (entry: CopyEntry) =>
  commandOutput(entry.close, entry.cwd).pipe(
    Effect.map(({ code, stderr }) =>
      code === 0
        ? undefined
        : `could not close the copy ${entry.name} with ${entry.close.join(" ")}: ${stderr.trim()}`,
    ),
    Effect.catch((error) =>
      Effect.succeed(`could not close the copy ${entry.name}: ${error.message}`),
    ),
  );

const isGone = ({ path }: CopyEntry) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return path !== undefined && !(yield* fs.exists(path).pipe(Effect.orElseSucceed(() => true)));
  });

const closeEntry = (entry: CopyEntry) =>
  Effect.gen(function* () {
    if (yield* isGone(entry)) return undefined;
    const failure = yield* closeFailure(entry);
    return failure !== undefined && (yield* isGone(entry)) ? undefined : failure;
  });

export const closeCopy = (entry: CopyEntry) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const failure = yield* closeEntry(entry);
    if (failure === undefined || entry.path === undefined)
      yield* fs.remove(yield* entryFile(entry.name), { force: true });
    return failure;
  });

const isRunning = (pid: number) =>
  commandOutput(["ps", "-p", String(pid)]).pipe(
    Effect.map(({ code }) => code === 0),
    Effect.orElseSucceed(() => true),
  );

const closing = ".closing-";

const closeStale = (directory: string, name: string, entryName: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const claim = path.join(directory, `${entryName}${closing}${ownPid}`);
    const claimed = yield* fs.rename(path.join(directory, name), claim).pipe(Effect.option);
    if (claimed._tag === "None") return;
    const entry = yield* fs.readFileString(claim).pipe(Effect.flatMap(decodeEntry), Effect.option);
    if (entry._tag === "None") return yield* fs.remove(claim, { force: true });
    const failure = yield* closeEntry(entry.value);
    if (failure !== undefined) yield* Console.error(`catchwire: ${failure}`);
    if (failure === undefined || entry.value.path === undefined)
      return yield* fs.remove(claim, { force: true });
    yield* fs.rename(claim, path.join(directory, entryName));
  });

const ownerOf = (name: string): number | undefined => {
  const pid = (name.includes(closing) ? /\.closing-(\d+)$/u : /^catchwire-(\d+)-/u).exec(name)?.[1];
  return pid === undefined ? undefined : Number(pid);
};

export const closeStaleCopies = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* ledger;
  const names = yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed(() => []));
  for (const name of names) {
    const owner = ownerOf(name);
    if (owner === undefined || (yield* isRunning(owner))) continue;
    if (name.endsWith(".tmp")) yield* fs.remove(path.join(directory, name), { force: true });
    else yield* closeStale(directory, name, name.replace(/\.closing-\d+$/u, ""));
  }
});
