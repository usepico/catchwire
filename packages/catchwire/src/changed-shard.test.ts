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
  mutant,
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

const idOf = (name: string, n: number) => `${name} ${n === 0 ? "first" : "second"} rule holds`;

const named = (name: string, n: number, file: string, test: string, find: string) =>
  mutant(idOf(name, n), { file, test, find, replace: find.replace(/[+*-]/, "%") });

const catalogs = {
  "mutants/math.toml": `select = ["src/**"]\n\n${[
    named("add", 0, "src/add.ts", "src/add.test.ts", "a + b;"),
    named("sub", 0, "src/sub.ts", "src/sub.test.ts", "a - b;"),
    named("add", 1, "src/add.ts", "src/add.test.ts", "a + b + 1"),
  ].join("\n")}`,
  "mutants/other.toml": `select = ["lib/**"]\n\n${[
    named("mul", 0, "lib/mul.ts", "checks/mul.txt", "a * b;"),
    named("sub", 1, "src/sub.ts", "src/sub.test.ts", "a - b - 1"),
    named("mul", 1, "lib/mul.ts", "checks/mul.txt", "a * b * 1"),
  ].join("\n")}`,
};

const sixFiles = {
  "src/add.ts": "export const add = (a, b) => a + b;\nexport const addTwo = (a, b) => a + b + 1;\n",
  "src/sub.ts": "export const sub = (a, b) => a - b;\nexport const subTwo = (a, b) => a - b - 1;\n",
  "lib/mul.ts": "export const mul = (a, b) => a * b;\nexport const mulTwo = (a, b) => a * b * 1;\n",
  "src/add.test.ts": "src/add.ts contains a + b;\nsrc/add.ts contains a + b + 1\n",
  "src/sub.test.ts": "src/sub.ts contains a - b;\nsrc/sub.ts contains a - b - 1\n",
  "checks/mul.txt": "lib/mul.ts contains a * b;\nlib/mul.ts contains a * b * 1\n",
  ...catalogs,
};

const touchedSix = {
  "src/add.ts": `${sixFiles["src/add.ts"]}// touched\n`,
  "src/sub.ts": `${sixFiles["src/sub.ts"]}// touched\n`,
  "lib/mul.ts": `${sixFiles["lib/mul.ts"]}// touched\n`,
};

const sixRepo = () => cacheRepo(sixFiles, touchedSix);

const mutantIds = (stdout: string) =>
  stdout
    .trim()
    .split("\n")
    .map((line) => idsOf(line))
    .filter(({ kind }) => kind === "mutant")
    .map(({ id }) => id as string)
    .sort();

const idsRun = (repo: Effect.Success<ReturnType<typeof sixRepo>>, flags: ReadonlyArray<string>) =>
  Effect.map(repo.changed(["--json", "--jobs", "1", ...flags]), ({ stdout }) => mutantIds(stdout));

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
      "deals whole catchers, even when the catalog separates a catcher's mutants",
      () =>
        Effect.gen(function* () {
          const repo = yield* sixRepo();
          const ids = (...parts: ReadonlyArray<[string, number]>) =>
            parts.map(([name, n]) => idOf(name, n)).sort();
          const first = ids(["add", 0], ["add", 1], ["mul", 0], ["mul", 1]);
          const second = ids(["sub", 0], ["sub", 1]);
          expect(yield* idsRun(repo, ["--direct", "--force"])).toStrictEqual(
            [...first, ...second].sort(),
          );
          expect(yield* idsRun(repo, ["--direct", "--force", "--shard", "1/2"])).toStrictEqual(
            first,
          );
          expect(yield* idsRun(repo, ["--direct", "--force", "--shard", "2/2"])).toStrictEqual(
            second,
          );
        }),
      timeout,
    );

    it.effect(
      "replays the cached part and tests the rest, each shard over its own catchers",
      () =>
        Effect.gen(function* () {
          const repo = yield* sixRepo();
          const first = yield* repo.changed(["--direct", "--shard", "1/3"]);
          expect(first.code).toBe(0);
          expect(first.stdout).toContain(`shard 1/3 holds 2 of 6 mutants`);
          expect((yield* repo.entries).length).toBe(2);
          const second = yield* repo.changed(["--direct", "--shard", "2/2"]);
          expect(second.code).toBe(0);
          expect(second.stdout).toContain(summary(2, 0, "2 caught"));
          expect(second.stdout).not.toContain("from the cache\n");
          const third = yield* repo.changed(["--direct", "--shard", "1/2"]);
          expect(third.code).toBe(0);
          const shown = third.stdout.split("\n");
          expect(shown.filter((line) => line.endsWith(", from the cache"))).toHaveLength(2);
          expect(shown).toContain(summary(2, 2, "4 caught"));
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
