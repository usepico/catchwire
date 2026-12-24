import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Toml from "effect/encoding/Toml";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { catchwire, writeTree } from "../test/example-repo.ts";
import { fakeConfig, fakeHarness } from "../test/fake-harness.ts";
import { branchedRepo, changedIn, commitTree, git } from "../test/git-repo.ts";

const timeless = (stdout: string): string =>
  stdout.replace(/ tested in [\dm. ]+s/u, " tested in Xs");

const lines = (...all: ReadonlyArray<string>): string => [...all, ""].join("\n");

const changedConfig = (rules = "source = [\"src/**/*.ts\"]\nignore = ['^\\s*//']") =>
  fakeConfig([], `\n[changed]\n${rules}\n`);

const sourceMutant = (
  id: string,
  { file = "src/add.ts", find, replace }: { file?: string; find: string; replace: string },
): string => `[[mutant]]
id = ${JSON.stringify(id)}
file = ${JSON.stringify(file)}
find = ${JSON.stringify(find)}
replace = ${JSON.stringify(replace)}
catcher = { test = "checks/add.txt", title = ${JSON.stringify(`${file} contains ${find}`)} }
`;

const oneSource = "export const one = 1;\nexport const two = 2;\n";
const addSource = "export const add = (a: number, b: number) => a + b;\n";
const subSource = `${addSource}
export const sub = (a: number, b: number) => {
  return a - b;
};
`;
const sumMutant = sourceMutant("add returns the sum", { find: "a + b", replace: "a * b" });
const namedMutant = sourceMutant("add is named add", { find: "add = ", replace: "plus = " });
const subMutant = sourceMutant("sub returns the difference", { find: "a - b", replace: "a + b" });

const tenLines = Array.from({ length: 10 }, (_, index) => `export const n${index} = ${index};`);
const ten = lines(...tenLines);
const reworded = (kept: number): string =>
  lines("export const n0 = 100;", "export const n1 = 101;", ...tenLines.slice(2, kept));

const base = {
  "catchwire.toml": changedConfig(),
  "harness.cjs": fakeHarness,
  "checks/add.txt": "add\n",
  "src/add.ts": addSource,
  "src/one.ts": oneSource,
  "mutants/add.toml": [sumMutant, namedMutant].join("\n"),
};

const uncoveredOne = lines(
  "src/one.ts: gained code, and no added or changed mutant names it as its file",
  "1 source file gained code since main, 1 with no added or changed mutant; 0 mutants added or changed, 0 selected by changed files",
);

const ownIgnore = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = yield* fs.readFileString(path.join(import.meta.dirname, "../../../catchwire.toml"));
  const { changed } = yield* Schema.decodeUnknownEffect(
    Schema.Struct({ changed: Schema.Struct({ ignore: Schema.Array(Schema.String) }) }),
  )(Result.getOrThrow(Toml.parse(text)));
  return changed.ignore;
});

const nothing =
  "no source file gained code since main, no mutant was added or changed, and no changed file selects a mutant, so there is nothing to check\n";

describe("catchwire changed", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect("lists a source file that gained code with no added or changed mutant", () =>
      Effect.gen(function* () {
        const root = yield* branchedRepo(base);
        yield* commitTree(root, { "src/one.ts": `${oneSource}export const three = 3;\n` });
        expect(yield* changedIn(root)).toStrictEqual({ code: 1, stdout: uncoveredOne, stderr: "" });
      }),
    );

    it.effect(
      "runs the added mutant and those the changed file selects, and exits 0 when all are caught",
      () =>
        Effect.gen(function* () {
          const root = yield* branchedRepo(base);
          yield* commitTree(root, {
            "src/add.ts": subSource,
            "mutants/add.toml": [sumMutant, namedMutant, subMutant].join("\n"),
          });
          const result = yield* changedIn(root);
          expect({ ...result, stdout: timeless(result.stdout) }).toStrictEqual({
            code: 0,
            stdout: lines(
              "1 source file gained code since main; 1 mutant added or changed, 2 selected by changed files",
              'mutants/add.toml:2: "add returns the sum": caught (assertion)',
              'mutants/add.toml:9: "add is named add": caught (assertion)',
              'mutants/add.toml:16: "sub returns the difference": caught (assertion)',
              "3 mutants tested in Xs: 3 caught",
            ),
            stderr: "",
          });
        }),
    );

    it.effect("exits 1 when an added mutant survives", () =>
      Effect.gen(function* () {
        const root = yield* branchedRepo(base);
        yield* commitTree(root, {
          "src/add.ts": subSource,
          "mutants/sub.toml": sourceMutant("sub subtracts", {
            find: "return",
            replace: "return +",
          }),
        });
        const result = yield* changedIn(root);
        expect({ ...result, stdout: timeless(result.stdout) }).toStrictEqual({
          code: 1,
          stdout: lines(
            "1 source file gained code since main; 1 mutant added or changed, 2 selected by changed files",
            'mutants/add.toml:2: "add returns the sum": caught (assertion)',
            'mutants/add.toml:9: "add is named add": caught (assertion)',
            'mutants/sub.toml:2: "sub subtracts": survived (every test passed)',
            "3 mutants tested in Xs: 2 caught, 1 survived",
          ),
          stderr: "",
        });
      }),
    );

    it.effect("has nothing to check when a source file gains only ignored or blank lines", () =>
      Effect.gen(function* () {
        const root = yield* branchedRepo(base);
        yield* commitTree(root, { "src/one.ts": `${oneSource}// note\n  // more\n\n` });
        expect(yield* changedIn(root)).toStrictEqual({ code: 0, stdout: nothing, stderr: "" });
      }),
    );

    it.effect(
      "has nothing to check when an ignore pattern's match spans the lines a source file gained",
      () =>
        Effect.gen(function* () {
          const root = yield* branchedRepo({
            ...base,
            "catchwire.toml": changedConfig(
              "source = [\"src/**/*.ts\"]\nignore = ['^export \\{[^}]*\\} from [^;]*;']",
            ),
          });
          yield* commitTree(root, {
            "src/one.ts": `${oneSource}export {\n  add as plus,\n  add as sum,\n} from "./add.ts";\n`,
          });
          expect(yield* changedIn(root)).toStrictEqual({ code: 0, stdout: nothing, stderr: "" });
        }),
    );

    it.effect("quiets a line that a zero-width match of an ignore pattern starts on", () =>
      Effect.gen(function* () {
        const root = yield* branchedRepo({
          ...base,
          "catchwire.toml": changedConfig("source = [\"src/**/*.ts\"]\nignore = ['^(?=\\s*//)']"),
        });
        yield* commitTree(root, { "src/one.ts": `${oneSource}// note\n` });
        expect(yield* changedIn(root)).toStrictEqual({ code: 0, stdout: nothing, stderr: "" });
      }),
    );

    it.effect("with catchwire's own ignore patterns, quiets imports and comments but no code", () =>
      Effect.gen(function* () {
        const ignore = (yield* ownIgnore).map((pattern) => JSON.stringify(pattern)).join(", ");
        const root = yield* branchedRepo({
          ...base,
          "catchwire.toml": changedConfig(`source = ["src/**/*.ts"]\nignore = [${ignore}]`),
        });
        yield* commitTree(root, {
          "src/quiet.ts": [
            "// a comment",
            "/* a block",
            "   comment */",
            'import type { A } from "./a.ts";',
            "import {",
            "  add,",
            "  one,",
            '} from "./add.ts";',
            'import "./setup.ts"',
            'export * from "./one.ts";',
            'export * as all from "./one.ts"',
            "export {",
            "  add as plus,",
            '} from "./add.ts";',
            "",
          ].join("\n"),
          "src/twice.ts":
            'import { add } from "./add.ts"\nexport const twice = (a: number) => add(a, a)\n',
          "src/required.ts": 'import add = require("./add.ts");\n',
          "src/loaded.ts": 'import ("./add.ts");\n',
          "src/listed.ts": "const plus = 1;\nexport { plus };\n",
          "src/again.ts": 'export * from "./one.ts"\nexport const again = 1;\n',
        });
        expect(yield* changedIn(root)).toStrictEqual({
          code: 1,
          stdout: lines(
            "src/again.ts: gained code, and no added or changed mutant names it as its file",
            "src/listed.ts: gained code, and no added or changed mutant names it as its file",
            "src/loaded.ts: gained code, and no added or changed mutant names it as its file",
            "src/required.ts: gained code, and no added or changed mutant names it as its file",
            "src/twice.ts: gained code, and no added or changed mutant names it as its file",
            "5 source files gained code since main, 5 with no added or changed mutant; 0 mutants added or changed, 0 selected by changed files",
          ),
          stderr: "",
        });
      }),
    );

    it.effect(
      "prints the catalog problems as check does and exits 1, with nothing else to check",
      () =>
        Effect.gen(function* () {
          const root = yield* branchedRepo(base);
          yield* commitTree(root, {
            "mutants/add.toml":
              [sumMutant, namedMutant].join("\n") +
              '\n[[mutant]]\nid = "sub subtracts"\nfile = "src/add.ts"\nfind = "a + b"\nreplace = "a - b"\n',
            "mutants/broken.toml": "[[mutant]\n",
          });
          const expected = lines(
            'mutants/add.toml:15: "sub subtracts": missing key "catcher"',
            "mutants/broken.toml: not valid TOML: X",
            "2 problems in 2 catalogs",
          );
          const shown = ({ code, stdout }: { code: number; stdout: string }) => [
            code,
            stdout.replace(/not valid TOML: .*/u, "not valid TOML: X"),
          ];
          expect(
            [yield* changedIn(root), yield* catchwire(root, "check")].map(shown),
          ).toStrictEqual([
            [1, expected],
            [1, expected],
          ]);
        }),
    );

    it.effect("has nothing to check when a source file only loses code", () =>
      Effect.gen(function* () {
        const root = yield* branchedRepo(base);
        yield* commitTree(root, { "src/one.ts": "export const one = 1;\n" });
        expect(yield* changedIn(root)).toStrictEqual({ code: 0, stdout: nothing, stderr: "" });
      }),
    );

    it.effect(
      "has nothing to check when a rewrite leaves a source file with no more code lines than at the merge base",
      () =>
        Effect.gen(function* () {
          const root = yield* branchedRepo({ ...base, "src/same.ts": ten, "src/shrunk.ts": ten });
          yield* commitTree(root, { "src/same.ts": reworded(10), "src/shrunk.ts": reworded(8) });
          expect(yield* changedIn(root)).toStrictEqual({ code: 0, stdout: nothing, stderr: "" });
        }),
    );

    it.effect(
      "lists only the source file that ends with more code lines than at the merge base",
      () =>
        Effect.gen(function* () {
          const root = yield* branchedRepo({ ...base, "src/grown.ts": ten, "src/same.ts": ten });
          yield* commitTree(root, {
            "src/grown.ts": `${reworded(10)}export const sum = (a: number, b: number) => a + b;\n`,
            "src/same.ts": reworded(10),
          });
          expect(yield* changedIn(root)).toStrictEqual({
            code: 1,
            stdout: lines(
              "src/grown.ts: gained code, and no added or changed mutant names it as its file",
              "1 source file gained code since main, 1 with no added or changed mutant; 0 mutants added or changed, 0 selected by changed files",
            ),
            stderr: "",
          });
        }),
    );

    it.effect("has nothing to check when a rewritten source file grows only by ignored lines", () =>
      Effect.gen(function* () {
        const root = yield* branchedRepo({
          ...base,
          "catchwire.toml": changedConfig("source = [\"src/**/*.ts\"]\nignore = ['^import ']"),
          "src/ten.ts": ten,
        });
        yield* commitTree(root, {
          "src/ten.ts": `import { a } from "./a.ts";\nimport { b } from "./b.ts";\n${reworded(10)}`,
        });
        expect(yield* changedIn(root)).toStrictEqual({ code: 0, stdout: nothing, stderr: "" });
      }),
    );

    it.effect("compares a symlink by the path it holds, not the file it points to", () =>
      Effect.gen(function* () {
        const root = yield* branchedRepo({
          ...base,
          "lib/ten.ts": ten,
          "lib/eleven.ts": lines(...tenLines, "export const n10 = 10;"),
          "src/link.ts": { symlink: "../lib/ten.ts" },
        });
        yield* git(root, "rm", "-q", "src/link.ts");
        yield* commitTree(root, { "src/link.ts": { symlink: "../lib/eleven.ts" } });
        expect(yield* changedIn(root)).toStrictEqual({ code: 0, stdout: nothing, stderr: "" });
      }),
    );

    it.effect("counts a code line that holds a NUL byte as code", () =>
      Effect.gen(function* () {
        const nul = "export const nul = '\0';\n";
        const root = yield* branchedRepo({ ...base, "src/nul.ts": nul, "src/same.ts": nul });
        yield* commitTree(root, {
          "src/nul.ts": `${nul}${nul.replace("nul =", "again =")}`,
          "src/same.ts": "export const nul = '\\0';\n",
        });
        expect(yield* changedIn(root)).toStrictEqual({
          code: 1,
          stdout: lines(
            "src/nul.ts: gained code, and no added or changed mutant names it as its file",
            "1 source file gained code since main, 1 with no added or changed mutant; 0 mutants added or changed, 0 selected by changed files",
          ),
          stderr: "",
        });
      }),
    );

    it.effect("counts every code line of a source file that was a submodule at the base", () =>
      Effect.gen(function* () {
        const root = yield* branchedRepo(base);
        const commit = (yield* git(root, "rev-parse", "HEAD")).trim();
        yield* git(root, "update-index", "--add", "--cacheinfo", `160000,${commit},src/sub.ts`);
        yield* git(root, "commit", "-qm", "submodule");
        yield* git(root, "rm", "-q", "--cached", "src/sub.ts");
        yield* commitTree(root, { "src/sub.ts": "export const sub = 1;\n" });
        expect(yield* changedIn(root, "HEAD~1")).toStrictEqual({
          code: 1,
          stdout: lines(
            "src/sub.ts: gained code, and no added or changed mutant names it as its file",
            "1 source file gained code since HEAD~1, 1 with no added or changed mutant; 0 mutants added or changed, 0 selected by changed files",
          ),
          stderr: "",
        });
      }),
    );

    it.effect("compares with the merge base, so later commits on the base do not count", () =>
      Effect.gen(function* () {
        const root = yield* branchedRepo(base);
        yield* git(root, "checkout", "-q", "main");
        yield* commitTree(root, { "src/one.ts": "export const one = 1;\n" });
        yield* git(root, "checkout", "-q", "feature");
        expect(yield* changedIn(root)).toStrictEqual({ code: 0, stdout: nothing, stderr: "" });
      }),
    );

    it.effect("compares a renamed source file with its old path", () =>
      Effect.gen(function* () {
        const root = yield* branchedRepo(base);
        yield* git(root, "mv", "src/one.ts", "src/uno.ts");
        yield* git(root, "commit", "-qm", "rename");
        expect(yield* changedIn(root)).toStrictEqual({ code: 0, stdout: nothing, stderr: "" });
      }),
    );

    it.effect("runs an existing mutant again when its replace changes, and no other", () =>
      Effect.gen(function* () {
        const root = yield* branchedRepo(base);
        yield* commitTree(root, {
          "mutants/add.toml": [sumMutant.replace("a * b", "a / b"), namedMutant].join("\n"),
        });
        const result = yield* changedIn(root);
        expect({ ...result, stdout: timeless(result.stdout) }).toStrictEqual({
          code: 0,
          stdout: lines(
            "0 source files gained code since main; 1 mutant added or changed, 0 selected by changed files",
            'mutants/add.toml:2: "add returns the sum": caught (assertion)',
            "1 mutant tested in Xs: 1 caught",
          ),
          stderr: "",
        });
      }),
    );

    it.effect(
      "gives the same result for uncommitted changes, untracked files included, and says so",
      () =>
        Effect.gen(function* () {
          const root = yield* branchedRepo(base);
          const change = {
            "src/add.ts": subSource,
            "src/mul.ts": "export const mul = (a: number, b: number) => a * b;\n",
            "mutants/mul.toml": sourceMutant("mul multiplies", {
              file: "src/mul.ts",
              find: "a * b",
              replace: "a / b",
            }),
          };
          const expected = (note: (of: string) => string) =>
            lines(
              "src/add.ts: gained code, and no added or changed mutant names it as its file",
              `2 source files gained code since main, 1 with no added or changed mutant; 1 mutant added or changed, 2 selected by changed files${note("comparison")}`,
              'mutants/add.toml:2: "add returns the sum": caught (assertion)',
              'mutants/add.toml:9: "add is named add": caught (assertion)',
              'mutants/mul.toml:2: "mul multiplies": caught (assertion)',
              `3 mutants tested in Xs: 3 caught${note("run")}`,
            );
          yield* writeTree(root, change);
          const uncommitted = yield* changedIn(root);
          yield* commitTree(root, change);
          const committed = yield* changedIn(root);
          expect(
            [uncommitted, committed].map(({ code, stdout }) => [code, timeless(stdout)]),
          ).toStrictEqual([
            [
              1,
              expected(
                (of) => `; the working tree has uncommitted changes, and the ${of} included them`,
              ),
            ],
            [1, expected(() => "")],
          ]);
        }),
    );

    it.effect("never counts catalogs, harness tests or excluded files as source", () =>
      Effect.gen(function* () {
        const root = yield* branchedRepo({
          ...base,
          "catchwire.toml": changedConfig(
            'source = ["src/**/*.ts", "checks/**", "mutants/**"]\nexclude = ["src/gen/**"]',
          ),
        });
        yield* commitTree(root, {
          "checks/add.txt": "add\nmore\n",
          "src/gen/table.ts": "export const table = [1, 2];\n",
          "mutants/add.toml": [sumMutant, namedMutant, subMutant].join("\n"),
          "src/add.ts": `${addSource}export const sub = (a: number, b: number) => a - b;\n`,
        });
        const result = yield* changedIn(root);
        expect({ ...result, stdout: timeless(result.stdout) }).toStrictEqual({
          code: 0,
          stdout: lines(
            "1 source file gained code since main; 1 mutant added or changed, 2 selected by changed files",
            'mutants/add.toml:2: "add returns the sum": caught (assertion)',
            'mutants/add.toml:9: "add is named add": caught (assertion)',
            'mutants/add.toml:16: "sub returns the difference": caught (assertion)',
            "3 mutants tested in Xs: 3 caught",
          ),
          stderr: "",
        });
      }),
    );

    it.effect("checks only added or changed mutants without a [changed] table", () =>
      Effect.gen(function* () {
        const root = yield* branchedRepo({ ...base, "catchwire.toml": fakeConfig() });
        yield* commitTree(root, { "src/one.ts": `${oneSource}export const three = 3;\n` });
        expect(yield* changedIn(root)).toStrictEqual({ code: 0, stdout: nothing, stderr: "" });
        yield* commitTree(root, {
          "src/sub.ts": subSource,
          "mutants/sub.toml": sourceMutant("sub returns the difference", {
            file: "src/sub.ts",
            find: "a - b",
            replace: "a + b",
          }),
        });
        const result = yield* changedIn(root);
        expect({ ...result, stdout: timeless(result.stdout) }).toStrictEqual({
          code: 0,
          stdout: lines(
            "0 source files gained code since main; 1 mutant added or changed, 0 selected by changed files",
            'mutants/sub.toml:2: "sub returns the difference": caught (assertion)',
            "1 mutant tested in Xs: 1 caught",
          ),
          stderr: "",
        });
      }),
    );

    it.effect("exits 2 on a base git cannot find or an ignore pattern that is not a regex", () =>
      Effect.gen(function* () {
        const root = yield* branchedRepo(base);
        const unknown = yield* changedIn(root, "nope");
        expect(unknown).toMatchObject({ code: 2, stdout: "" });
        expect(unknown.stderr).toMatch(
          /^catchwire: git merge-base nope HEAD failed: fatal: .+\n$/u,
        );
        yield* commitTree(root, {
          "catchwire.toml": changedConfig("source = [\"src/**/*.ts\"]\nignore = ['(']"),
        });
        const invalid = yield* changedIn(root);
        expect(invalid).toMatchObject({ code: 2, stdout: "" });
        expect(invalid.stderr).toMatch(
          /^catchwire\.toml:9: "changed\.ignore\[0\]": "\(": Invalid regular expression\b.*\n$/u,
        );
      }),
    );
  });
});

// throwaway
