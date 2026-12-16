import type * as Arr from "effect/Array";
import * as Cause from "effect/Cause";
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

const overlapOf = (path: Path.Path, other: string, copy: string, name: string, same: string) => {
  const within = (inner: string, outer: string) => {
    const relative = path.relative(outer, inner);
    return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
  };
  if (within(copy, other)) return copy === other ? same : `is inside ${name}`;
  if (within(other, copy)) return `contains ${name}`;
  return undefined;
};

interface Taken {
  readonly real: string;
  readonly index: number;
}

const copyByCommand = (root: string, open: ReadonlyArray<string>, index: number, taken: Taken[]) =>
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
    const realRoot = yield* fs.realPath(root);
    const real = yield* fs.realPath(copy);
    const overlaps = [
      overlapOf(path, realRoot, real, "the working tree", "is the working tree, not a copy of it"),
      ...taken.map((other) => {
        const name = `the copy of worker ${other.index}`;
        return overlapOf(path, other.real, real, name, `is ${name}`);
      }),
    ];
    const overlap = overlaps.find((found) => found !== undefined);
    if (overlap !== undefined)
      return yield* new CopyFailed({
        message: `${command} printed ${quoted(printed)}, which ${overlap}`,
      });
    taken.push({ real, index });
    return copy;
  });

const openCopy = (
  config: RepoConfig,
  directory: string,
  index: number,
  opened: Map<number, CopyEntry>,
  taken: Taken[],
) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const root = path.resolve(".");
    const name = `catchwire-${ownPid}-${index}`;
    const builtIn = path.join(directory, name);
    const opening: CopyEntry =
      config.copy === undefined
        ? { name, close: ["rm", "-rf", builtIn], cwd: root, path: builtIn }
        : { name, close: named(config.copy.close, name), cwd: root };
    yield* Effect.uninterruptible(
      Effect.tap(recordCopy(directory, opening), () =>
        Effect.sync(() => opened.set(index, opening)),
      ),
    );
    const copy = yield* (
      config.copy === undefined
        ? copyBuiltIn(root, builtIn)
        : copyByCommand(root, named(config.copy.open, name), index, taken)
    ).pipe(
      Effect.onError(() =>
        Effect.andThen(
          Effect.ignore(closeCopy(directory, opening)),
          Effect.sync(() => opened.delete(index)),
        ),
      ),
    );
    const entry = { ...opening, path: copy };
    yield* Effect.uninterruptible(
      Effect.andThen(
        Effect.sync(() => opened.set(index, entry)),
        opening.path === undefined ? recordCopy(directory, entry) : Effect.void,
      ),
    );
    return copy;
  });

export const withRepoCopies = <const S extends ReadonlyArray<number>, A, E, R>(
  config: RepoConfig,
  directory: string,
  { beside = [], indexes }: { readonly beside?: ReadonlyArray<string>; readonly indexes: S },
  use: (copies: Arr.ReadonlyArray.With<S, string>) => Effect.Effect<A, E, R>,
) =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const taken = yield* Effect.forEach(beside, (copy, at) =>
        Effect.map(fs.realPath(copy), (real): Taken => ({ real, index: at + 1 })),
      );
      const opened = new Map<number, CopyEntry>();
      const exit = yield* Effect.exit(
        restore(
          Effect.flatMap(
            Effect.forEach(indexes, (index) => openCopy(config, directory, index, opened, taken), {
              concurrency: "unbounded",
              discard: false,
            }),
            use,
          ),
        ),
      );
      const failures = (yield* Effect.forEach(
        opened.values(),
        (entry) => closeCopy(directory, entry),
        { concurrency: "unbounded" },
      )).filter((failure) => failure !== undefined);
      const last = failures.pop();
      for (const failure of failures) yield* Console.error(`catchwire: ${failure}`);
      if (last === undefined) return yield* exit;
      if (Exit.isSuccess(exit)) return yield* new CopyFailed({ message: last });
      yield* Console.error(`catchwire: ${last}`);
      return yield* Cause.hasFails(exit.cause)
        ? Exit.failCause(Cause.combine(exit.cause, Cause.fail(new CopyFailed({ message: last }))))
        : exit;
    }),
  );
