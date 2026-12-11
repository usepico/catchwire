import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { commandOutput } from "./command-output.ts";
import {
  closeCopy,
  type CopyEntry,
  ownPid,
  recordCopy,
  temporaryDirectory,
} from "./copy-ledger.ts";
import { quoted } from "./problem.ts";
import type { RepoConfig } from "./repo-config.ts";

export class CopyFailed extends Schema.TaggedError<CopyFailed, { readonly brand: unique symbol }>()(
  "CopyFailed",
  { message: Schema.String },
) {}

const ownUid = process.getuid?.();

export const copyDirectory = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(
    yield* fs.realPath(yield* temporaryDirectory),
    `catchwire-${ownUid ?? "user"}`,
  );
  yield* fs
    .makeDirectory(directory, { mode: 0o700 })
    .pipe(Effect.catchReason("PlatformError", "AlreadyExists", () => Effect.void));
  const info = yield* fs.stat(directory);
  const owned =
    info.type === "Directory" &&
    (info.mode & 0o077) === 0 &&
    Option.getOrUndefined(info.uid) === ownUid &&
    (yield* fs.realPath(directory)) === directory;
  if (!owned)
    return yield* new CopyFailed({
      message: `bad ownership or modes for directory ${directory}: it must be a directory only this user can use`,
    });
  return directory;
});

const named = (argv: ReadonlyArray<string>, name: string) =>
  argv.map((arg) => arg.replaceAll("{name}", name));

// cp -c clones on APFS, --reflink=auto clones on btrfs and xfs; plain cp -R works everywhere else.
const builtInCopies = (from: string, to: string) => [
  ["cp", "-cR", from, to],
  ["cp", "-R", "--reflink=auto", from, to],
  ["cp", "-R", from, to],
];

const copyBuiltIn = (root: string, to: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    let failure = "";
    for (const argv of builtInCopies(root, to)) {
      const { code, stderr } = yield* commandOutput(argv);
      if (code === 0) return to;
      failure = `${argv.join(" ")} exited with code ${code}: ${stderr.trim()}`;
      yield* fs.remove(to, { recursive: true, force: true });
    }
    return yield* new CopyFailed({ message: `could not copy the repo: ${failure}` });
  });

const overlapOf = (path: Path.Path, root: string, copy: string) => {
  const within = (inner: string, outer: string) => {
    const relative = path.relative(outer, inner);
    return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
  };
  if (within(copy, root))
    return copy === root ? "is the working tree, not a copy of it" : "is inside the working tree";
  if (within(root, copy)) return "contains the working tree";
  return undefined;
};

const copyByCommand = (root: string, open: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const command = `the [copy] open command ${open.join(" ")}`;
    const { code, stdout, stderr } = yield* commandOutput(open, root);
    if (code !== 0)
      return yield* new CopyFailed({
        message: `${command} exited with code ${code}: ${stderr.trim()}`,
      });
    const printed = stdout.trim();
    if (printed === "") return yield* new CopyFailed({ message: `${command} printed no path` });
    const copy = path.resolve(root, printed);
    const info = yield* fs.stat(copy).pipe(Effect.option);
    if (info._tag === "None" || info.value.type !== "Directory")
      return yield* new CopyFailed({
        message: `${command} printed ${quoted(printed)}, which is not a directory`,
      });
    const overlap = overlapOf(path, yield* fs.realPath(root), yield* fs.realPath(copy));
    if (overlap !== undefined)
      return yield* new CopyFailed({
        message: `${command} printed ${quoted(printed)}, which ${overlap}`,
      });
    return copy;
  });

const openCopy = (
  config: RepoConfig,
  directory: string,
  restore: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const root = path.resolve(".");
    const name = `catchwire-${ownPid}-1`;
    const builtIn = path.join(directory, name);
    const opening: CopyEntry =
      config.copy === undefined
        ? { name, close: ["rm", "-rf", builtIn], cwd: directory, path: builtIn }
        : { name, close: named(config.copy.close, name), cwd: root };
    yield* recordCopy(directory, opening);
    const copy = yield* restore(
      config.copy === undefined
        ? copyBuiltIn(root, builtIn)
        : copyByCommand(root, named(config.copy.open, name)),
    ).pipe(Effect.onError(() => Effect.ignore(closeCopy(directory, opening))));
    const entry = { ...opening, path: copy };
    if (opening.path === undefined) yield* recordCopy(directory, entry);
    return { copy, entry };
  });

export const withRepoCopy = <A, E, R>(
  config: RepoConfig,
  directory: string,
  use: (copy: string) => Effect.Effect<A, E, R>,
) =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const { copy, entry } = yield* openCopy(config, directory, restore);
      const exit = yield* Effect.exit(restore(use(copy)));
      const failure = yield* closeCopy(directory, entry);
      if (failure === undefined) return yield* exit;
      if (Exit.isSuccess(exit)) return yield* new CopyFailed({ message: failure });
      yield* Console.error(`catchwire: ${failure}`);
      return yield* exit;
    }),
  );
