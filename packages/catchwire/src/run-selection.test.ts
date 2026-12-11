import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { addMutant, addRepo } from "../test/example-repo.ts";
import {
  fakeConfig,
  fakeHarness,
  fakeMutant,
  jsonLines,
  runIn,
  scratchDirectory,
} from "../test/fake-harness.ts";

const timeless = (stdout: string): string =>
  stdout.replace(/ tested in [\dm. ]+s/u, " tested in Xs");

const ids = (stdout: string): ReadonlyArray<string> =>
  stdout.split("\n").flatMap((line) => /^[^:]+:\d+: "([^"]+)"/u.exec(line)?.[1] ?? []);

const twoCatalogs = {
  "catchwire.toml": fakeConfig().replace(
    'catalogs = ["mutants/*.toml"]',
    'catalogs = ["mutants/**/*.toml"]',
  ),
  "harness.cjs": fakeHarness,
  "checks/value.txt": "1\n",
  "mutants/core/value.toml": fakeMutant("core: the value is one", { title: "expect 1" }),
  "mutants/core-extra/value.toml": fakeMutant("core-extra: the value is one", {
    title: "expect 1",
    replace: "3",
  }),
  "mutants/plugin/value.toml": fakeMutant("plugin: the value is one", {
    title: "expect 1",
    replace: "4",
  }),
};

describe("catchwire run: selection", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect("runs only the mutants of the catalogs under the given paths", () =>
      Effect.gen(function* () {
        expect(ids((yield* runIn(twoCatalogs, ["mutants/core"])).stdout)).toStrictEqual([
          "core: the value is one",
        ]);
        expect(
          ids(
            (yield* runIn(twoCatalogs, ["./mutants/plugin/", "mutants/core-extra/value.toml"]))
              .stdout,
          ),
        ).toStrictEqual(["core-extra: the value is one", "plugin: the value is one"]);
        expect(ids((yield* runIn(twoCatalogs, ["."])).stdout)).toHaveLength(3);
      }),
    );

    it.effect("exits 2 when a path holds no catalog or leaves the repo", () =>
      Effect.gen(function* () {
        expect(yield* runIn(twoCatalogs, ["mutants/core", "mutants/nope"])).toMatchObject({
          code: 2,
          stdout: "",
          stderr: 'catchwire: no catalog under "mutants/nope"\n',
        });
        expect(yield* runIn(twoCatalogs, ["../mutants"])).toMatchObject({
          code: 2,
          stderr: 'catchwire: "../mutants" is outside the repository\n',
        });
        expect(yield* runIn(twoCatalogs, ["/mutants"])).toMatchObject({
          code: 2,
          stderr: 'catchwire: "/mutants" is an absolute path; write it relative to the repo root\n',
        });
      }),
    );

    it.effect(
      "deals the catchers round-robin to the shards, with each catcher's mutants together",
      () =>
        Effect.gen(function* () {
          const repo = {
            "catchwire.toml": fakeConfig(),
            "harness.cjs": fakeHarness,
            "checks/value.txt": "1\n",
            "checks/other.txt": "1\n",
            "mutants/fake.toml": [
              fakeMutant("first catcher, first mutant", { title: "expect 1" }),
              fakeMutant("second catcher", { title: "expect 1", test: "checks/other.txt" }),
              fakeMutant("first catcher, second mutant", { title: "expect 1", replace: "3" }),
              fakeMutant("third catcher", { title: "absent" }),
            ].join("\n"),
          };
          expect(ids((yield* runIn(repo, ["--shard", "1/2"])).stdout)).toStrictEqual([
            "first catcher, first mutant",
            "first catcher, second mutant",
            "third catcher",
          ]);
          expect(ids((yield* runIn(repo, ["--shard", "2/2"])).stdout)).toStrictEqual([
            "second catcher",
          ]);
          const empty = yield* runIn(repo, ["--shard", "4/4"]);
          expect({ ...empty, stdout: timeless(empty.stdout) }).toMatchObject({
            code: 0,
            stdout: "0 mutants tested in Xs\n",
          });
        }),
    );

    it.effect("exits 2 on a --shard that is not <index>/<count> with 1 <= index <= count", () =>
      Effect.gen(function* () {
        for (const shard of ["0/2", "3/2", "1/0", "a/b", "1"]) {
          const result = yield* runIn(twoCatalogs, ["--shard", shard]);
          expect(result.code).toBe(2);
          expect(result.stderr).toContain(
            `Invalid value for flag --shard: "${shard}". Expected: <index>/<count> with 1 <= index <= count, such as 1/3`,
          );
        }
      }),
    );

    it.effect("prints check's problems and runs no test when a catalog has one", () =>
      Effect.gen(function* () {
        const requests = `${yield* scratchDirectory}/requests.jsonl`;
        const result = yield* runIn({
          ...addRepo,
          "catchwire.toml": fakeConfig([`--requests=${requests}`]).replace(
            'tests = ["checks/*.txt"]',
            'tests = ["**/*.test.ts"]',
          ),
          "harness.cjs": fakeHarness,
          "mutants/add.toml": addMutant.replace("a + b", "a * b"),
        });
        expect(result).toMatchObject({
          code: 1,
          stdout:
            'mutants/add.toml:4: "add returns the sum": find "a * b" matches 0 times in src/add.ts\n1 problem in 1 catalog\n',
          stderr: "",
        });
        expect(yield* jsonLines(requests)).toStrictEqual([]);
      }),
    );
  });
});
