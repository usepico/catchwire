import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { checked, type Tree } from "../test/example-repo.ts";

const config = `catalogs = ["mutants/*.toml"]

[harness.typecheck]
tests = ["src"]
command = ["catchwire-command", "tsc"]
`;

const kind = `export type Kind = "a" | "b";

export const label = (kind: Kind): string => {
  switch (kind) {
    case "a":
      return "A";
    case "b":
      return "B";
  }
};

/*
    case "b":
*/
`;

const repo = (catcher: string): Tree => ({
  "catchwire.toml": config,
  "src/kind.ts": kind,
  "mutants/kind.toml": `[[mutant]]
id = "a kind can be b"
file = "src/kind.ts"
find = ' | "b"'
replace = ""
catcher = ${catcher}
`,
});

describe("catchwire check: diagnostic catchers", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect("accepts a catcher with no title, whose test is a directory or a file", () =>
      Effect.gen(function* () {
        for (const test of ["src", "src/kind.ts"])
          expect(yield* checked(repo(`{ test = "${test}", harness = "typecheck" }`))).toStrictEqual(
            { code: 0, stdout: "1 mutant in 1 catalog checks out\n", stderr: "" },
          );
      }),
    );

    it.effect("accepts pinned lines that each equal exactly one line of the test file", () =>
      Effect.gen(function* () {
        expect(
          yield* checked(
            repo(
              `{ test = "src/kind.ts", harness = "typecheck", lines = ['    case "a":', "export const label = (kind: Kind): string => {"] }`,
            ),
          ),
        ).toStrictEqual({ code: 0, stdout: "1 mutant in 1 catalog checks out\n", stderr: "" });
      }),
    );

    it.effect("reads the pinned lines of a test file that no mutant edits", () =>
      Effect.gen(function* () {
        expect(
          yield* checked({
            ...repo(`{ test = "src/use.ts", harness = "typecheck", lines = ['label("b");'] }`),
            "src/use.ts": 'import { label } from "./kind.ts";\n\nlabel("b");\n',
          }),
        ).toStrictEqual({ code: 0, stdout: "1 mutant in 1 catalog checks out\n", stderr: "" });
      }),
    );

    it.effect("matches pinned lines in a file with CRLF line endings", () =>
      Effect.gen(function* () {
        expect(
          yield* checked({
            ...repo(`{ test = "src/kind.ts", harness = "typecheck", lines = ['    case "a":'] }`),
            "src/kind.ts": kind.replaceAll("\n", "\r\n"),
          }),
        ).toStrictEqual({ code: 0, stdout: "1 mutant in 1 catalog checks out\n", stderr: "" });
      }),
    );

    it.effect(
      "reports a pinned line that matches no line or two, and a pin that is only part of a line",
      () =>
        Effect.gen(function* () {
          const result = yield* checked(
            repo(`{ test = "src/kind.ts", harness = "typecheck", lines = [
  '    case "c":',
  '    case "b":',
  'case "a":',
] }`),
          );
          expect(result).toStrictEqual({
            code: 1,
            stdout: [
              `mutants/kind.toml:7: "a kind can be b": the pinned line "    case \\"c\\":" matches 0 lines in src/kind.ts`,
              `mutants/kind.toml:8: "a kind can be b": the pinned line "    case \\"b\\":" matches 2 lines in src/kind.ts`,
              `mutants/kind.toml:9: "a kind can be b": the pinned line "case \\"a\\":" matches 0 lines in src/kind.ts`,
              "3 problems in 1 catalog",
              "",
            ].join("\n"),
            stderr: "",
          });
        }),
    );

    it.effect("reports pinned lines in a directory", () =>
      Effect.gen(function* () {
        expect(
          yield* checked(repo(`{ test = "src", harness = "typecheck", lines = ["x"] }`)),
        ).toStrictEqual({
          code: 1,
          stdout: [
            `mutants/kind.toml:6: "a kind can be b": the catcher's test src is a directory, so it has no lines to pin`,
            "1 problem in 1 catalog",
            "",
          ].join("\n"),
          stderr: "",
        });
      }),
    );

    it.effect("rejects a catcher with both a title and pinned lines", () =>
      Effect.gen(function* () {
        const result = yield* checked(
          repo(`{ test = "src/kind.ts", title = "labels", lines = ["x"] }`),
        );
        expect(result).toStrictEqual({
          code: 1,
          stdout: [
            `mutants/kind.toml:6: "a kind can be b": "catcher.lines": a catcher with a title runs a test, so it pins no lines`,
            "1 problem in 1 catalog",
            "",
          ].join("\n"),
          stderr: "",
        });
      }),
    );

    it.effect("still requires a test catcher's test to be a file", () =>
      Effect.gen(function* () {
        expect(
          yield* checked(repo(`{ test = "src", title = "labels", harness = "typecheck" }`)),
        ).toStrictEqual({
          code: 1,
          stdout: [
            `mutants/kind.toml:6: "a kind can be b": the catcher's test src is not a file`,
            "1 problem in 1 catalog",
            "",
          ].join("\n"),
          stderr: "",
        });
      }),
    );
  });
});
