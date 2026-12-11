import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { addMutant, addRepo, checked, exampleRepo } from "../test/example-repo.ts";

const withCatalog = (catalog: string) => checked({ ...addRepo, "mutants/add.toml": catalog });

const problem = (line: string) => ({
  code: 1,
  stdout: `${line}\n1 problem in 1 catalog\n`,
  stderr: "",
});

describe("catchwire check: paths in catalogs", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect("fails an absolute edit path", () =>
      Effect.gen(function* () {
        expect(
          yield* withCatalog(addMutant.replace('file = "src/add.ts"', 'file = "/src/add.ts"')),
        ).toStrictEqual(
          problem(
            'mutants/add.toml:3: "add returns the sum": "file": "/src/add.ts" is an absolute path; write it relative to the repo root',
          ),
        );
      }),
    );

    it.effect("fails an also path that leaves the repo root", () =>
      Effect.gen(function* () {
        expect(
          yield* withCatalog(`${addMutant}
  [[mutant.also]]
  file = "src/../../add.ts"
  find = "a + b"
  replace = "b + a"
`),
        ).toStrictEqual(
          problem(
            'mutants/add.toml:9: "add returns the sum": "also[0].file": "src/../../add.ts" is outside the repository',
          ),
        );
      }),
    );

    it.effect("fails a catcher test path that leaves the repo root", () =>
      Effect.gen(function* () {
        expect(
          yield* withCatalog(
            addMutant.replace('test = "src/add.test.ts"', 'test = "../add.test.ts"'),
          ),
        ).toStrictEqual(
          problem(
            'mutants/add.toml:6: "add returns the sum": "catcher.test": "../add.test.ts" is outside the repository',
          ),
        );
      }),
    );

    it.effect("fails an edit path whose symlink resolves outside the repo", () =>
      Effect.gen(function* () {
        const outside = yield* exampleRepo({ "add.ts": addRepo["src/add.ts"] ?? "" });
        expect(
          yield* checked({
            ...addRepo,
            "src/outside.ts": { symlink: `${outside}/add.ts` },
            "mutants/add.toml": addMutant.replace('file = "src/add.ts"', 'file = "src/outside.ts"'),
          }),
        ).toStrictEqual(
          problem(
            'mutants/add.toml:3: "add returns the sum": src/outside.ts is outside the repository',
          ),
        );
      }),
    );

    it.effect("fails an edit path whose parent directory is a symlink out of the repo", () =>
      Effect.gen(function* () {
        const outside = yield* exampleRepo({ "add.ts": addRepo["src/add.ts"] ?? "" });
        expect(
          yield* checked({
            ...addRepo,
            vendor: { symlink: outside },
            "mutants/add.toml": addMutant.replace('file = "src/add.ts"', 'file = "vendor/add.ts"'),
          }),
        ).toStrictEqual(
          problem(
            'mutants/add.toml:3: "add returns the sum": vendor/add.ts is outside the repository',
          ),
        );
      }),
    );

    it.effect("fails a catcher test whose symlink resolves outside the repo", () =>
      Effect.gen(function* () {
        const outside = yield* exampleRepo({ "add.test.ts": "" });
        expect(
          yield* checked({
            ...addRepo,
            "src/outside.test.ts": { symlink: `${outside}/add.test.ts` },
            "mutants/add.toml": addMutant.replace(
              'test = "src/add.test.ts"',
              'test = "src/outside.test.ts"',
            ),
          }),
        ).toStrictEqual(
          problem(
            `mutants/add.toml:6: "add returns the sum": the catcher's test src/outside.test.ts is outside the repository`,
          ),
        );
      }),
    );

    it.effect("reads a path with . and .. segments inside the repo as the plain path", () =>
      Effect.gen(function* () {
        expect(
          yield* withCatalog(
            addMutant
              .replace('file = "src/add.ts"', 'file = "./src/../src/add.ts"')
              .replace('test = "src/add.test.ts"', 'test = "./src/add.test.ts"'),
          ),
        ).toStrictEqual({ code: 0, stdout: "1 mutant in 1 catalog checks out\n", stderr: "" });
      }),
    );
  });
});
