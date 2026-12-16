import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { catchwireIn, type Launch, type Tree } from "./example-repo.ts";
import { scratchDirectory } from "./fake-harness.ts";
import { branchedRepo, commitTree, git } from "./git-repo.ts";
import { timeless } from "./observe.ts";
import {
  addCaught,
  base,
  config,
  lines,
  mulCaught,
  selectedSummary,
  subCaught,
} from "./select-repo.ts";

export const touched: Tree = {
  "src/add.ts": "export const add = (a, b) => a + b; // sum\n",
  "src/sub.ts": "export const sub = (a, b) => a - b; // difference\n",
  "lib/mul.ts": "export const mul = (a, b) => a * b; // product\n",
};

export const cached = (line: string) => `${line}, from the cache`;

export const summary = (tested: number, fromCache: number, counts: string) =>
  `${tested} ${tested === 1 ? "mutant" : "mutants"} tested in Xs, ${fromCache} from the cache: ${counts}`;

export const textOf = (file: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fs) =>
    fs.readFileString(file).pipe(Effect.orElseSucceed(() => "")),
  );

export const cacheRepo = (extra: Tree = {}, change: Tree = touched, more = "") =>
  Effect.gen(function* () {
    const outside = yield* scratchDirectory;
    const starts = `${outside}/starts.log`;
    const root = yield* branchedRepo({
      ...base,
      "catchwire.toml": config(more).replace(
        '"harness.cjs"]',
        `"harness.cjs", "--cwds=${starts}"]`,
      ),
      ...extra,
    });
    yield* commitTree(root, change);
    const env = { TMPDIR: outside, XDG_CACHE_HOME: `${outside}/cache` };
    const launch: Launch = { cwd: root, env };
    const changed = (
      flags: ReadonlyArray<string> = ["--direct"],
      command = "changed",
      overrides: Partial<Launch> = {},
    ) =>
      Effect.map(
        catchwireIn({ ...launch, ...overrides }, [
          command,
          ...flags,
          ...(command === "run" ? [] : ["main"]),
        ]),
        (result) => ({ ...result, stdout: timeless(result.stdout) }),
      );
    const harnessStarts = Effect.map(
      textOf(starts),
      (text) => text.split("\n").filter(Boolean).length,
    );
    const cache = `${env.XDG_CACHE_HOME}/catchwire`;
    const entries = Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const names = yield* fs.readDirectory(cache).pipe(Effect.orElseSucceed(() => []));
      return names.filter((name) => name.endsWith(".json")).map((name) => `${cache}/${name}`);
    });
    const status = git(root, "status", "--porcelain");
    return { root, outside, launch, cache, changed, harnessStarts, entries, status };
  });

export const allTested = lines(
  selectedSummary(3),
  addCaught,
  subCaught,
  mulCaught,
  summary(3, 0, "3 caught"),
);

export const allCached = lines(
  selectedSummary(3),
  cached(addCaught),
  cached(subCaught),
  cached(mulCaught),
  summary(0, 3, "3 caught"),
);
