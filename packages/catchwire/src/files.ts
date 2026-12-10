import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type * as PlatformError from "effect/PlatformError";
import type { RepoPath } from "./repo-path.ts";

export interface Unusable {
  readonly problem: string;
}

export type Source = { readonly text: string } | Unusable;

export type TestFile = "exists" | Unusable;

export interface Files {
  readonly sources: ReadonlyMap<RepoPath, Source>;
  readonly tests: ReadonlyMap<RepoPath, TestFile>;
}

const cannotRead = (error: PlatformError.PlatformError): Unusable => ({
  problem: `cannot be read: ${error.reason._tag.replace(/(?<!^)(?=[A-Z])/g, " ").toLowerCase()}`,
});

const notAFile = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.stat(path).pipe(
      Effect.map((info): Unusable | undefined =>
        info.type === "File" ? undefined : { problem: "is not a file" },
      ),
      Effect.catch((error) =>
        Effect.succeed(
          error.reason._tag === "NotFound" ? { problem: "does not exist" } : cannotRead(error),
        ),
      ),
    );
  });

export const testFile = (path: string) =>
  Effect.map(notAFile(path), (unusable): TestFile => unusable ?? "exists");

const utf8 = new TextDecoder("utf-8", { fatal: true });

const decoded = (bytes: Uint8Array): Source => {
  try {
    return { text: utf8.decode(bytes) };
  } catch {
    return { problem: "is not UTF-8 text" };
  }
};

export const source = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const unusable = yield* notAFile(path);
    if (unusable !== undefined) return unusable;
    return yield* fs.readFile(path).pipe(
      Effect.map(decoded),
      Effect.catch((error) => Effect.succeed(cannotRead(error))),
    );
  });
