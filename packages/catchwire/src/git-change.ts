import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { type Catalog, parseCatalog } from "./catalog.ts";
import { commandOutput } from "./command-output.ts";

export class GitFailed extends Schema.TaggedError<GitFailed, { readonly brand: unique symbol }>()(
  "GitFailed",
  { message: Schema.String },
) {}

const git = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const { code, stdout, stderr } = yield* commandOutput([
      "git",
      "--no-optional-locks",
      "--literal-pathspecs",
      ...args,
    ]);
    if (code !== 0)
      return yield* new GitFailed({ message: `git ${args.join(" ")} failed: ${stderr.trim()}` });
    return stdout;
  });

export interface Touched {
  readonly from: string | undefined;
  readonly to: string;
}

const nul = (text: string): ReadonlyArray<string> =>
  text.split("\0").filter((field) => field !== "");

const touched = (nameStatus: string): ReadonlyArray<Touched> => {
  const fields = [...nul(nameStatus)];
  const files: Touched[] = [];
  while (fields.length > 1) {
    const [status = "", path = ""] = fields.splice(0, 2);
    if (status.startsWith("R")) files.push({ from: path, to: fields.shift() ?? "" });
    else if (status !== "D") files.push({ from: path, to: path });
  }
  return files;
};

export const changeSince = (base: string) =>
  Effect.gen(function* () {
    const since = (yield* git(["merge-base", base, "HEAD"])).trim();
    const tracked = touched(yield* git(["diff", "-z", "--name-status", "-M", since]));
    const untracked = nul(yield* git(["ls-files", "-z", "--others", "--exclude-standard"]));
    return {
      since,
      files: [...tracked, ...untracked.map((to) => ({ from: undefined, to }))],
    };
  });

const hunk = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/u;

const addedLineNumbers = (patch: string): ReadonlyArray<number> =>
  patch.split("\n").flatMap((line) => {
    const [, start, count = "1"] = hunk.exec(line) ?? [];
    if (start === undefined) return [];
    return Array.from({ length: Number(count) }, (_, index) => Number(start) + index);
  });

export const addedLines = (since: string, { from, to }: Touched) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs.readFileString(to);
    if (from === undefined) return { text, added: text.split("\n").map((_, index) => index + 1) };
    const paths = from === to ? [to] : [from, to];
    const patch = yield* git([
      "diff",
      "-U0",
      "-M",
      "--text",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      since,
      "--",
      ...paths,
    ]);
    return { text, added: addedLineNumbers(patch) };
  });

export const catalogsAt = (since: string, paths: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const atBase = new Set(nul(yield* git(["ls-tree", "-r", "-z", "--name-only", since])));
    const catalogs = new Map<string, Catalog>();
    for (const path of paths)
      if (atBase.has(path))
        catalogs.set(
          path,
          parseCatalog(path, yield* git(["cat-file", "blob", `${since}:${path}`])),
        );
    return catalogs;
  });
