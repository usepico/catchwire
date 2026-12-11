import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { addMutant, addRepo, checked, config } from "../test/example-repo.ts";

const problems = (...lines: ReadonlyArray<string>) => ({
  code: 1,
  stdout: `${lines.join("\n")}\n`,
  stderr: "",
});

const second = (body: string) => `${addMutant}
[[mutant]]
id = "add takes numbers"
${body}`;

describe("catchwire check: catalog lines", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect("points a find that matches nothing at the line of its find key", () =>
      Effect.gen(function* () {
        expect(
          yield* checked({
            ...addRepo,
            "mutants/add.toml": second(`file = "src/add.ts"
find = "a * b"
replace = "a / b"
catcher = { test = "src/add.test.ts", title = "adds" }
`),
          }),
        ).toStrictEqual(
          problems(
            'mutants/add.toml:11: "add takes numbers": find "a * b" matches 0 times in src/add.ts',
            "1 problem in 1 catalog",
          ),
        );
      }),
    );

    it.effect("points a problem in an also edit at that edit's own key", () =>
      Effect.gen(function* () {
        expect(
          yield* checked({
            ...addRepo,
            "mutants/add.toml": `${addMutant}
  [[mutant.also]]
  find = "a * b"
  replace = "a / b"

  [[mutant.also]]
  find = "(a: number"
  replace = "(a: number"
`,
          }),
        ).toStrictEqual(
          problems(
            'mutants/add.toml:9: "add returns the sum": find "a * b" matches 0 times in src/add.ts',
            'mutants/add.toml:14: "add returns the sum": replace equals find "(a: number" in src/add.ts',
            "2 problems in 1 catalog",
          ),
        );
      }),
    );

    it.effect("points an unknown key at its line and a missing key at the mutant's header", () =>
      Effect.gen(function* () {
        expect(
          yield* checked({
            ...addRepo,
            "mutants/add.toml": second(`file = "src/add.ts"
fnid = "a + b"
replace = "a - b"
catcher = { test = "src/add.test.ts", title = "adds" }
`),
          }),
        ).toStrictEqual(
          problems(
            'mutants/add.toml:11: "add takes numbers": unknown key "fnid"',
            'mutants/add.toml:8: "add takes numbers": missing key "find"',
            "2 problems in 1 catalog",
          ),
        );
      }),
    );

    it.effect("points a duplicate id at its second use and names the line of the first", () =>
      Effect.gen(function* () {
        expect(
          yield* checked({ ...addRepo, "mutants/add.toml": `${addMutant}\n${addMutant}` }),
        ).toStrictEqual(
          problems(
            'mutants/add.toml:9: "add returns the sum": duplicate id: another mutant at mutants/add.toml:2 has it',
            "1 problem in 1 catalog",
          ),
        );
      }),
    );

    it.effect("counts only real [[mutant]] headers, not one inside a multiline find", () =>
      Effect.gen(function* () {
        expect(
          yield* checked({
            ...addRepo,
            "docs/example.toml": '[[mutant]]\nid = "x"\n',
            "mutants/add.toml": `[[mutant]]
id = "the example keeps its table"
file = "docs/example.toml"
find = '''
[[mutant]]
id = "x"
'''
replace = ""
catcher = { test = "src/add.test.ts", title = "adds" }

[[mutant]]
id = "add returns the sum"
file = "src/add.ts"
find = "a * b"
replace = "a - b"
catcher = { test = "src/add.test.ts", title = "adds" }

[[mutant]]
id = "add takes numbers"
file = "src/add.ts"
find = "a + b"
catcher = { test = "src/add.test.ts", title = "adds" }
`,
          }),
        ).toStrictEqual(
          problems(
            'mutants/add.toml:14: "add returns the sum": find "a * b" matches 0 times in src/add.ts',
            'mutants/add.toml:18: "add takes numbers": missing key "replace"',
            "2 problems in 1 catalog",
          ),
        );
      }),
    );

    it.effect("points catcher problems at the catcher's test and harness keys", () =>
      Effect.gen(function* () {
        expect(
          yield* checked({
            ...addRepo,
            "mutants/add.toml": `[[mutant]]
id = "add returns the sum"
file = "src/add.ts"
find = "a + b"
replace = "a - b"

  [mutant.catcher]
  test = "src/missing.test.ts"
  title = "adds"
  harness = "nope"
`,
          }),
        ).toStrictEqual(
          problems(
            'mutants/add.toml:8: "add returns the sum": the catcher\'s test src/missing.test.ts does not exist',
            'mutants/add.toml:10: "add returns the sum": the catcher names harness "nope", which catchwire.toml does not define (it defines "vitest")',
            "2 problems in 1 catalog",
          ),
        );
      }),
    );

    it.effect("reads keys such as __proto__ and constructor as plain keys", () =>
      Effect.gen(function* () {
        expect(
          yield* checked({
            ...addRepo,
            "catchwire.toml": config.replace("[harness.vitest]", "[harness.constructor]"),
            "mutants/add.toml": `${addMutant.replace(
              'title = "adds"',
              'title = "adds", harness = "constructor"',
            )}
[__proto__]
file = "src/elsewhere.ts"
`,
          }),
        ).toStrictEqual(
          problems('mutants/add.toml:8: unknown key "__proto__"', "1 problem in 1 catalog"),
        );
      }),
    );

    it.effect("points a catalog glob that matches no file at its line in catchwire.toml", () =>
      Effect.gen(function* () {
        expect(
          yield* checked({
            ...addRepo,
            "catchwire.toml": config.replace(
              'catalogs = ["mutants/*.toml"]',
              'catalogs = [\n  "mutants/*.toml",\n  "other/*.toml",\n]',
            ),
          }),
        ).toStrictEqual(
          problems(
            'catchwire.toml:3: catalog glob "other/*.toml" matches no file',
            "1 problem in catchwire.toml",
          ),
        );
      }),
    );

    it.effect("points a schema problem in catchwire.toml at its line, and exits 2", () =>
      Effect.gen(function* () {
        expect(
          yield* checked({ ...addRepo, "catchwire.toml": config.replace("command =", "comand =") }),
        ).toStrictEqual({
          code: 2,
          stdout: "",
          stderr: [
            'catchwire.toml:5: unknown key "harness.vitest.comand"',
            'catchwire.toml:3: missing key "harness.vitest.command"',
            "",
          ].join("\n"),
        });
      }),
    );
  });
});
