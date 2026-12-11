import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { addMutant, addRepo, catchwire, checked, exampleRepo } from "../test/example-repo.ts";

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
            'mutants/add.toml:4: "add returns the sum": find "a * b" matches 0 times in src/add.ts',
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
            'mutants/add.toml:4: "add returns the sum": find "a + b" matches 2 times in src/add.ts',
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
            'mutants/add.toml:4: "add returns the sum": find "a * b..." matches 0 times in src/add.ts',
          ),
        );
      }),
    );

    it.effect("fails an edit whose file does not exist", () =>
      Effect.gen(function* () {
        expect(
          yield* withCatalog(addMutant.replace('file = "src/add.ts"', 'file = "src/sum.ts"')),
        ).toStrictEqual(
          problem('mutants/add.toml:3: "add returns the sum": src/sum.ts does not exist'),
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
            `mutants/add.toml:9: "add returns the sum": find "a - b" matches 0 times in src/add.ts (1 time after the mutant's earlier edits)`,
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
            `mutants/add.toml:9: "add returns the sum": find "a + b" matches 1 time in src/add.ts (0 times after the mutant's earlier edits)`,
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
            'mutants/add.toml:5: "add returns the sum": replace equals find "a + b" in src/add.ts',
          ),
        );
      }),
    );

    it.effect("treats ./src/add.ts and src/add.ts as one file when it orders edits", () =>
      Effect.gen(function* () {
        expect(
          yield* withCatalog(`${addMutant}
  [[mutant.also]]
  file = "./src/add.ts"
  find = "a + b"
  replace = "b + a"
`),
        ).toStrictEqual(
          problem(
            `mutants/add.toml:10: "add returns the sum": find "a + b" matches 1 time in src/add.ts (0 times after the mutant's earlier edits)`,
          ),
        );
      }),
    );

    it.effect("treats a symlink and the file it points to as one file when it orders edits", () =>
      Effect.gen(function* () {
        expect(
          yield* checked({
            ...addRepo,
            "src/link.ts": { symlink: "add.ts" },
            "mutants/add.toml": `${addMutant}
  [[mutant.also]]
  file = "src/link.ts"
  find = "a + b"
  replace = "b + a"
`,
          }),
        ).toStrictEqual(
          problem(
            `mutants/add.toml:10: "add returns the sum": find "a + b" matches 1 time in src/link.ts (0 times after the mutant's earlier edits)`,
          ),
        );
      }),
    );

    it.effect("fails an edit whose file is not UTF-8 text", () =>
      Effect.gen(function* () {
        expect(
          yield* checked({
            ...addRepo,
            "src/add.ts": new Uint8Array([0xff]),
            "mutants/add.toml": addMutant.replace('find = "a + b"', 'find = "\\uFFFD"'),
          }),
        ).toStrictEqual(
          problem('mutants/add.toml:3: "add returns the sum": src/add.ts is not UTF-8 text'),
        );
      }),
    );

    it.effect("fails an edit whose file it cannot read", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* exampleRepo(addRepo);
        yield* fs.chmod(`${root}/src/add.ts`, 0o000);
        expect(yield* catchwire(root, "check")).toStrictEqual(
          problem(
            'mutants/add.toml:3: "add returns the sum": src/add.ts cannot be read: permission denied',
          ),
        );
      }),
    );

    it.effect("quotes a path with a newline so each problem stays on one line", () =>
      Effect.gen(function* () {
        expect(
          yield* checked({
            ...addRepo,
            "src/a\nb.ts": "export const one = 1;\n",
            "mutants/add.toml": addMutant.replace('file = "src/add.ts"', 'file = "src/a\\nb.ts"'),
          }),
        ).toStrictEqual(
          problem(
            'mutants/add.toml:4: "add returns the sum": find "a + b" matches 0 times in "src/a\\nb.ts"',
          ),
        );
      }),
    );
  });
});
