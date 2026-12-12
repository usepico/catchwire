import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import type { RepoPath } from "./repo-path.ts";
import { utf8Text } from "./utf8-text.ts";

export interface Unusable {
  readonly problem: string;
}

type Text = { readonly text: string } | Unusable;

export type Source = { readonly realPath: string; readonly text: string } | Unusable;

export type TestFile = "file" | "directory" | Unusable;

export interface Files {
  readonly root: string;
  readonly sources: ReadonlyMap<RepoPath, Source>;
  readonly tests: ReadonlyMap<RepoPath, TestFile>;
  readonly matchedGlobs: ReadonlySet<string>;
}

const cannotRead = (error: PlatformError.PlatformError): Unusable => ({
  problem: `cannot be read: ${error.reason._tag.replace(/(?<!^)(?=[A-Z])/g, " ").toLowerCase()}`,
});

const unusable = (error: PlatformError.PlatformError): Unusable =>
  error.reason._tag === "NotFound" ? { problem: "does not exist" } : cannotRead(error);

const notAFile = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.stat(path).pipe(
      Effect.map((info): Unusable | undefined =>
        info.type === "File" ? undefined : { problem: "is not a file" },
      ),
      Effect.catch((error) => Effect.succeed(unusable(error))),
    );
  });

const readText = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.readFile(path).pipe(
      Effect.map((bytes): Text => {
        const text = utf8Text(bytes);
        return text === undefined ? { problem: "is not UTF-8 text" } : { text };
      }),
      Effect.catch((error) => Effect.succeed(cannotRead(error))),
    );
  });

export const fileText = (path: string) =>
  Effect.gen(function* () {
    const problem = yield* notAFile(path);
    return problem ?? (yield* readText(path));
  });

const realPathOf = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    // Bun's realpath opens the file, so it fails on a file without read permission.
    return yield* fs.realPath(path).pipe(
      Effect.catchReason("PlatformError", "PermissionDenied", (_, error) =>
        Effect.gen(function* () {
          if ((yield* fs.lstat(path)).type === "SymbolicLink") return yield* error;
          return paths.join(yield* fs.realPath(paths.dirname(path)), paths.basename(path));
        }),
      ),
    );
  });

const inRepo = (root: string, path: string) =>
  Effect.gen(function* () {
    const paths = yield* Path.Path;
    return yield* realPathOf(path).pipe(
      Effect.map((realPath): { readonly realPath: string } | Unusable => {
        const relative = paths.relative(root, realPath);
        return relative === ".." || relative.startsWith("../") || paths.isAbsolute(relative)
          ? { problem: "is outside the repository" }
          : { realPath };
      }),
      Effect.catch((error) => Effect.succeed(unusable(error))),
    );
  });

const source = (root: string, path: string) =>
  Effect.gen(function* () {
    const resolved = yield* inRepo(root, path);
    if ("problem" in resolved) return resolved;
    const read = yield* fileText(path);
    return "problem" in read ? read : { realPath: resolved.realPath, text: read.text };
  });

const testFile = (root: string, path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const resolved = yield* inRepo(root, path);
    if ("problem" in resolved) return resolved;
    return yield* fs.stat(path).pipe(
      Effect.map((info): TestFile =>
        info.type === "File"
          ? "file"
          : info.type === "Directory"
            ? "directory"
            : { problem: "is not a file" },
      ),
      Effect.catch((error) => Effect.succeed(unusable(error))),
    );
  });

const statesOf = <A, R>(
  paths: Iterable<RepoPath>,
  state: (path: RepoPath) => Effect.Effect<A, never, R>,
) =>
  Effect.map(
    Effect.forEach(paths, (path) => Effect.map(state(path), (a) => [path, a] as const), {
      concurrency: 16,
    }),
    (entries) => new Map(entries),
  );

export const globFiles = (root: string, pattern: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    return yield* Effect.filter(yield* fs.glob(pattern, { root }), (found) =>
      fs.stat(path.join(root, found)).pipe(
        Effect.map((info) => info.type === "File"),
        Effect.orElseSucceed(() => true),
      ),
    );
  });

const matching = (root: string, globs: Iterable<string>) =>
  Effect.map(
    Effect.filter(
      new Set(globs),
      (glob) => Effect.map(globFiles(root, glob), (found) => found.length > 0),
      { concurrency: 8 },
    ),
    (matched) => new Set(matched),
  );

export const repoFiles = (
  root: string,
  paths: {
    readonly sources: Iterable<RepoPath>;
    readonly tests: Iterable<RepoPath>;
    readonly globs: Iterable<string>;
  },
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const realRoot = yield* fs.realPath(root);
    return yield* Effect.all({
      root: Effect.succeed(realRoot),
      sources: statesOf(paths.sources, (file) => source(realRoot, path.join(root, file))),
      tests: statesOf(paths.tests, (file) => testFile(realRoot, path.join(root, file))),
      matchedGlobs: matching(root, paths.globs),
    });
  });
