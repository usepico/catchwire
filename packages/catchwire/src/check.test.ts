import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { addRepo, catchwire, checked, config, exampleRepo } from "../test/example-repo.ts";

const { "catchwire.toml": _config, ...withoutConfig } = addRepo;

describe("catchwire check", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect("exits 0 and counts the mutants when every catalog checks out", () =>
      Effect.gen(function* () {
        expect(yield* checked(addRepo)).toStrictEqual({
          code: 0,
          stdout: "1 mutant in 1 catalog checks out\n",
          stderr: "",
        });
      }),
    );

    it.effect("reports every problem of a run, one line each, then their count", () =>
      Effect.gen(function* () {
        const broken = (id: string, find: string) => `[[mutant]]
id = "${id}"
file = "src/add.ts"
find = "${find}"
replace = "0"
catcher = { test = "src/add.test.ts", title = "adds" }
`;
        expect(
          yield* checked({
            ...addRepo,
            "mutants/add.toml": [
              broken("one", "a * b"),
              broken("two", "a / b"),
              broken("three", "a % b"),
            ].join("\n"),
          }),
        ).toStrictEqual({
          code: 1,
          stdout: [
            'mutants/add.toml:4: "one": find "a * b" matches 0 times in src/add.ts',
            'mutants/add.toml:11: "two": find "a / b" matches 0 times in src/add.ts',
            'mutants/add.toml:18: "three": find "a % b" matches 0 times in src/add.ts',
            "3 problems in 1 catalog",
            "",
          ].join("\n"),
          stderr: "",
        });
      }),
    );

    it.effect("exits 1 when a catalog glob matches no file, and names the glob", () =>
      Effect.gen(function* () {
        const result = yield* checked({
          ...addRepo,
          "catchwire.toml": config.replace(
            'catalogs = ["mutants/*.toml"]',
            'catalogs = ["mutants/*.toml", "other/*.toml"]',
          ),
        });
        expect(result).toStrictEqual({
          code: 1,
          stdout:
            'catchwire.toml:1: catalog glob "other/*.toml" matches no file\n1 problem in catchwire.toml\n',
          stderr: "",
        });
      }),
    );

    it.effect("checks only the files a catalog glob matches, not directories", () =>
      Effect.gen(function* () {
        const result = yield* checked({
          ...addRepo,
          "catchwire.toml": config.replace(
            'catalogs = ["mutants/*.toml"]',
            'catalogs = ["mutants/*.toml", "other/*.toml"]',
          ),
          "mutants/directory.toml/keep": "",
          "other/directory.toml/keep": "",
        });
        expect(result).toStrictEqual({
          code: 1,
          stdout:
            'catchwire.toml:1: catalog glob "other/*.toml" matches no file\n1 problem in catchwire.toml\n',
          stderr: "",
        });
      }),
    );

    it.effect("names a catalog that is a dangling symlink and checks the others", () =>
      Effect.gen(function* () {
        const result = yield* checked({
          ...addRepo,
          "mutants/broken.toml": { symlink: "missing.toml" },
        });
        expect(result).toStrictEqual({
          code: 1,
          stdout: "mutants/broken.toml: does not exist\n1 problem in 1 catalog\n",
          stderr: "",
        });
      }),
    );

    it.effect("exits 2 and names catchwire.toml when the current directory has none", () =>
      Effect.gen(function* () {
        const result = yield* checked(withoutConfig);
        expect(result.code).toBe(2);
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain("catchwire.toml: not found in the current directory");
      }),
    );

    it.effect("exits 2 when catchwire.toml is not valid TOML", () =>
      Effect.gen(function* () {
        const result = yield* checked({ ...addRepo, "catchwire.toml": "catalogs = [\n" });
        expect(result.code).toBe(2);
        expect(result.stderr).toMatch(/^catchwire\.toml: not valid TOML: /u);
      }),
    );

    it.effect("exits 2 and names the key when catchwire.toml has an unknown key", () =>
      Effect.gen(function* () {
        const result = yield* checked({
          ...addRepo,
          "catchwire.toml": config.replace("tests =", 'test = ["x"]\ntests ='),
        });
        expect(result).toStrictEqual({
          code: 2,
          stdout: "",
          stderr: 'catchwire.toml:4: unknown key "harness.vitest.test"\n',
        });
      }),
    );

    it.effect("exits 2 when a catalog glob leaves the repo root", () =>
      Effect.gen(function* () {
        const result = yield* checked({
          ...addRepo,
          "catchwire.toml": config.replace(
            'catalogs = ["mutants/*.toml"]',
            'catalogs = ["mutants/*.toml", "../*.toml"]',
          ),
        });
        expect(result).toStrictEqual({
          code: 2,
          stdout: "",
          stderr:
            'catchwire.toml:1: "catalogs[1]": "../*.toml" has a ".." segment or an escaped "/"; write it relative to the repo root\n',
        });
      }),
    );

    it.effect("exits 2 when a catalog glob leaves the repo root inside braces", () =>
      Effect.gen(function* () {
        const result = yield* checked({
          ...addRepo,
          "catchwire.toml": config.replace(
            'catalogs = ["mutants/*.toml"]',
            'catalogs = ["{../other,mutants}/*.toml"]',
          ),
        });
        expect(result).toStrictEqual({
          code: 2,
          stdout: "",
          stderr:
            'catchwire.toml:1: "catalogs[0]": "{../other,mutants}/*.toml" has a ".." segment or an escaped "/"; write it relative to the repo root\n',
        });
      }),
    );

    it.effect("exits 2 when catchwire.toml is not UTF-8 text", () =>
      Effect.gen(function* () {
        const [before = "", after = ""] = config.split("bunx");
        const utf8 = new TextEncoder();
        const result = yield* checked({
          ...addRepo,
          "catchwire.toml": new Uint8Array([...utf8.encode(before), 0xff, ...utf8.encode(after)]),
        });
        expect(result).toStrictEqual({
          code: 2,
          stdout: "",
          stderr: "catchwire.toml: is not UTF-8 text\n",
        });
      }),
    );

    it.effect("exits 2 when a harness command is empty", () =>
      Effect.gen(function* () {
        const result = yield* checked({
          ...addRepo,
          "catchwire.toml": config.replace(
            'command = ["bunx", "catchwire-vitest"]',
            "command = []",
          ),
        });
        expect(result.code).toBe(2);
        expect(result.stderr).toMatch(/^catchwire\.toml:5: "harness\.vitest\.command": /u);
      }),
    );

    it.effect("lists check in its help", () =>
      Effect.gen(function* () {
        const result = yield* catchwire(yield* exampleRepo({}), "--help");
        expect(result.code).toBe(0);
        expect(result.stdout).toMatch(/^SUBCOMMANDS\n {2}check {4}Check catchwire\.toml/mu);
      }),
    );
  });
});
