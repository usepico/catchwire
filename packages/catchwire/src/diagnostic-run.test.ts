import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import type { Tree } from "../test/example-repo.ts";
import {
  fakeConfig,
  fakeHarness,
  jsonLines,
  runIn,
  scratchDirectory,
} from "../test/fake-harness.ts";

const timeless = (stdout: string): string =>
  stdout.replace(/ tested in [\dm. ]+s/u, " tested in Xs");

const mutant = (
  id: string,
  {
    file = "diagnostics.txt",
    find = "none",
    replace,
    catcher,
    also = "",
  }: { file?: string; find?: string; replace: string; catcher: string; also?: string },
): string => `[[mutant]]
id = ${JSON.stringify(id)}
file = ${JSON.stringify(file)}
find = ${JSON.stringify(find)}
replace = ${JSON.stringify(replace)}
catcher = ${catcher}
${also}`;

const underChecks = '{ test = "checks", harness = "fake" }';
const pinned = '{ test = "checks/a.txt", harness = "fake", lines = ["pinned"] }';

const repo = (
  mutants: ReadonlyArray<string>,
  diagnostics = "none\n",
  config = fakeConfig(),
): Tree => ({
  "catchwire.toml": config,
  "harness.cjs": fakeHarness,
  "diagnostics.txt": diagnostics,
  "checks/a.txt": "first\npinned\n",
  "lib/b.txt": "other\n",
  "mutants/fake.toml": mutants.join("\n"),
});

describe("catchwire run: diagnostic catchers", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect("judges a mutant by where the diagnostics land", () =>
      Effect.gen(function* () {
        const result = yield* runIn(
          repo([
            mutant("a diagnostic under the test catches", {
              replace: "checks/a.txt:1",
              catcher: underChecks,
            }),
            mutant("a diagnostic on the pinned line catches", {
              replace: "checks/a.txt:2",
              catcher: pinned,
            }),
            mutant("a diagnostic off the pinned line survives", {
              replace: "checks/a.txt:1",
              catcher: pinned,
            }),
            mutant("a diagnostic outside the test is broken", {
              replace: "lib/b.txt:1",
              catcher: underChecks,
            }),
            mutant("no diagnostic survives", {
              file: "lib/b.txt",
              find: "other",
              replace: "changed",
              catcher: underChecks,
            }),
            mutant("the pinned line moves with the mutant's edits", {
              file: "checks/a.txt",
              find: "first",
              replace: "first\nadded",
              catcher: pinned,
              also: `
[[mutant.also]]
file = "diagnostics.txt"
find = "none"
replace = "checks/a.txt:3"
`,
            }),
          ]),
        );
        expect({ ...result, stdout: timeless(result.stdout) }).toMatchObject({
          code: 1,
          stdout: [
            'mutants/fake.toml:2: "a diagnostic under the test catches": caught (diagnostic)',
            'mutants/fake.toml:9: "a diagnostic on the pinned line catches": caught (diagnostic)',
            'mutants/fake.toml:16: "a diagnostic off the pinned line survives": survived (no diagnostic on the pinned line "pinned"; the first in checks/a.txt is at checks/a.txt:1: error FAKE1: declared)',
            'mutants/fake.toml:23: "a diagnostic outside the test is broken": broken (every diagnostic lands outside checks, the first at lib/b.txt:1: error FAKE1: declared)',
            'mutants/fake.toml:30: "no diagnostic survives": survived (the harness reported no diagnostic)',
            'mutants/fake.toml:37: "the pinned line moves with the mutant\'s edits": caught (diagnostic)',
            "6 mutants tested in Xs: 3 caught, 2 survived, 1 broken",
            "",
          ].join("\n"),
          stderr: "",
        });
      }),
    );

    it.effect("never counts a diagnostic outside the repo as under the catcher's test", () =>
      Effect.gen(function* () {
        const whole = '{ test = ".", harness = "fake" }';
        const result = yield* runIn(
          repo([
            mutant("a diagnostic in a parent directory is broken", {
              replace: "../outside.txt:1",
              catcher: whole,
            }),
            mutant("a diagnostic at an absolute path is broken", {
              replace: "/outside.txt:1",
              catcher: whole,
            }),
            mutant("a diagnostic in the repo is under its root", {
              replace: "lib/b.txt:1",
              catcher: whole,
            }),
          ]),
        );
        expect({ ...result, stdout: timeless(result.stdout) }).toMatchObject({
          code: 1,
          stdout: [
            'mutants/fake.toml:2: "a diagnostic in a parent directory is broken": broken (every diagnostic lands outside ., the first at ../outside.txt:1: error FAKE1: declared)',
            'mutants/fake.toml:9: "a diagnostic at an absolute path is broken": broken (every diagnostic lands outside ., the first at /outside.txt:1: error FAKE1: declared)',
            'mutants/fake.toml:16: "a diagnostic in the repo is under its root": caught (diagnostic)',
            "3 mutants tested in Xs: 1 caught, 2 broken",
            "",
          ].join("\n"),
          stderr: "",
        });
      }),
    );

    it.effect("judges a diagnostic by its path with . and .. segments resolved", () =>
      Effect.gen(function* () {
        const result = yield* runIn(
          repo([
            mutant("a diagnostic that leaves the test through .. is broken", {
              replace: "checks/../lib/b.txt:1",
              catcher: underChecks,
            }),
            mutant("a diagnostic under the test through ./ catches", {
              replace: "./checks/a.txt:1",
              catcher: underChecks,
            }),
            mutant("a diagnostic on the pinned line through ./ catches", {
              replace: "./checks/a.txt:2",
              catcher: pinned,
            }),
            mutant("a diagnostic that leaves the repo through .. is broken", {
              replace: "checks/../../outside.txt:1",
              catcher: '{ test = ".", harness = "fake" }',
            }),
          ]),
        );
        expect({ ...result, stdout: timeless(result.stdout) }).toMatchObject({
          code: 1,
          stdout: [
            'mutants/fake.toml:2: "a diagnostic that leaves the test through .. is broken": broken (every diagnostic lands outside checks, the first at lib/b.txt:1: error FAKE1: declared)',
            'mutants/fake.toml:9: "a diagnostic under the test through ./ catches": caught (diagnostic)',
            'mutants/fake.toml:16: "a diagnostic on the pinned line through ./ catches": caught (diagnostic)',
            'mutants/fake.toml:23: "a diagnostic that leaves the repo through .. is broken": broken (every diagnostic lands outside ., the first at ../outside.txt:1: error FAKE1: declared)',
            "4 mutants tested in Xs: 2 caught, 2 broken",
            "",
          ].join("\n"),
          stderr: "",
        });
      }),
    );

    it.effect("finds a pinned line in a file with CRLF line endings", () =>
      Effect.gen(function* () {
        const crlf = '{ test = "checks/crlf.txt", harness = "fake", lines = ["pinned"] }';
        const result = yield* runIn({
          ...repo([
            mutant("a diagnostic on the pinned line catches", {
              replace: "checks/crlf.txt:2",
              catcher: crlf,
            }),
            mutant("a diagnostic off the pinned line survives", {
              replace: "checks/crlf.txt:1",
              catcher: crlf,
            }),
          ]),
          "checks/crlf.txt": "first\r\npinned\r\n",
        });
        expect({ ...result, stdout: timeless(result.stdout) }).toMatchObject({
          code: 1,
          stdout: [
            'mutants/fake.toml:2: "a diagnostic on the pinned line catches": caught (diagnostic)',
            'mutants/fake.toml:9: "a diagnostic off the pinned line survives": survived (no diagnostic on the pinned line "pinned"; the first in checks/crlf.txt is at checks/crlf.txt:1: error FAKE1: declared)',
            "2 mutants tested in Xs: 1 caught, 1 survived",
            "",
          ].join("\n"),
          stderr: "",
        });
      }),
    );

    it.effect(
      "sends no title, and runs a catcher once on the unmutated source whatever its lines",
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const requests = path.join(yield* scratchDirectory, "requests.jsonl");
          const { code } = yield* runIn(
            repo(
              [
                mutant("one", { replace: "checks/a.txt:2", catcher: underChecks }),
                mutant("two", { replace: "checks/a.txt:1", catcher: underChecks }),
                mutant("three", { replace: "checks/a.txt:2", catcher: pinned }),
                mutant("four", {
                  replace: "checks/a.txt:1",
                  catcher: '{ test = "checks/a.txt", harness = "fake", lines = ["first"] }',
                }),
              ],
              "none\n",
              fakeConfig([`--requests=${requests}`]),
            ),
            ["--jobs", "1"],
          );
          expect(code).toBe(0);
          const run = (test: string, changed: ReadonlyArray<string>) => ({
            run: { test, changed, timeoutMs: 120000 },
          });
          expect(yield* jsonLines(requests)).toStrictEqual([
            { id: 1, ...run("checks", []) },
            { id: 2, ...run("checks/a.txt", []) },
            { id: 3, ...run("checks", ["diagnostics.txt"]) },
            { id: 4, ...run("checks", ["diagnostics.txt"]) },
            { id: 5, ...run("checks/a.txt", ["diagnostics.txt"]) },
            { id: 6, ...run("checks/a.txt", ["diagnostics.txt"]) },
          ]);
        }),
    );

    it.effect(
      "stops before any mutant when a diagnostic catcher fails on the unmutated source",
      () =>
        Effect.gen(function* () {
          const result = yield* runIn(
            repo(
              [mutant("one", { file: "lib/b.txt", find: "other", replace: "x", catcher: pinned })],
              "lib/b.txt:1\nchecks/a.txt:2\n",
            ),
          );
          expect(result).toMatchObject({
            code: 1,
            stdout: [
              "checks/a.txt: fails on the unmutated source (diagnostic)",
              "  lib/b.txt:1: error FAKE1: declared",
              "1 catcher fails on the unmutated source, so catchwire applied no mutant",
              "",
            ].join("\n"),
            stderr: "",
          });
        }),
    );
  });
});
