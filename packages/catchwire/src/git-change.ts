import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { type Catalog, parseCatalog, unreadableCatalog } from "./catalog.ts";
import { commandBytes, type CommandOutput, commandOutput } from "./command-output.ts";
import { utf8Text } from "./utf8-text.ts";

export class GitFailed extends Schema.TaggedError<GitFailed, { readonly brand: unique symbol }>()(
  "GitFailed",
  { message: Schema.String },
) {}

const gitWith = <Stdout, E, R>(
  output: (argv: ReadonlyArray<string>) => Effect.Effect<CommandOutput<Stdout>, E, R>,
  args: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const { code, stdout, stderr } = yield* output([
      "git",
      "--no-optional-locks",
      "--literal-pathspecs",
      ...args,
    ]);
    if (code !== 0)
      return yield* new GitFailed({ message: `git ${args.join(" ")} failed: ${stderr.trim()}` });
    return stdout;
  });

const git = (args: ReadonlyArray<string>) => gitWith(commandOutput, args);

export interface Touched {
  readonly from: string | undefined;
  readonly to: string;
}

const nul = (text: string): ReadonlyArray<string> =>
  text.split("\0").filter((field) => field !== "");

export const repoPaths = Effect.map(
  git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"]),
  nul,
);

interface Difference extends Touched {
  readonly from: string;
  readonly status: string;
  readonly baseMode: string;
}

const differences = (raw: string): ReadonlyArray<Difference> => {
  const fields = [...nul(raw)];
  const found: Difference[] = [];
  while (fields.length > 1) {
    const [meta = "", path = ""] = fields.splice(0, 2);
    const [baseMode = "", , , , status = ""] = meta.slice(1).split(" ");
    const to = status.startsWith("R") ? (fields.shift() ?? "") : path;
    found.push({ from: path, to, status, baseMode });
  }
  return found;
};

const noBaseText = new Set(["000000", "160000"]);

export const changeSince = (base: string, head?: string) =>
  Effect.gen(function* () {
    const since = (yield* git(["merge-base", base, head ?? "HEAD"])).trim();
    const tracked = differences(
      yield* git(["diff", "-z", "--raw", "-M", since, ...(head === undefined ? [] : [head]), "--"]),
    );
    const untracked =
      head === undefined
        ? nul(yield* git(["ls-files", "-z", "--others", "--exclude-standard"]))
        : [];
    return {
      since,
      files: [
        ...tracked
          .filter(({ status }) => status !== "D")
          .map(({ baseMode, from, to }) => ({
            from: noBaseText.has(baseMode) ? undefined : from,
            to,
          })),
        ...untracked.map((to) => ({ from: undefined, to })),
      ],
      paths: [...new Set([...tracked.flatMap(({ from, to }) => [from, to]), ...untracked])],
    };
  });

export const commitOf = (rev: string) =>
  Effect.map(git(["rev-parse", "--verify", "--end-of-options", `${rev}^{commit}`]), (out) =>
    out.trim(),
  );

export const fileAt = (rev: string, path: string) =>
  gitWith(commandBytes, ["cat-file", "blob", `${rev}:${path}`]);

export const versionsOf = (since: string, { from, to }: Touched) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const before = from === undefined ? "" : new TextDecoder().decode(yield* fileAt(since, from));
    const after =
      (yield* fs.lstat(to)).type === "SymbolicLink"
        ? yield* fs.readLink(to)
        : yield* fs.readFileString(to);
    return { before, after };
  });

const catalogAt = (rev: string, path: string) =>
  Effect.map(fileAt(rev, path), (bytes) => {
    const text = utf8Text(bytes);
    return text === undefined
      ? unreadableCatalog(path, "is not UTF-8 text")
      : parseCatalog(path, text);
  });

export const catalogsAt = (rev: string, isCatalog: (path: string) => boolean) =>
  Effect.gen(function* () {
    const catalogs = new Map<string, Catalog>();
    for (const path of nul(yield* git(["ls-tree", "-r", "-z", "--name-only", rev])))
      if (isCatalog(path)) catalogs.set(path, yield* catalogAt(rev, path));
    return catalogs;
  });

// throwaway
