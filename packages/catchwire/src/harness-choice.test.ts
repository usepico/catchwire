import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import {
  addMutant,
  addRepo,
  catchwire,
  checked,
  config,
  exampleRepo,
} from "../test/example-repo.ts";

const twoHarnesses = `${config}
[harness.unit]
tests = ["src/**"]
command = ["bun", "test"]
`;

const catcher = 'catcher = { test = "src/add.test.ts", title = "adds" }';

describe("catchwire check: catchers", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect("fails a catcher whose test does not exist, and names the path", () =>
      Effect.gen(function* () {
        expect(
          yield* checked({
            ...addRepo,
            "mutants/add.toml": addMutant.replace("src/add.test.ts", "src/missing.test.ts"),
          }),
        ).toStrictEqual({
          code: 1,
          stdout:
            'mutants/add.toml:6: "add returns the sum": the catcher\'s test src/missing.test.ts does not exist\n1 problem in 1 catalog\n',
          stderr: "",
        });
      }),
    );

    it.effect("fails a catcher whose test matches no harness", () =>
      Effect.gen(function* () {
        expect(
          yield* checked({
            ...addRepo,
            "crates/x/src/lib.rs": "fn main() {}\n",
            "mutants/add.toml": addMutant.replace("src/add.test.ts", "crates/x/src/lib.rs"),
          }),
        ).toStrictEqual({
          code: 1,
          stdout:
            "mutants/add.toml:6: \"add returns the sum\": the catcher's test crates/x/src/lib.rs matches no harness's tests globs in catchwire.toml\n1 problem in 1 catalog\n",
          stderr: "",
        });
      }),
    );

    it.effect("fails a catcher whose test matches two harnesses, and names both", () =>
      Effect.gen(function* () {
        expect(yield* checked({ ...addRepo, "catchwire.toml": twoHarnesses })).toStrictEqual({
          code: 1,
          stdout:
            'mutants/add.toml:6: "add returns the sum": the catcher\'s test src/add.test.ts matches the tests globs of harnesses "vitest", "unit"; pick one with harness = "..." in the catcher\n1 problem in 1 catalog\n',
          stderr: "",
        });
      }),
    );

    it.effect("takes the harness a catcher names over the tests globs", () =>
      Effect.gen(function* () {
        expect(
          yield* checked({
            ...addRepo,
            "catchwire.toml": twoHarnesses,
            "mutants/add.toml": addMutant.replace(
              catcher,
              'catcher = { test = "src/add.test.ts", title = "adds", harness = "vitest" }',
            ),
          }),
        ).toStrictEqual({ code: 0, stdout: "1 mutant in 1 catalog checks out\n", stderr: "" });
      }),
    );

    it.effect("fails a catcher that names a harness catchwire.toml does not define", () =>
      Effect.gen(function* () {
        expect(
          yield* checked({
            ...addRepo,
            "mutants/add.toml": addMutant.replace(
              catcher,
              'catcher = { test = "src/add.test.ts", title = "adds", harness = "nope" }',
            ),
          }),
        ).toStrictEqual({
          code: 1,
          stdout:
            'mutants/add.toml:6: "add returns the sum": the catcher names harness "nope", which catchwire.toml does not define (it defines "vitest")\n1 problem in 1 catalog\n',
          stderr: "",
        });
      }),
    );

    it.effect("accepts a catcher test that exists but cannot be read", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* exampleRepo(addRepo);
        yield* fs.chmod(`${root}/src/add.test.ts`, 0o000);
        expect(yield* catchwire(root, "check")).toStrictEqual({
          code: 0,
          stdout: "1 mutant in 1 catalog checks out\n",
          stderr: "",
        });
      }),
    );
  });
});
