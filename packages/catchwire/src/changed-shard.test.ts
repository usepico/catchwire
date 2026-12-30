import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { cached, cacheRepo, summary, touched } from "../test/cache-repo.ts";
import { commitTree } from "../test/git-repo.ts";
import {
  addCaught,
  lines,
  mulCaught,
  nothing,
  selectedSummary,
  subCaught,
} from "../test/select-repo.ts";

const timeout = 60_000;

const subSurvived =
  'mutants/math.toml:11: "sub returns the difference": survived (every test passed)';

const held = (shard: string, mine: number) =>
  `${selectedSummary(3)}; shard ${shard} holds ${mine} of 3 mutants`;

const emptyShard = (shard: string, cache: boolean) =>
  lines(held(shard, 0), `0 mutants tested in Xs${cache ? ", 0 from the cache" : ""}`);

const uncoveredConfig = '\n[changed]\nsource = ["src/new.ts"]\n';
const newFile = { ...touched, "src/new.ts": "export const gained = 1;\n" };
const uncoveredLine =
  "src/new.ts: gained code, and no added or changed mutant names it as its file";
const uncoveredSummary = (shard: string, mine: number) =>
  `1 source file gained code since main, 1 with no added or changed mutant; 0 mutants added or changed, 3 selected by changed files; shard ${shard} holds ${mine} of 3 mutants`;

const idsOf = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ kind: Schema.String, id: Schema.optionalKey(Schema.String) }),
  ),
);

describe("catchwire changed --shard", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect(
      "deals the selected mutants by catcher, with and without --direct, and the parts add up",
      () =>
        Effect.gen(function* () {
          for (const flags of [["--direct", "--force"], []]) {
            const repo = yield* cacheRepo();
            const cache = flags.length > 0;
            const tested = (n: number, counts: string) =>
              cache ? summary(n, 0, counts) : `${n} mutants tested in Xs: ${counts}`;
            expect(yield* repo.changed([...flags, "--shard", "1/2"])).toStrictEqual({
              code: 0,
              stdout: lines(held("1/2", 2), addCaught, mulCaught, tested(2, "2 caught")),
              stderr: "",
            });
            expect(yield* repo.changed([...flags, "--shard", "2/2"])).toStrictEqual({
              code: 0,
              stdout: lines(
                held("2/2", 1),
                subCaught,
                cache ? summary(1, 0, "1 caught") : "1 mutant tested in Xs: 1 caught",
              ),
              stderr: "",
            });
            expect(yield* repo.changed([...flags, "--shard", "4/4"])).toStrictEqual({
              code: 0,
              stdout: emptyShard("4/4", cache),
              stderr: "",
            });
          }
        }),
      timeout,
    );

    it.effect(
      "refuses a shard that is not <index>/<count> with the message run gives",
      () =>
        Effect.gen(function* () {
          const repo = yield* cacheRepo();
          for (const shard of ["0/2", "3/2", "1/0", "a/b", "1"]) {
            const result = yield* repo.changed(["--shard", shard]);
            expect(result.code).toBe(2);
            expect(result.stderr).toContain(
              `Invalid value for flag --shard: "${shard}". Expected: <index>/<count> with 1 <= index <= count, such as 1/3`,
            );
          }
        }),
      timeout,
    );

    it.effect(
      "keeps the nothing-to-check line when the change selects no mutant",
      () =>
        Effect.gen(function* () {
          const repo = yield* cacheRepo({}, { "notes/todo.md": "# todo, again\n" });
          expect(yield* repo.changed(["--shard", "1/2"])).toStrictEqual({
            code: 0,
            stdout: nothing,
            stderr: "",
          });
        }),
      timeout,
    );

    it.effect(
      "deals over every selected mutant, not only those the cache lacks",
      () =>
        Effect.gen(function* () {
          const repo = yield* cacheRepo();
          yield* repo.changed(["--direct", "--shard", "1/2"]);
          expect(yield* repo.changed(["--direct", "--shard", "2/2"])).toStrictEqual({
            code: 0,
            stdout: lines(held("2/2", 1), subCaught, summary(1, 0, "1 caught")),
            stderr: "",
          });
          expect(yield* repo.changed(["--direct", "--shard", "1/2"])).toStrictEqual({
            code: 0,
            stdout: lines(
              held("1/2", 2),
              cached(addCaught),
              cached(mulCaught),
              summary(0, 2, "2 caught"),
            ),
            stderr: "",
          });
        }),
      timeout,
    );

    it.effect(
      "fails the shard that holds a surviving mutant, however the cache was filled",
      () =>
        Effect.gen(function* () {
          const repo = yield* cacheRepo();
          yield* commitTree(repo.root, { "src/sub.test.ts": "# no assertion\n" });
          const first = yield* repo.changed(["--direct", "--shard", "1/2"]);
          expect(first.code).toBe(0);
          const second = {
            code: 1,
            stdout: lines(held("2/2", 1), subSurvived, summary(1, 0, "1 survived")),
            stderr: "",
          };
          expect(yield* repo.changed(["--direct", "--shard", "2/2"])).toStrictEqual(second);
          expect(yield* repo.changed(["--direct", "--shard", "2/2"])).toStrictEqual(second);
        }),
      timeout,
    );

    it.effect(
      "reports a source file with no mutant in every shard, an empty one included",
      () =>
        Effect.gen(function* () {
          const repo = yield* cacheRepo({}, newFile, uncoveredConfig);
          const mine = { "1/2": 2, "2/2": 1, "4/4": 0 };
          for (const [shard, count] of Object.entries(mine)) {
            const result = yield* repo.changed(["--shard", shard]);
            expect(result.code).toBe(1);
            expect(result.stdout.split("\n").slice(0, 2)).toStrictEqual([
              uncoveredLine,
              uncoveredSummary(shard, count),
            ]);
          }
        }),
      timeout,
    );

    it.effect(
      "gives the same mutants with --jobs 2 and --json, and counts the whole change in the summary",
      () =>
        Effect.gen(function* () {
          const repo = yield* cacheRepo();
          const ids = (stdout: string) =>
            stdout
              .trim()
              .split("\n")
              .map((line) => idsOf(line))
              .filter(({ kind }) => kind === "mutant")
              .map(({ id }) => id);
          const jobs1 = yield* repo.changed([
            "--direct",
            "--force",
            "--json",
            "--shard",
            "1/2",
            "--jobs",
            "1",
          ]);
          const jobs2 = yield* repo.changed([
            "--direct",
            "--force",
            "--json",
            "--shard",
            "1/2",
            "--jobs",
            "2",
          ]);
          expect(ids(jobs2.stdout)).toStrictEqual([
            "add returns the sum",
            "mul returns the product",
          ]);
          expect(ids(jobs2.stdout)).toStrictEqual(ids(jobs1.stdout));
          expect(jobs2.stdout).toContain('"selected":3');
          expect(jobs2.stdout).toContain('"mutants":2');
        }),
      timeout,
    );
  });
});
