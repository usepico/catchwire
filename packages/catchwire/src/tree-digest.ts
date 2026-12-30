import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Result from "effect/Result";
import * as Semaphore from "effect/Semaphore";

export type Digests = ReadonlyArray<readonly [string, string]>;

export const sha256 = (data: Uint8Array | string): string =>
  new Bun.CryptoHasher("sha256").update(data).digest("hex");

const failed = (error: PlatformError.PlatformError) => error.reason._tag;

const contentDigest = (
  file: string,
  info: FileSystem.File.Info,
  digestOf: (bytes: Uint8Array) => string = sha256,
) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) =>
    fs.readFile(file).pipe(
      Effect.map((bytes) =>
        (info.mode & 0o111) === 0 ? digestOf(bytes) : `executable ${digestOf(bytes)}`,
      ),
      Effect.catch((error) => Effect.succeed(failed(error))),
    ),
  );

export const fileDigest = (file: string, digestOf?: (bytes: Uint8Array) => string) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) =>
    fs.stat(file).pipe(
      Effect.flatMap((info) =>
        info.type === "File" ? contentDigest(file, info, digestOf) : Effect.succeed(info.type),
      ),
      Effect.catch((error) => Effect.succeed(failed(error))),
    ),
  );

export const resolvedPath = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    return path.relative(yield* fs.realPath("."), yield* fs.realPath(file));
  }).pipe(Effect.catch((error) => Effect.succeed(failed(error))));

const linkTarget = (link: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) =>
    fs.readLink(link).pipe(
      Effect.map((target) => `link ${target}`),
      Effect.catch((error) => Effect.succeed(failed(error))),
    ),
  );

const walk = (
  shown: string,
  ancestors: ReadonlySet<string>,
  permit: Semaphore.Semaphore,
): Effect.Effect<Digests, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const own = yield* permit.withPermit(Effect.result(fs.lstat(shown)));
    if (Result.isFailure(own)) return [[shown, failed(own.failure)]];
    const link: Digests =
      own.success.type === "SymbolicLink"
        ? [[shown, yield* permit.withPermit(linkTarget(shown))]]
        : [];
    const info = link.length === 0 ? own : yield* permit.withPermit(Effect.result(fs.stat(shown)));
    if (Result.isFailure(info)) return [...link, [shown, failed(info.failure)]];
    if (info.success.type === "File")
      return [...link, [shown, yield* permit.withPermit(contentDigest(shown, info.success))]];
    if (info.success.type !== "Directory") return [...link, [shown, info.success.type]];
    const real = yield* permit.withPermit(
      fs.realPath(shown).pipe(Effect.orElseSucceed(() => shown)),
    );
    if (ancestors.has(real)) return [...link, [shown, "cycle"]];
    const names = yield* permit.withPermit(Effect.result(fs.readDirectory(shown)));
    if (Result.isFailure(names)) return [...link, [shown, failed(names.failure)]];
    const inside = new Set([...ancestors, real]);
    const nested = yield* Effect.forEach(
      names.success.toSorted(),
      (name) => walk(path.join(shown, name), inside, permit),
      { concurrency: "unbounded" },
    );
    return [...link, [shown, "directory"], ...nested.flat()];
  });

export const treeDigests = (paths: Iterable<string>) =>
  Effect.gen(function* () {
    const permit = yield* Semaphore.make(32);
    const unique = [...new Set(paths)];
    const digests = yield* Effect.forEach(unique, (root) => walk(root, new Set(), permit), {
      concurrency: "unbounded",
    });
    return new Map(unique.map((root, index) => [root, digests[index] ?? []]));
  });
