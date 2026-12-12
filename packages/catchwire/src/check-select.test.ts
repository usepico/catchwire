import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { addMutant, addRepo, checked, config } from "../test/example-repo.ts";

const lines = (...all: ReadonlyArray<string>): string => [...all, ""].join("\n");

describe("catchwire check reads select globs", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect("accepts select globs that each match a file", () =>
      Effect.gen(function* () {
        expect(
          yield* checked({
            ...addRepo,
            "catchwire.toml": `${config}\n[select]\nalways = ["catchwire.toml"]\n`,
            "mutants/add.toml": `select = ["./src/**", "!src/gone/**"]\n\n${addMutant}select = ["src/add.test.ts"]\n`,
          }),
        ).toStrictEqual({ code: 0, stdout: "1 mutant in 1 catalog checks out\n", stderr: "" });
      }),
    );

    it.effect("reports a select glob that matches no file, at the line of the glob", () =>
      Effect.gen(function* () {
        expect(
          yield* checked({
            ...addRepo,
            "catchwire.toml": `${config}\n[select]\nalways = [\n  "catchwire.toml",\n  "nowhere/**",\n]\n`,
            "mutants/add.toml": `select = ["srcx/**", "src", "!srcy/**"]\n\n${addMutant}select = ["docs/**"]\n`,
          }),
        ).toStrictEqual({
          code: 1,
          stdout: lines(
            'catchwire.toml:10: select glob "nowhere/**" matches no file',
            'mutants/add.toml:1: select glob "srcx/**" matches no file',
            'mutants/add.toml:1: select glob "src" matches no file',
            'mutants/add.toml:9: "add returns the sum": select glob "docs/**" matches no file',
            "4 problems in catchwire.toml and 1 catalog",
          ),
          stderr: "",
        });
      }),
    );

    it.effect(
      "reports a select glob at its key's line in a one-line list, else at its entry's",
      () =>
        Effect.gen(function* () {
          expect(
            yield* checked({
              ...addRepo,
              "catchwire.toml": `${config}\n[select]\nalways = ["nowhere/**"]\n`,
              "mutants/add.toml": `select = [\n  "src/**",\n  "srcx/**",\n]\n\n${addMutant}`,
            }),
          ).toStrictEqual({
            code: 1,
            stdout: lines(
              'catchwire.toml:8: select glob "nowhere/**" matches no file',
              'mutants/add.toml:3: select glob "srcx/**" matches no file',
              "2 problems in catchwire.toml and 1 catalog",
            ),
            stderr: "",
          });
        }),
    );

    it.effect("reports a select glob that leaves the repo, as it reports any glob", () =>
      Effect.gen(function* () {
        expect(
          yield* checked({
            ...addRepo,
            "mutants/add.toml": `select = ["/src/**", "!../src/**"]\n\n${addMutant}`,
          }),
        ).toStrictEqual({
          code: 1,
          stdout: lines(
            'mutants/add.toml:1: "select[0]": "/src/**" is an absolute path; write it relative to the repo root',
            'mutants/add.toml:1: "select[1]": "!../src/**" has a ".." segment or an escaped "/"; write it relative to the repo root',
            "2 problems in 1 catalog",
          ),
          stderr: "",
        });
      }),
    );
  });
});
