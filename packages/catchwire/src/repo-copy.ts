import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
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
    if ((yield* fs.realPath(copy)) === (yield* fs.realPath(root)))
      return yield* new CopyFailed({
        message: `${command} printed the path of the working tree, not of a copy`,
      });
    return copy;
  });

const openCopy = (config: RepoConfig) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const root = path.resolve(".");
    const name = `catchwire-${ownPid}-1`;
    const builtIn = path.join(yield* temporaryDirectory, name);
    const entry: CopyEntry = {
      name,
      close: config.copy === undefined ? ["rm", "-rf", builtIn] : named(config.copy.close, name),
      cwd: root,
    };
    yield* recordCopy(entry);
    const copy = yield* (
      config.copy === undefined
        ? copyBuiltIn(root, builtIn)
        : copyByCommand(root, named(config.copy.open, name))
    ).pipe(Effect.onError(() => Effect.ignore(closeCopy(entry))));
    return { copy, entry };
  });

export const withRepoCopy = <A, E, R>(
  config: RepoConfig,
  use: (copy: string) => Effect.Effect<A, E, R>,
) =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const { copy, entry } = yield* openCopy(config);
      const exit = yield* Effect.exit(restore(use(copy)));
      const failure = yield* closeCopy(entry);
      if (failure === undefined) return yield* exit;
      if (Exit.isSuccess(exit)) return yield* new CopyFailed({ message: failure });
      yield* Console.error(`catchwire: ${failure}`);
      return yield* exit;
    }),
  );
