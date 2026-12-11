import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { addMutant, addRepo, checked } from "../test/example-repo.ts";

const checksOut = { code: 0, stdout: "1 mutant in 1 catalog checks out\n", stderr: "" };

const crlf = (text: string) => text.replaceAll("\n", "\r\n");

const twoLines = (find: string) => ({
  ...addRepo,
  "src/add.ts": crlf("const a = 1;\nconst b = 2;\n"),
  "mutants/add.toml": crlf(`[[mutant]]
id = "a comes before b"
file = "src/add.ts"
find = ${find}
replace = "const b = 2;"
catcher = { test = "src/add.test.ts", title = "adds" }
`),
});

const dated = (find: string, text: string) => ({
  ...addRepo,
  "src/add.ts": `export const released = "${text}";\n`,
  "mutants/add.toml": addMutant.replace('find = "a + b"', `find = ${find}`),
});

const notValidToml = /^mutants\/add\.toml: not valid TOML: .+\n1 problem in 1 catalog\n$/u;

describe("catchwire check: catalog values", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect("keeps CRLF line endings in a multiline literal string", () =>
      Effect.gen(function* () {
        expect(yield* checked(twoLines("'''\nconst a = 1;\nconst b = 2;'''"))).toStrictEqual(
          checksOut,
        );
      }),
    );

    it.effect("keeps CRLF line endings in a multiline basic string", () =>
      Effect.gen(function* () {
        expect(yield* checked(twoLines('"""\nconst a = 1;\nconst b = 2;"""'))).toStrictEqual(
          checksOut,
        );
      }),
    );

    it.effect("fails a catalog that ends in a lone carriage return as not valid TOML", () =>
      Effect.gen(function* () {
        const result = yield* checked({
          ...addRepo,
          "mutants/add.toml": `${addMutant.trimEnd()}\r`,
        });
        expect(result.code).toBe(1);
        expect(result.stdout).toMatch(notValidToml);
      }),
    );

    it.effect("fails a catalog with an integer beyond 64 bits as not valid TOML", () =>
      Effect.gen(function* () {
        const result = yield* checked({
          ...addRepo,
          "mutants/add.toml": `${addMutant}size = 9223372036854775808\n`,
        });
        expect(result.code).toBe(1);
        expect(result.stdout).toMatch(notValidToml);
      }),
    );

    it.effect("reads a local date find as the text it is written as", () =>
      Effect.gen(function* () {
        expect(yield* checked(dated("1979-05-27", "1979-05-27"))).toStrictEqual(checksOut);
      }),
    );

    it.effect("reads a local time find as the text it is written as", () =>
      Effect.gen(function* () {
        expect(yield* checked(dated("07:32:00", "07:32:00"))).toStrictEqual(checksOut);
      }),
    );

    it.effect("reads a local date-time find as the text it is written as", () =>
      Effect.gen(function* () {
        expect(yield* checked(dated("1979-05-27T07:32:00", "1979-05-27T07:32:00"))).toStrictEqual(
          checksOut,
        );
      }),
    );
  });
});
