import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { addMutant, addRepo, checked } from "../test/example-repo.ts";

const withCatalog = (catalog: string) => checked({ ...addRepo, "mutants/add.toml": catalog });

const problem = (line: string, count = "1 problem in 1 catalog") => ({
  code: 1,
  stdout: `${line}\n${count}\n`,
  stderr: "",
});

describe("catchwire check: edits", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect("names the catalog, mutant, file and count when a find matches nothing", () =>
      Effect.gen(function* () {
        expect(
          yield* withCatalog(addMutant.replace('find = "a + b"', 'find = "a * b"')),
        ).toStrictEqual(
          problem(
            'mutants/add.toml: "add returns the sum": find "a * b" matches 0 times in src/add.ts',
          ),
        );
      }),
    );

    it.effect("fails a find that matches twice", () =>
      Effect.gen(function* () {
        expect(
          yield* checked({
            ...addRepo,
            "src/add.ts":
              "export const add = (a: number, b: number) => a + b;\nexport const plus = (a: number, b: number) => a + b;\n",
          }),
        ).toStrictEqual(
          problem(
            'mutants/add.toml: "add returns the sum": find "a + b" matches 2 times in src/add.ts',
          ),
        );
      }),
    );

    it.effect("shows the first line of a multi-line find", () =>
      Effect.gen(function* () {
        expect(
          yield* withCatalog(addMutant.replace('find = "a + b"', "find = '''\na * b\n'''")),
        ).toStrictEqual(
          problem(
            'mutants/add.toml: "add returns the sum": find "a * b..." matches 0 times in src/add.ts',
          ),
        );
      }),
    );

    it.effect("fails an edit whose file does not exist", () =>
      Effect.gen(function* () {
        expect(
          yield* withCatalog(addMutant.replace('file = "src/add.ts"', 'file = "src/sum.ts"')),
        ).toStrictEqual(
          problem('mutants/add.toml: "add returns the sum": src/sum.ts does not exist'),
        );
      }),
    );

    it.effect("applies also edits after the first, on the mutant's file by default", () =>
      Effect.gen(function* () {
        const result = yield* checked({
          ...addRepo,
          "src/add.ts":
            "export const add = (a: number, b: number) => a + b;\nexport const zero = 0;\n",
          "mutants/add.toml": `${addMutant}
  [[mutant.also]]
  find = "zero = 0"
  replace = "zero = 1"
`,
        });
        expect(result).toStrictEqual({
          code: 0,
          stdout: "1 mutant in 1 catalog checks out\n",
          stderr: "",
        });
      }),
    );

    it.effect("fails an also edit whose find only exists after an earlier edit", () =>
      Effect.gen(function* () {
        expect(
          yield* withCatalog(`${addMutant}
  [[mutant.also]]
  find = "a - b"
  replace = "a - b - 1"
`),
        ).toStrictEqual(
          problem(
            `mutants/add.toml: "add returns the sum": find "a - b" matches 0 times in src/add.ts (1 time after the mutant's earlier edits)`,
          ),
        );
      }),
    );

    it.effect("fails an also edit whose find an earlier edit replaced", () =>
      Effect.gen(function* () {
        expect(
          yield* withCatalog(`${addMutant}
  [[mutant.also]]
  find = "a + b"
  replace = "b + a"
`),
        ).toStrictEqual(
          problem(
            `mutants/add.toml: "add returns the sum": find "a + b" matches 1 time in src/add.ts (0 times after the mutant's earlier edits)`,
          ),
        );
      }),
    );

    it.effect("fails an edit whose replace equals its find", () =>
      Effect.gen(function* () {
        expect(
          yield* withCatalog(addMutant.replace('replace = "a - b"', 'replace = "a + b"')),
        ).toStrictEqual(
          problem(
            'mutants/add.toml: "add returns the sum": replace equals find "a + b" in src/add.ts',
          ),
        );
      }),
    );
  });
});
