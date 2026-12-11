import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { addMutant, addRepo, catchwire, checked, exampleRepo } from "../test/example-repo.ts";

describe("catchwire check: catalogs", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect("fails a mutant id that two catalogs use, and names the first catalog", () =>
      Effect.gen(function* () {
        expect(yield* checked({ ...addRepo, "mutants/sum.toml": addMutant })).toStrictEqual({
          code: 1,
          stdout:
            'mutants/sum.toml:2: "add returns the sum": duplicate id: another mutant at mutants/add.toml:2 has it\n1 problem in 1 catalog\n',
          stderr: "",
        });
      }),
    );

    it.effect("fails a misspelled key and names the file and the key", () =>
      Effect.gen(function* () {
        expect(
          yield* checked({
            ...addRepo,
            "mutants/add.toml": addMutant.replace("catcher =", "cather ="),
          }),
        ).toStrictEqual({
          code: 1,
          stdout: [
            'mutants/add.toml:6: "add returns the sum": unknown key "cather"',
            'mutants/add.toml:1: "add returns the sum": missing key "catcher"',
            "2 problems in 1 catalog",
            "",
          ].join("\n"),
          stderr: "",
        });
      }),
    );

    it.effect("reports a misspelled key in the order of the catalog's mutants", () =>
      Effect.gen(function* () {
        const first = addMutant.replace('find = "a + b"', 'find = "a * b"');
        const second = addMutant
          .replace("add returns the sum", "add takes numbers")
          .replace("catcher =", "cather =");
        expect(
          yield* checked({ ...addRepo, "mutants/add.toml": `${first}\n${second}` }),
        ).toStrictEqual({
          code: 1,
          stdout: [
            'mutants/add.toml:4: "add returns the sum": find "a * b" matches 0 times in src/add.ts',
            'mutants/add.toml:13: "add takes numbers": unknown key "cather"',
            'mutants/add.toml:8: "add takes numbers": missing key "catcher"',
            "3 problems in 1 catalog",
            "",
          ].join("\n"),
          stderr: "",
        });
      }),
    );

    it.effect("fails an unknown key inside an also edit", () =>
      Effect.gen(function* () {
        expect(
          yield* checked({
            ...addRepo,
            "mutants/add.toml": `${addMutant}\n  [[mutant.also]]\n  fnid = "x"\n  find = "y"\n  replace = "z"\n`,
          }),
        ).toStrictEqual({
          code: 1,
          stdout:
            'mutants/add.toml:9: "add returns the sum": unknown key "also[0].fnid"\n1 problem in 1 catalog\n',
          stderr: "",
        });
      }),
    );

    it.effect("names a mutant without an id by its position", () =>
      Effect.gen(function* () {
        expect(
          yield* checked({
            ...addRepo,
            "mutants/add.toml": `${addMutant}\n${addMutant.replace('id = "add returns the sum"\n', "")}`,
          }),
        ).toStrictEqual({
          code: 1,
          stdout: 'mutants/add.toml:8: mutant 2: missing key "id"\n1 problem in 1 catalog\n',
          stderr: "",
        });
      }),
    );

    it.effect("fails a catalog that is not valid TOML, names it, and checks the others", () =>
      Effect.gen(function* () {
        const result = yield* checked({ ...addRepo, "mutants/broken.toml": "[[mutant]\n" });
        expect(result.code).toBe(1);
        expect(result.stdout).toMatch(
          /^mutants\/broken\.toml: not valid TOML: .+\n1 problem in 1 catalog\n$/u,
        );
      }),
    );

    it.effect("checks a catalog's mutants when the catalog has an unknown top-level key", () =>
      Effect.gen(function* () {
        expect(
          yield* checked({
            ...addRepo,
            "mutants/add.toml": `extra = true\n${addMutant.replace('find = "a + b"', 'find = "a * b"')}`,
          }),
        ).toStrictEqual({
          code: 1,
          stdout: [
            'mutants/add.toml:1: unknown key "extra"',
            'mutants/add.toml:5: "add returns the sum": find "a * b" matches 0 times in src/add.ts',
            "2 problems in 1 catalog",
            "",
          ].join("\n"),
          stderr: "",
        });
      }),
    );

    it.effect("names a catalog it cannot read and checks the others", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* exampleRepo({
          ...addRepo,
          "mutants/sum.toml": addMutant.replace("add returns the sum", "sum adds"),
        });
        yield* fs.chmod(`${root}/mutants/sum.toml`, 0o000);
        expect(yield* catchwire(root, "check")).toStrictEqual({
          code: 1,
          stdout: "mutants/sum.toml: cannot be read: permission denied\n1 problem in 1 catalog\n",
          stderr: "",
        });
      }),
    );
  });
});
