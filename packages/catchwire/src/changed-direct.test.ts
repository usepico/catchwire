import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { commitTree } from "../test/git-repo.ts";
import {
  add,
  addCaught,
  base,
  changedAfter,
  config,
  decodeSummary,
  diagnostic,
  lines,
  math,
  mul,
  mulCaught,
  mutant,
  nothing,
  selectedSummary,
  subCaught,
} from "../test/select-repo.ts";

describe("catchwire changed --direct selects existing mutants only by their own paths", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect("selects no existing mutant through a select glob under --direct", () =>
      Effect.gen(function* () {
        const helper = (root: string) =>
          commitTree(root, { "src/helper.ts": "export const helper = 1; // one\n" });
        const text = yield* changedAfter(base, helper, ["--direct"]);
        expect(text).toStrictEqual({ code: 0, stdout: nothing, stderr: "" });
        const json = yield* changedAfter(base, helper, ["--direct", "--json"]);
        const summary = yield* decodeSummary(json.stdout.trim().split("\n").at(-1));
        expect({ code: json.code, ...summary }).toStrictEqual({ code: 0, changed: 0, selected: 0 });
      }),
    );

    it.effect("selects no existing mutant through a mutant's own select under --direct", () =>
      Effect.gen(function* () {
        const tree = { ...base, "mutants/math.toml": math("", 'select = ["src/helper.ts"]\n') };
        const helper = (root: string) =>
          commitTree(root, { "src/helper.ts": "export const helper = 1; // one\n" });
        const wide = yield* changedAfter(tree, helper);
        expect(wide).toStrictEqual({
          code: 0,
          stdout: lines(selectedSummary(1), subCaught, "1 mutant tested in Xs: 1 caught"),
          stderr: "",
        });
        const direct = yield* changedAfter(tree, helper, ["--direct"]);
        expect(direct).toStrictEqual({ code: 0, stdout: nothing, stderr: "" });
      }),
    );

    it.effect("runs a mutant whose also file changed under --direct", () =>
      Effect.gen(function* () {
        const shared = mutant("mul uses the helper", {
          file: "lib/mul.ts",
          find: "a * b",
          replace: "a / b",
          test: "checks/mul.txt",
          more: '\n[[mutant.also]]\nfile = "src/helper.ts"\nfind = "1"\nreplace = "2"\n',
        });
        const result = yield* changedAfter(
          { ...base, "mutants/other.toml": shared },
          (root) => commitTree(root, { "src/helper.ts": "export const helper = 1; // one\n" }),
          ["--direct"],
        );
        expect(result).toStrictEqual({
          code: 0,
          stdout: lines(
            selectedSummary(1),
            'mutants/other.toml:2: "mul uses the helper": caught (assertion)',
            "1 mutant tested in Xs, 0 from the cache: 1 caught",
          ),
          stderr: "",
        });
      }),
    );

    it.effect("lists a source file that gained code with no mutant under --direct", () =>
      Effect.gen(function* () {
        const result = yield* changedAfter(
          { ...base, "catchwire.toml": config('\n[changed]\nsource = ["src/**/*.ts"]\n') },
          (root) =>
            commitTree(root, {
              "src/helper.ts": "export const helper = 1;\nexport const two = 2;\n",
            }),
          ["--direct"],
        );
        expect(result).toStrictEqual({
          code: 1,
          stdout: lines(
            "src/helper.ts: gained code, and no added or changed mutant names it as its file",
            "1 source file gained code since main, 1 with no added or changed mutant; 0 mutants added or changed, 0 selected by changed files",
          ),
          stderr: "",
        });
      }),
    );

    it.effect("runs only the mutant whose file changed under --direct, and counts it", () =>
      Effect.gen(function* () {
        const sum = (root: string) =>
          commitTree(root, { "src/add.ts": "export const add = (a, b) => a + b; // sum\n" });
        const result = yield* changedAfter(base, sum, ["--direct"]);
        expect(result).toStrictEqual({
          code: 0,
          stdout: lines(
            selectedSummary(1),
            addCaught,
            "1 mutant tested in Xs, 0 from the cache: 1 caught",
          ),
          stderr: "",
        });
        const json = yield* changedAfter(base, sum, ["--direct", "--json"]);
        const summary = yield* decodeSummary(json.stdout.trim().split("\n").at(-1));
        expect({ code: json.code, ...summary }).toStrictEqual({ code: 0, changed: 0, selected: 1 });
      }),
    );

    it.effect("runs only the mutant whose catcher test changed under --direct", () =>
      Effect.gen(function* () {
        const result = yield* changedAfter(
          base,
          (root) =>
            commitTree(root, { "src/sub.test.ts": "src/sub.ts contains a - b\n# a note\n" }),
          ["--direct"],
        );
        expect(result).toStrictEqual({
          code: 0,
          stdout: lines(
            selectedSummary(1),
            subCaught,
            "1 mutant tested in Xs, 0 from the cache: 1 caught",
          ),
          stderr: "",
        });
      }),
    );

    it.effect(
      "runs a catcher directory's mutants under --direct when a file under it changes",
      () =>
        Effect.gen(function* () {
          const result = yield* changedAfter(
            {
              ...base,
              "diagnostics.txt": "",
              "mutants/math.toml": diagnostic,
              "mutants/other.toml": mul,
            },
            (root) => commitTree(root, { "checks/new.txt": "new\n" }),
            ["--direct"],
          );
          expect(result).toStrictEqual({
            code: 1,
            stdout: lines(
              selectedSummary(1),
              'mutants/math.toml:2: "add is checked": survived (the harness reported no diagnostic)',
              "1 mutant tested in Xs, 0 from the cache: 1 survived",
            ),
            stderr: "",
          });
        }),
    );

    it.effect("runs every mutant under --direct when a changed file matches [select] always", () =>
      Effect.gen(function* () {
        const always = config('\n[select]\nalways = ["catchwire.toml"]\n');
        const result = yield* changedAfter(
          { ...base, "catchwire.toml": always },
          (root) => commitTree(root, { "catchwire.toml": `${always}# a comment\n` }),
          ["--direct"],
        );
        expect(result).toStrictEqual({
          code: 0,
          stdout: lines(
            selectedSummary(3),
            addCaught,
            subCaught,
            mulCaught,
            "3 mutants tested in Xs, 0 from the cache: 3 caught",
          ),
          stderr: "",
        });
      }),
    );

    it.effect("runs an added mutant under --direct, and no other", () =>
      Effect.gen(function* () {
        const minus = mutant("add does not subtract", {
          file: "src/add.ts",
          find: "a + b",
          replace: "a - b",
          test: "src/add.test.ts",
        });
        const result = yield* changedAfter(
          base,
          (root) =>
            commitTree(root, { "mutants/math.toml": `${math('select = ["src/**"]')}\n${minus}` }),
          ["--direct"],
        );
        expect(result).toStrictEqual({
          code: 0,
          stdout: lines(
            selectedSummary(0, 1),
            'mutants/math.toml:18: "add does not subtract": caught (assertion)',
            "1 mutant tested in Xs, 0 from the cache: 1 caught",
          ),
          stderr: "",
        });
      }),
    );

    it.effect("runs an existing mutant whose edit changed under --direct, and no other", () =>
      Effect.gen(function* () {
        const times = mutant("sub returns the difference", {
          file: "src/sub.ts",
          find: "a - b",
          replace: "a * b",
          test: "src/sub.test.ts",
        });
        const result = yield* changedAfter(
          base,
          (root) =>
            commitTree(root, { "mutants/math.toml": `select = ["src/**"]\n\n${add()}\n${times}` }),
          ["--direct"],
        );
        expect(result).toStrictEqual({
          code: 0,
          stdout: lines(
            selectedSummary(0, 1),
            subCaught,
            "1 mutant tested in Xs, 0 from the cache: 1 caught",
          ),
          stderr: "",
        });
      }),
    );
  });
});
