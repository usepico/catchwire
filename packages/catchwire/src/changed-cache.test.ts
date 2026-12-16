import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import {
  allCached,
  allTested,
  cached,
  cacheRepo,
  summary,
  textOf,
  touched,
} from "../test/cache-repo.ts";
import { outputOf, startCatchwire } from "../test/example-repo.ts";
import { commitTree } from "../test/git-repo.ts";
import { fakeHarness } from "../test/fake-harness.ts";
import {
  addCaught,
  lines,
  mul,
  mulCaught,
  mutant,
  selectedSummary,
  subCaught,
} from "../test/select-repo.ts";

const timeoutForRepeatedRuns = 30_000;

const subSurvived =
  'mutants/math.toml:11: "sub returns the difference": survived (every test passed)';

const harnessWith = (asserts: string) => {
  const changed = fakeHarness.replace('if (title === "asserts") {', asserts);
  return changed === fakeHarness
    ? Effect.die("the fake harness has no asserts branch")
    : Effect.succeed(changed);
};

const decodeLine = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      kind: Schema.String,
      id: Schema.optionalKey(Schema.String),
      catcher: Schema.optionalKey(Schema.Struct({ harness: Schema.String })),
      outcome: Schema.optionalKey(Schema.String),
      cached: Schema.optionalKey(Schema.Union([Schema.Boolean, Schema.Int])),
      mutants: Schema.optionalKey(Schema.Int),
      caught: Schema.optionalKey(Schema.Int),
    }),
  ),
);

describe("catchwire changed --direct keeps caught verdicts in a cache", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect(
      "reuses every caught verdict on a second run, without starting a harness",
      () =>
        Effect.gen(function* () {
          const repo = yield* cacheRepo();
          expect(yield* repo.changed()).toStrictEqual({ code: 0, stdout: allTested, stderr: "" });
          expect(yield* repo.status).toBe("");
          expect(yield* repo.entries).toHaveLength(3);
          const started = yield* repo.harnessStarts;
          expect(started).toBeGreaterThan(0);
          expect(yield* repo.changed()).toStrictEqual({ code: 0, stdout: allCached, stderr: "" });
          expect(yield* repo.harnessStarts).toBe(started);
          expect(yield* repo.status).toBe("");
        }),
      timeoutForRepeatedRuns,
    );

    it.effect(
      "reports the mutants from the cache in --json",
      () =>
        Effect.gen(function* () {
          const repo = yield* cacheRepo();
          const first = yield* repo.changed(["--direct", "--json"]);
          const second = yield* repo.changed(["--direct", "--json"]);
          const shape = (stdout: string) =>
            Effect.forEach(stdout.trim().split("\n"), (line) => decodeLine(line));
          const mutant = (id: string, fromCache: boolean) => ({
            kind: "mutant",
            id,
            catcher: { harness: "fake" },
            outcome: "caught",
            ...(fromCache ? { cached: true } : {}),
          });
          const total = (fromCache: number) => ({
            kind: "summary",
            cached: fromCache,
            mutants: 3,
            caught: 3,
          });
          const ids = [
            "add returns the sum",
            "sub returns the difference",
            "mul returns the product",
          ];
          expect({ code: first.code, lines: yield* shape(first.stdout) }).toStrictEqual({
            code: 0,
            lines: [...ids.map((id) => mutant(id, false)), total(0)],
          });
          expect({ code: second.code, lines: yield* shape(second.stdout) }).toStrictEqual({
            code: 0,
            lines: [...ids.map((id) => mutant(id, true)), total(3)],
          });
        }),
      timeoutForRepeatedRuns,
    );

    it.effect(
      "runs a mutant again when a comment in its catcher's test changes",
      () =>
        Effect.gen(function* () {
          const repo = yield* cacheRepo();
          yield* repo.changed();
          yield* commitTree(repo.root, {
            "src/add.test.ts": "src/add.ts contains a + b\n# a note\n",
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
      "never stores a verdict other than caught",
      () =>
        Effect.gen(function* () {
          const repo = yield* cacheRepo();
          const original = "src/sub.ts contains a - b\n";
          yield* commitTree(repo.root, { "src/sub.test.ts": "# no assertion\n" });
          expect(yield* repo.changed()).toStrictEqual({
            code: 1,
            stdout: lines(
              selectedSummary(3),
              addCaught,
              subSurvived,
              mulCaught,
              summary(3, 0, "2 caught, 1 survived"),
            ),
            stderr: "",
          });
          expect(yield* repo.changed()).toStrictEqual({
            code: 1,
            stdout: lines(
              selectedSummary(3),
              cached(addCaught),
              subSurvived,
              cached(mulCaught),
              summary(1, 2, "2 caught, 1 survived"),
            ),
            stderr: "",
          });
          yield* commitTree(repo.root, { "src/sub.test.ts": original });
          expect(yield* repo.changed()).toStrictEqual({
            code: 0,
            stdout: lines(
              selectedSummary(3),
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
      "runs a cached mutant when its catcher stops catching it, and reuses the verdict once the catcher is restored",
      () =>
        Effect.gen(function* () {
          const repo = yield* cacheRepo();
          yield* repo.changed();
          const original = yield* textOf(`${repo.root}/src/sub.test.ts`);
          yield* commitTree(repo.root, { "src/sub.test.ts": "# no assertion\n" });
          expect(yield* repo.changed()).toStrictEqual({
            code: 1,
            stdout: lines(
              selectedSummary(3),
              cached(addCaught),
              subSurvived,
              cached(mulCaught),
              summary(1, 2, "2 caught, 1 survived"),
            ),
            stderr: "",
          });
          yield* commitTree(repo.root, { "src/sub.test.ts": original });
          expect(yield* repo.changed()).toStrictEqual({ code: 0, stdout: allCached, stderr: "" });
        }),
      timeoutForRepeatedRuns,
    );

    it.effect(
      "stores nothing from a run whose harness writes a line that answers no request",
      () =>
        Effect.gen(function* () {
          const loudRepo = (title: string) =>
            cacheRepo({
              "mutants/other.toml": `select = ["lib/**"]\n\n${mul}\n${mutant(
                "mul is checked loudly",
                { file: "lib/mul.ts", find: "a * b", replace: "a - b", test: "checks/mul.txt" },
              ).replace('title = "asserts"', `title = "${title}"`)}`,
            });
          const quiet = yield* loudRepo("asserts");
          expect((yield* quiet.changed()).code).toBe(0);
          expect(yield* quiet.entries).toHaveLength(4);
          const rerun = yield* quiet.changed();
          expect(rerun.code).toBe(0);
          expect(rerun.stdout.split("\n")).toContain(summary(0, 4, "4 caught"));
          const repo = yield* loudRepo("extra line");
          const first = yield* repo.changed();
          expect(first.code).toBe(1);
          expect(first.stdout).toContain('harness "fake" wrote a line that answers no request');
          expect(first.stdout).not.toContain("from the cache,");
          expect(yield* repo.entries).toStrictEqual([]);
          expect(yield* repo.changed()).toStrictEqual(first);
        }),
      timeoutForRepeatedRuns,
    );

    it.effect(
      "stores nothing from a run where a harness's extra line breaks the next mutant",
      () =>
        Effect.gen(function* () {
          const loud = mutant("mul is checked loudly", {
            file: "lib/mul.ts",
            find: "a * b",
            replace: "a - b",
            test: "checks/mul.txt",
          }).replace('title = "asserts"', 'title = "extra line"');
          const repo = yield* cacheRepo({
            "mutants/other.toml": `select = ["lib/**"]\n\n${loud}\n${mul}`,
          });
          const first = yield* repo.changed(["--direct", "--jobs", "1"]);
          expect({ code: first.code, stdout: first.stdout }).toStrictEqual({
            code: 1,
            stdout: lines(
              selectedSummary(4),
              addCaught,
              subCaught,
              'mutants/other.toml:4: "mul is checked loudly": caught (assertion)',
              'mutants/other.toml:11: "mul returns the product": broken (the harness wrote a line that answers no request: not json)',
              summary(4, 0, "3 caught, 1 broken"),
            ),
          });
          expect(yield* repo.entries).toStrictEqual([]);
          expect(yield* repo.changed(["--direct", "--jobs", "1"])).toStrictEqual(first);
        }),
      timeoutForRepeatedRuns,
    );

    it.effect(
      "stores nothing from a run that fails after its mutants are caught",
      () =>
        Effect.gen(function* () {
          const copy = `\n[copy]\nopen = ["sh", "-c", 'cp -R . "$TMPDIR/{name}-$$" && echo "$TMPDIR/{name}-$$"']\nclose = ["false"]\n`;
          const repo = yield* cacheRepo({}, touched, copy);
          const first = yield* repo.changed();
          expect({ code: first.code, stdout: first.stdout }).toStrictEqual({
            code: 2,
            stdout: allTested,
          });
          expect(yield* repo.entries).toStrictEqual([]);
          const second = yield* repo.changed();
          expect({ code: second.code, stdout: second.stdout }).toStrictEqual({
            code: 2,
            stdout: allTested,
          });
        }),
      timeoutForRepeatedRuns,
    );

    it.effect(
      "stores nothing from a run whose copy fails to close, even when a mutant survives",
      () =>
        Effect.gen(function* () {
          const copy = `\n[copy]\nopen = ["sh", "-c", 'cp -R . "$TMPDIR/{name}-$$" && echo "$TMPDIR/{name}-$$"']\nclose = ["false"]\n`;
          const repo = yield* cacheRepo({}, touched, copy);
          yield* commitTree(repo.root, {
            "harness.cjs": yield* harnessWith(
              'if (title === "asserts" && run.test !== "src/sub.test.ts") {',
            ),
          });
          const tested = {
            code: 1,
            stdout: lines(
              selectedSummary(3),
              addCaught,
              subSurvived,
              mulCaught,
              summary(3, 0, "2 caught, 1 survived"),
            ),
          };
          const first = yield* repo.changed();
          expect({ code: first.code, stdout: first.stdout }).toStrictEqual(tested);
          expect(first.stderr).toContain("could not close the copy");
          expect(yield* repo.entries).toStrictEqual([]);
          const second = yield* repo.changed();
          expect({ code: second.code, stdout: second.stdout }).toStrictEqual(tested);
        }),
      timeoutForRepeatedRuns,
    );

    it.effect(
      "names the cached verdict it cannot forget, so a person can delete it",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const repo = yield* cacheRepo();
          yield* repo.changed();
          yield* commitTree(repo.root, {
            "harness.cjs": yield* harnessWith(
              'if (title === "asserts" && run.test !== "src/sub.test.ts") {',
            ),
          });
          yield* fs.chmod(repo.cache, 0o500);
          const forced = yield* repo
            .changed(["--direct", "--force"])
            .pipe(Effect.ensuring(Effect.orDie(fs.chmod(repo.cache, 0o700))));
          expect(forced.code).toBe(1);
          expect(forced.stdout).toContain(`${subSurvived}\n`);
          const named = forced.stderr.match(
            /^catchwire: cannot remove the cache entry "([^"]+)": .+\ncatchwire: delete it, or later runs report its mutant caught from the cache\n/u,
          );
          expect(named?.[1]).toMatch(new RegExp(`^${repo.cache}/[0-9a-f]{64}\\.json$`, "u"));
          yield* fs.remove(named?.[1] ?? "");
          expect(yield* repo.changed()).toStrictEqual({
            code: 1,
            stdout: lines(
              selectedSummary(3),
              cached(addCaught),
              subSurvived,
              cached(mulCaught),
              summary(1, 2, "2 caught, 1 survived"),
            ),
            stderr: "",
          });
        }),
      timeoutForRepeatedRuns,
    );

    it.effect(
      "forgets a cached verdict once a run finds its mutant survives",
      () =>
        Effect.gen(function* () {
          const repo = yield* cacheRepo();
          yield* repo.changed();
          yield* commitTree(repo.root, {
            "harness.cjs": yield* harnessWith(
              'if (title === "asserts" && run.test !== "src/sub.test.ts") {',
            ),
          });
          expect(yield* repo.changed()).toStrictEqual({ code: 0, stdout: allCached, stderr: "" });
          const survived = (fromCache: boolean) => ({
            code: 1,
            stdout: lines(
              selectedSummary(3),
              fromCache ? cached(addCaught) : addCaught,
              subSurvived,
              fromCache ? cached(mulCaught) : mulCaught,
              summary(fromCache ? 1 : 3, fromCache ? 2 : 0, "2 caught, 1 survived"),
            ),
            stderr: "",
          });
          expect(yield* repo.changed(["--direct", "--force"])).toStrictEqual(survived(false));
          expect(yield* repo.changed()).toStrictEqual(survived(true));
        }),
      timeoutForRepeatedRuns,
    );

    it.effect(
      "forgets the cached verdicts of a catcher that fails on the unmutated source",
      () =>
        Effect.gen(function* () {
          const repo = yield* cacheRepo();
          yield* repo.changed();
          yield* commitTree(repo.root, {
            "harness.cjs": yield* harnessWith(
              'if (title === "asserts" && run.test === "src/sub.test.ts") return reply("failed", { reason: "assertion" });\n  if (title === "asserts") {',
            ),
          });
          const failing = {
            code: 1,
            stdout: lines(
              selectedSummary(3),
              'src/sub.test.ts: "asserts": fails on the unmutated source (assertion)',
              "1 catcher fails on the unmutated source, so catchwire applied no mutant",
            ),
            stderr: "",
          };
          expect(yield* repo.changed(["--direct", "--force"])).toStrictEqual(failing);
          expect(yield* repo.changed()).toStrictEqual(failing);
        }),
      timeoutForRepeatedRuns,
    );

    it.effect(
      "never reads the cache in run or in changed without --direct",
      () =>
        Effect.gen(function* () {
          const repo = yield* cacheRepo();
          expect(yield* repo.changed()).toStrictEqual({ code: 0, stdout: allTested, stderr: "" });
          expect(yield* repo.changed()).toStrictEqual({ code: 0, stdout: allCached, stderr: "" });
          const started = yield* repo.harnessStarts;
          expect(yield* repo.changed([], "run")).toStrictEqual({
            code: 0,
            stdout: lines(addCaught, subCaught, mulCaught, "3 mutants tested in Xs: 3 caught"),
            stderr: "",
          });
          expect(yield* repo.harnessStarts).toBeGreaterThan(started);
          expect(yield* repo.changed([])).toStrictEqual({
            code: 0,
            stdout: lines(
              selectedSummary(3),
              addCaught,
              subCaught,
              mulCaught,
              "3 mutants tested in Xs: 3 caught",
            ),
            stderr: "",
          });
          expect(yield* repo.status).toBe("");
        }),
      timeoutForRepeatedRuns,
    );

    it.effect(
      "runs every mutant again when catchwire.toml or a lockfile changes",
      () =>
        Effect.gen(function* () {
          const repo = yield* cacheRepo();
          yield* repo.changed();
          const toml = yield* textOf(`${repo.root}/catchwire.toml`);
          yield* commitTree(repo.root, { "catchwire.toml": `${toml}# a comment\n` });
          expect(yield* repo.changed()).toStrictEqual({ code: 0, stdout: allTested, stderr: "" });
          yield* commitTree(repo.root, { "bun.lock": "{ }\n" });
          expect(yield* repo.changed()).toStrictEqual({ code: 0, stdout: allTested, stderr: "" });
          yield* commitTree(repo.root, { "Cargo.lock": "version = 4\n" });
          expect(yield* repo.changed()).toStrictEqual({ code: 0, stdout: allTested, stderr: "" });
          expect(yield* repo.changed()).toStrictEqual({ code: 0, stdout: allCached, stderr: "" });
          expect(yield* repo.status).toBe("");
        }),
      timeoutForRepeatedRuns,
    );

    it.effect(
      "shares the cache between two runs that start at once",
      () =>
        Effect.gen(function* () {
          const repo = yield* cacheRepo();
          const launch = repo.launch;
          const args = ["changed", "--direct", "main"];
          const [one, two] = yield* Effect.all(
            [
              Effect.flatMap(startCatchwire(launch, args), outputOf),
              Effect.flatMap(startCatchwire(launch, args), outputOf),
            ],
            { concurrency: 2 },
          ).pipe(Effect.scoped);
          expect([one?.code, one?.stderr, two?.code, two?.stderr]).toStrictEqual([0, "", 0, ""]);
          expect(yield* repo.changed()).toStrictEqual({ code: 0, stdout: allCached, stderr: "" });
          expect(yield* repo.status).toBe("");
        }),
      timeoutForRepeatedRuns,
    );

    it.effect(
      "runs every mutant under --force, and stores what it catches",
      () =>
        Effect.gen(function* () {
          const repo = yield* cacheRepo();
          expect(yield* repo.changed(["--direct", "--force"])).toStrictEqual({
            code: 0,
            stdout: allTested,
            stderr: "",
          });
          expect(yield* repo.changed(["--direct", "--force"])).toStrictEqual({
            code: 0,
            stdout: allTested,
            stderr: "",
          });
          expect(yield* repo.changed()).toStrictEqual({ code: 0, stdout: allCached, stderr: "" });
        }),
      timeoutForRepeatedRuns,
    );

    it.effect(
      "refuses --force without --direct",
      () =>
        Effect.gen(function* () {
          const repo = yield* cacheRepo();
          expect(yield* repo.changed(["--force"])).toStrictEqual({
            code: 2,
            stdout: "",
            stderr: "catchwire: --force requires --direct\n",
          });
        }),
      timeoutForRepeatedRuns,
    );
  });
});
