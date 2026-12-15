import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { allCached, allTested, cached, cacheRepo, summary, textOf } from "../test/cache-repo.ts";
import { outputOf, startCatchwire } from "../test/example-repo.ts";
import { commitTree } from "../test/git-repo.ts";
import { addCaught, lines, mulCaught, selectedSummary, subCaught } from "../test/select-repo.ts";

const timeoutForRepeatedRuns = 30_000;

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
          const subSurvived =
            'mutants/math.toml:11: "sub returns the difference": survived (every test passed)';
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
      "runs a cached mutant when its catcher no longer catches it",
      () =>
        Effect.gen(function* () {
          const repo = yield* cacheRepo();
          yield* repo.changed();
          yield* commitTree(repo.root, { "src/sub.test.ts": "# no assertion\n" });
          const result = yield* repo.changed();
          expect(result.code).toBe(1);
          expect(result.stdout).toContain(
            'mutants/math.toml:11: "sub returns the difference": survived (every test passed)\n',
          );
        }),
      timeoutForRepeatedRuns,
    );

    it.effect(
      "never reads the cache in run or in changed without --direct",
      () =>
        Effect.gen(function* () {
          const repo = yield* cacheRepo();
          yield* repo.changed();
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
