import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { commandOutput } from "./command-output.ts";
import { closeCopy, type CopyEntry, recordCopy, temporaryDirectory } from "./copy-ledger.ts";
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
    const { code, stdout, stderr } = yield* commandOutput(open, root);
    if (code !== 0)
      return yield* new CopyFailed({
        message: `the [copy] open command ${open.join(" ")} exited with code ${code}: ${stderr.trim()}`,
      });
    const copy = path.resolve(root, stdout.trim());
    const info = yield* fs.stat(copy).pipe(Effect.option);
    if (info._tag === "None" || info.value.type !== "Directory")
      return yield* new CopyFailed({
        message: `the [copy] open command ${open.join(" ")} printed ${quoted(stdout.trim())}, which is not a directory`,
      });
    return copy;
  });

const openCopy = (config: RepoConfig) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const root = path.resolve(".");
    const name = `catchwire-${process.pid}-1`;
    const builtIn = path.join(yield* temporaryDirectory, name);
    const entry: CopyEntry =
      config.copy === undefined
        ? { pid: process.pid, name, close: ["rm", "-rf", builtIn], cwd: root }
        : { pid: process.pid, name, close: named(config.copy.close, name), cwd: root };
    yield* recordCopy(entry);
    const copy = yield* (
      config.copy === undefined
        ? copyBuiltIn(root, builtIn)
        : copyByCommand(root, named(config.copy.open, name))
    ).pipe(Effect.onError(() => Effect.ignore(closeCopy(entry))));
    return { copy, entry };
  });

export const repoCopy = (config: RepoConfig) =>
  Effect.acquireRelease(openCopy(config), ({ entry }) => Effect.ignore(closeCopy(entry))).pipe(
    Effect.map(({ copy }) => copy),
  );
