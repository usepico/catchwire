import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import {
  allCached,
  allTested,
  cached,
  cacheRepo,
  summary,
  textOf,
  touched,
} from "../test/cache-repo.ts";
import { catchwireIn, writeTree } from "../test/example-repo.ts";
import { commitTree, git } from "../test/git-repo.ts";
import { timeless } from "../test/observe.ts";
import {
  add,
  addCaught,
  config,
  lines,
  mul,
  mulCaught,
  mutant,
  selectedSummary,
  subCaught,
} from "../test/select-repo.ts";

const timeoutForRepeatedRuns = 30_000;

const checked = `[[mutant]]
id = "mul is checked"
file = "diagnostics.txt"
find = "none"
replace = "checks/mul.txt:1"
catcher = { test = "checks", harness = "fake" }
`;

const checkedCaught = 'mutants/other.toml:11: "mul is checked": caught (diagnostic)';

const helped = mutant("mul uses the helper", {
  file: "lib/mul.ts",
  find: "a * b",
  replace: "a / b",
  test: "checks/mul.txt",
  more: '\n[[mutant.also]]\nfile = "src/helper.ts"\nfind = "1"\nreplace = "2"\n',
});

const helpedCaught = 'mutants/other.toml:2: "mul uses the helper": caught (assertion)';

const aliased = mutant("alias returns the sum", {
  file: "src/alias.ts",
  find: "a + b",
  replace: "a * b",
  test: "src/alias.test.ts",
});

const aliasTree = {
  "impl/a.ts": "export const alias = (a, b) => a + b;\n",
  "impl/b.ts": "export const alias = (a, b) => a + b;\n",
  "src/alias.ts": { symlink: "../impl/a.ts" },
  "src/alias.test.ts": "impl/a.ts contains a + b\n",
  "mutants/other.toml": `select = ["lib/**"]\n\n${mul}\n${aliased}`,
};

const aliasCaught = 'mutants/other.toml:11: "alias returns the sum": caught (assertion)';

const otherVersion = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const own = `${import.meta.dirname}/..`;
  const copy = `${yield* fs.makeTempDirectoryScoped({ prefix: "catchwire-version-" })}/catchwire`;
  yield* fs.makeDirectory(copy, { recursive: true });
  yield* fs.copy(`${own}/src`, `${copy}/src`);
  yield* fs.symlink(`${own}/node_modules`, `${copy}/node_modules`);
  const manifest = yield* fs.readFileString(`${own}/package.json`);
  yield* fs.writeFileString(
    `${copy}/package.json`,
    manifest.replace(/"version": "[^"]+"/u, '"version": "0.0.0-other"'),
  );
  return `${copy}/src/main.ts`;
});

describe("the cache key of catchwire changed --direct", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect(
      "runs a mutant again when the file it edits changes",
      () =>
        Effect.gen(function* () {
          const repo = yield* cacheRepo();
          yield* repo.changed();
          yield* commitTree(repo.root, {
            "src/add.ts": "export const add = (a, b) => a + b; // +\n",
          });
          expect(yield* repo.changed()).toStrictEqual({
            code: 0,
            stdout: lines(
              selectedSummary(3),
              addCaught,
              cached(subCaught),
              cached(mulCaught),
              summary(1, 2, "3 caught"),
            ),
            stderr: "",
          });
        }),
      timeoutForRepeatedRuns,
    );

    it.effect(
      "runs a mutant again when the file of its also edit changes",
      () =>
        Effect.gen(function* () {
          const repo = yield* cacheRepo({ "mutants/other.toml": helped });
          yield* repo.changed();
          yield* commitTree(repo.root, { "src/helper.ts": "export const helper = 1; // one\n" });
          expect(yield* repo.changed()).toStrictEqual({
            code: 0,
            stdout: lines(
              selectedSummary(3),
              cached(addCaught),
              cached(subCaught),
              helpedCaught,
              summary(1, 2, "3 caught"),
            ),
            stderr: "",
          });
        }),
      timeoutForRepeatedRuns,
    );

    it.effect(
      "runs a mutant again when a file under its catcher's directory changes",
      () =>
        Effect.gen(function* () {
          const repo = yield* cacheRepo(
            {
              "diagnostics.txt": "none\n",
              "mutants/other.toml": `select = ["lib/**"]\n\n${mul}\n${checked}`,
            },
            { ...touched, "checks/extra.txt": "one\n" },
          );
          const tested = lines(
            selectedSummary(4),
            cached(addCaught),
            cached(subCaught),
            cached(mulCaught),
            checkedCaught,
            summary(1, 3, "4 caught"),
          );
          yield* repo.changed();
          yield* commitTree(repo.root, { "checks/extra.txt": "two\n" });
          expect(yield* repo.changed()).toStrictEqual({ code: 0, stdout: tested, stderr: "" });
          yield* commitTree(repo.root, { "checks/new.txt": "new\n" });
          expect(yield* repo.changed()).toStrictEqual({ code: 0, stdout: tested, stderr: "" });
          yield* writeTree(repo.root, { "checks/untracked.txt": "untracked\n" });
          const dirty = (yield* repo.changed()).stdout.split("\n");
          expect(dirty.slice(1, 5)).toStrictEqual(tested.split("\n").slice(1, 5));
        }),
      timeoutForRepeatedRuns,
    );

    it.effect(
      "runs a mutant again when an ignored, linked or empty entry under its catcher's directory changes",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const repo = yield* cacheRepo(
            {
              "diagnostics.txt": "none\n",
              "mutants/other.toml": `select = ["lib/**"]\n\n${mul}\n${checked}`,
              ".gitignore": "checks/ignored.txt\n",
              "checks/ignored.txt": "one\n",
              "fixtures/data.txt": "one\n",
              "notes/linked.md": "one\n",
              "checks/data": { symlink: "../fixtures" },
              "checks/alias.md": { symlink: "../notes/linked.md" },
              "checks/loop": { symlink: "." },
              "checks/ref": { symlink: "missing-a" },
            },
            { ...touched, "checks/extra.txt": "one\n" },
          );
          const tested = lines(
            selectedSummary(4),
            cached(addCaught),
            cached(subCaught),
            cached(mulCaught),
            checkedCaught,
            summary(1, 3, "4 caught"),
          );
          expect((yield* repo.changed()).code).toBe(0);
          yield* writeTree(repo.root, { "checks/ignored.txt": "two\n" });
          expect(yield* repo.changed()).toStrictEqual({ code: 0, stdout: tested, stderr: "" });
          yield* commitTree(repo.root, { "fixtures/data.txt": "two\n" });
          expect(yield* repo.changed()).toStrictEqual({ code: 0, stdout: tested, stderr: "" });
          yield* commitTree(repo.root, { "notes/linked.md": "two\n" });
          expect(yield* repo.changed()).toStrictEqual({ code: 0, stdout: tested, stderr: "" });
          yield* fs.makeDirectory(`${repo.root}/checks/empty`);
          expect(yield* repo.changed()).toStrictEqual({ code: 0, stdout: tested, stderr: "" });
          yield* fs.remove(`${repo.root}/checks/ref`);
          yield* commitTree(repo.root, { "checks/ref": { symlink: "missing-b" } });
          expect(yield* repo.changed()).toStrictEqual({ code: 0, stdout: tested, stderr: "" });
          expect((yield* repo.changed()).stdout).toContain(`${checkedCaught}, from the cache\n`);
          expect(yield* repo.status).toBe("");
        }),
      timeoutForRepeatedRuns,
    );

    it.effect(
      "runs a mutant again when a file it edits through a link is linked elsewhere",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const repo = yield* cacheRepo(aliasTree, {
            ...touched,
            "src/alias.test.ts": "impl/a.ts contains a + b\n# checked\n",
          });
          expect(yield* repo.changed()).toStrictEqual({
            code: 0,
            stdout: lines(
              selectedSummary(4),
              addCaught,
              subCaught,
              mulCaught,
              aliasCaught,
              summary(4, 0, "4 caught"),
            ),
            stderr: "",
          });
          yield* fs.remove(`${repo.root}/src/alias.ts`);
          yield* commitTree(repo.root, { "src/alias.ts": { symlink: "../impl/b.ts" } });
          expect(yield* repo.changed()).toStrictEqual({
            code: 1,
            stdout: lines(
              selectedSummary(4),
              cached(addCaught),
              cached(subCaught),
              cached(mulCaught),
              'mutants/other.toml:11: "alias returns the sum": survived (every test passed)',
              summary(1, 3, "3 caught, 1 survived"),
            ),
            stderr: "",
          });
        }),
      timeoutForRepeatedRuns,
    );

    it.effect(
      "runs a mutant again when a link above its catcher's test points elsewhere",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const suited = mutant("mul is checked by the suite", {
            file: "lib/mul.ts",
            find: "a * b",
            replace: "a - b",
            test: "suite/mul.txt",
          });
          const repo = yield* cacheRepo({
            "catchwire.toml": config().replace(
              '"src/*.test.ts"]',
              '"src/*.test.ts", "suite/*.txt"]',
            ),
            "suites/a/mul.txt": "lib/mul.ts contains a * b\n",
            "suites/b/mul.txt": "lib/mul.ts contains a * b\n",
            suite: { symlink: "suites/a" },
            "mutants/other.toml": `select = ["lib/**"]\n\n${mul}\n${suited}`,
          });
          expect((yield* repo.changed()).code).toBe(0);
          yield* fs.remove(`${repo.root}/suite`);
          yield* commitTree(repo.root, { suite: { symlink: "suites/b" } });
          expect(yield* repo.changed()).toStrictEqual({
            code: 0,
            stdout: lines(
              selectedSummary(4),
              cached(addCaught),
              cached(subCaught),
              cached(mulCaught),
              'mutants/other.toml:11: "mul is checked by the suite": caught (assertion)',
              summary(1, 3, "4 caught"),
            ),
            stderr: "",
          });
        }),
      timeoutForRepeatedRuns,
    );

    it.effect(
      "runs a mutant again when its catcher's test or the file it edits becomes executable",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const repo = yield* cacheRepo();
          yield* repo.changed();
          yield* fs.chmod(`${repo.root}/src/add.test.ts`, 0o755);
          yield* git(repo.root, "commit", "-qam", "executable test");
          expect(yield* repo.changed()).toStrictEqual({
            code: 0,
            stdout: lines(
              selectedSummary(3),
              addCaught,
              cached(subCaught),
              cached(mulCaught),
              summary(1, 2, "3 caught"),
            ),
            stderr: "",
          });
          yield* fs.chmod(`${repo.root}/lib/mul.ts`, 0o755);
          yield* git(repo.root, "commit", "-qam", "executable source");
          expect(yield* repo.changed()).toStrictEqual({
            code: 0,
            stdout: lines(
              selectedSummary(3),
              cached(addCaught),
              cached(subCaught),
              mulCaught,
              summary(1, 2, "3 caught"),
            ),
            stderr: "",
          });
        }),
      timeoutForRepeatedRuns,
    );

    it.effect(
      "runs every mutant again when a file that [select] always takes in changes, appears or goes",
      () =>
        Effect.gen(function* () {
          const repo = yield* cacheRepo(
            { "setup/base.txt": "base\n" },
            touched,
            '\n[select]\nalways = ["harness.cjs", "setup/**"]\n',
          );
          expect(yield* repo.changed()).toStrictEqual({ code: 0, stdout: allTested, stderr: "" });
          const harness = yield* textOf(`${repo.root}/harness.cjs`);
          yield* commitTree(repo.root, { "harness.cjs": `${harness}// changed\n` });
          expect(yield* repo.changed()).toStrictEqual({ code: 0, stdout: allTested, stderr: "" });
          yield* commitTree(repo.root, { "setup/env.txt": "one\n" });
          expect(yield* repo.changed()).toStrictEqual({ code: 0, stdout: allTested, stderr: "" });
          yield* git(repo.root, "rm", "-q", "setup/base.txt");
          yield* git(repo.root, "commit", "-qm", "remove");
          expect(yield* repo.changed()).toStrictEqual({ code: 0, stdout: allTested, stderr: "" });
          expect(yield* repo.changed()).toStrictEqual({ code: 0, stdout: allCached, stderr: "" });
          yield* writeTree(repo.root, { "setup/untracked.txt": "untracked\n" });
          const dirty = (yield* repo.changed()).stdout.split("\n");
          expect(dirty.slice(1, 4)).toStrictEqual(allTested.split("\n").slice(1, 4));
        }),
      timeoutForRepeatedRuns,
    );

    it.effect(
      "runs a mutant again when its entry in the catalog changes",
      () =>
        Effect.gen(function* () {
          const repo = yield* cacheRepo();
          yield* repo.changed();
          const times = mutant("sub returns the difference", {
            file: "src/sub.ts",
            find: "a - b",
            replace: "a * b",
            test: "src/sub.test.ts",
          });
          yield* commitTree(repo.root, {
            "mutants/math.toml": `select = ["src/**"]\n\n${add()}\n${times}`,
          });
          expect(yield* repo.changed()).toStrictEqual({
            code: 0,
            stdout: lines(
              selectedSummary(2, 1),
              cached(addCaught),
              subCaught,
              cached(mulCaught),
              summary(1, 2, "3 caught"),
            ),
            stderr: "",
          });
        }),
      timeoutForRepeatedRuns,
    );

    it.effect(
      "runs a mutant again when its catalog moves",
      () =>
        Effect.gen(function* () {
          const repo = yield* cacheRepo();
          yield* repo.changed();
          yield* git(repo.root, "mv", "mutants/other.toml", "mutants/more.toml");
          yield* git(repo.root, "commit", "-qm", "move");
          expect(yield* repo.changed()).toStrictEqual({
            code: 0,
            stdout: lines(
              selectedSummary(2, 1),
              cached(addCaught),
              cached(subCaught),
              'mutants/more.toml:4: "mul returns the product": caught (assertion)',
              summary(1, 2, "3 caught"),
            ),
            stderr: "",
          });
        }),
      timeoutForRepeatedRuns,
    );

    it.effect(
      "runs every mutant again under another catchwire version",
      () =>
        Effect.gen(function* () {
          const repo = yield* cacheRepo();
          yield* repo.changed();
          const entry = yield* otherVersion;
          const version = yield* catchwireIn({ ...repo.launch, entry }, ["--version"]);
          expect(version.stdout).toContain("0.0.0-other");
          expect(yield* repo.changed(["--direct"], "changed", { entry })).toStrictEqual({
            code: 0,
            stdout: allTested,
            stderr: "",
          });
          expect(yield* repo.changed(["--direct"], "changed", { entry })).toStrictEqual({
            code: 0,
            stdout: allCached,
            stderr: "",
          });
        }),
      timeoutForRepeatedRuns,
    );

    it.effect(
      "counts an entry it cannot decode as missing",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const repo = yield* cacheRepo();
          yield* repo.changed();
          const entries = yield* repo.entries;
          expect(entries).toHaveLength(3);
          for (const [index, entry] of entries.entries())
            yield* fs.writeFileString(
              entry,
              ["", "not json", '{"outcome":"survived","reason":"assertion"}'][index] ?? "",
            );
          expect(yield* repo.changed()).toStrictEqual({ code: 0, stdout: allTested, stderr: "" });
          expect(yield* repo.changed()).toStrictEqual({ code: 0, stdout: allCached, stderr: "" });
        }),
      timeoutForRepeatedRuns,
    );

    it.effect(
      "stores no verdict for a file the working tree changed while the run started",
      () =>
        Effect.gen(function* () {
          const open =
            'if [ ! -e "$TMPDIR/edited" ]; then touch "$TMPDIR/edited"; printf "// edited\\n" >> src/add.ts; fi; cp -R . "$TMPDIR/{name}" && echo "$TMPDIR/{name}"';
          const copy = `\n[copy]\nopen = ["sh", "-c", '${open}']\nclose = ["sh", "-c", 'rm -rf "$TMPDIR/{name}"']\n`;
          const repo = yield* cacheRepo({}, touched, copy);
          expect((yield* repo.changed()).code).toBe(0);
          yield* git(repo.root, "checkout", "--", "src/add.ts");
          expect(yield* repo.changed()).toStrictEqual({
            code: 0,
            stdout: lines(
              selectedSummary(3),
              addCaught,
              cached(subCaught),
              cached(mulCaught),
              summary(1, 2, "3 caught"),
            ),
            stderr: "",
          });
        }),
      timeoutForRepeatedRuns,
    );

    it.effect(
      "keeps the cache in HOME/.cache when XDG_CACHE_HOME is unset or relative",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const repo = yield* cacheRepo();
          const home = `${repo.outside}/home`;
          // Bun keeps its own transpiler cache in the current directory when XDG_CACHE_HOME is empty or relative.
          const bun = { ...repo.launch.env, HOME: home, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" };
          const unset = { env: { ...bun, XDG_CACHE_HOME: "" } };
          const relative = { env: { ...bun, XDG_CACHE_HOME: "cache" } };
          expect(yield* repo.changed(["--direct"], "changed", unset)).toStrictEqual({
            code: 0,
            stdout: allTested,
            stderr: "",
          });
          expect(yield* fs.readDirectory(`${home}/.cache/catchwire`)).toHaveLength(3);
          expect(yield* repo.changed(["--direct"], "changed", relative)).toStrictEqual({
            code: 0,
            stdout: allCached,
            stderr: "",
          });
          expect(yield* repo.entries).toHaveLength(0);
          expect(yield* repo.status).toBe("");
        }),
      timeoutForRepeatedRuns,
    );

    it.effect(
      "warns and still passes when it cannot write the cache",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const repo = yield* cacheRepo();
          const blocked = `${repo.outside}/blocked`;
          yield* fs.writeFileString(blocked, "a file, not a directory\n");
          const result = yield* catchwireIn(
            { ...repo.launch, env: { ...repo.launch.env, XDG_CACHE_HOME: blocked } },
            ["changed", "--direct", "main"],
          );
          expect({ code: result.code, stdout: timeless(result.stdout) }).toStrictEqual({
            code: 0,
            stdout: allTested,
          });
          expect(result.stderr).toMatch(/^catchwire: cannot write the cache: .+\n$/u);
        }),
      timeoutForRepeatedRuns,
    );
  });
});
