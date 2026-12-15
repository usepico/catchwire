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

interface Difference extends Touched {
  readonly from: string;
  readonly deleted: boolean;
}

const differences = (nameStatus: string): ReadonlyArray<Difference> => {
  const fields = [...nul(nameStatus)];
  const found: Difference[] = [];
  while (fields.length > 1) {
    const [status = "", path = ""] = fields.splice(0, 2);
    const to = status.startsWith("R") ? (fields.shift() ?? "") : path;
    found.push({ from: path, to, deleted: status === "D" });
  }
  return found;
};

export const changeSince = (base: string, head?: string) =>
  Effect.gen(function* () {
    const since = (yield* git(["merge-base", base, head ?? "HEAD"])).trim();
    const tracked = differences(
      yield* git([
        "diff",
        "-z",
        "--name-status",
        "-M",
        since,
        ...(head === undefined ? [] : [head]),
        "--",
      ]),
    );
    const untracked =
      head === undefined
        ? nul(yield* git(["ls-files", "-z", "--others", "--exclude-standard"]))
        : [];
    return {
      since,
      files: [
        ...tracked.filter(({ deleted }) => !deleted).map(({ from, to }) => ({ from, to })),
        ...untracked.map((to) => ({ from: undefined, to })),
      ],
      paths: [...new Set([...tracked.flatMap(({ from, to }) => [from, to]), ...untracked])],
    };
  });

export const filesUnder = (directory: string) =>
  Effect.map(
    git(["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", directory]),
    nul,
  );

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

export const commitOf = (rev: string) =>
  Effect.map(git(["rev-parse", "--verify", "--end-of-options", `${rev}^{commit}`]), (out) =>
    out.trim(),
  );

export const fileAt = (rev: string, path: string) =>
  gitWith(commandBytes, ["cat-file", "blob", `${rev}:${path}`]);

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
