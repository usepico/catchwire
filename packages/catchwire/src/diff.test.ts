import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { catchwire, config, writeTree } from "../test/example-repo.ts";
import { branchedRepo, commitTree, git } from "../test/git-repo.ts";

const lines = (...all: ReadonlyArray<string>): string => [...all, ""].join("\n");

const mutant = (
  id: string,
  { find, replace, title = id }: { find: string; replace: string; title?: string },
): string => `[[mutant]]
id = ${JSON.stringify(id)}
file = "src/math.ts"
find = ${JSON.stringify(find)}
replace = ${JSON.stringify(replace)}
catcher = { test = "src/math.test.ts", title = ${JSON.stringify(title)} }
`;

const sum = mutant("add returns the sum", { find: "a + b", replace: "a - b" });
const strings = mutant("add rejects strings", { find: "typeof a", replace: "typeof b" });
const subtracts = mutant("sub subtracts", { find: "a - b", replace: "a + b" });
const multiplies = mutant("mul multiplies", { find: "a * b", replace: "a / b" });
const catalog = (...mutants: ReadonlyArray<string>): string => mutants.join("\n");

const base = {
  "catchwire.toml": config,
  "mutants/math.toml": catalog(sum, strings, subtracts, multiplies),
};

const head = {
  "mutants/math.toml": catalog(
    sum,
    mutant("sub returns the difference", {
      find: "a - b",
      replace: "a + b",
      title: "sub subtracts",
    }),
    mutant("mul multiplies", { find: "a * b", replace: "a + b" }),
    mutant("div divides", { find: "a / b", replace: "a * b" }),
  ),
};

const sha = (root: string, rev: string) =>
  Effect.map(git(root, "rev-parse", rev), (out) => out.trim());

const Entry = Schema.Struct({ catalog: Schema.String, line: Schema.Int, file: Schema.String });

const DiffJson = Schema.fromJsonString(
  Schema.Struct({
    base: Schema.String,
    head: Schema.String,
    added: Schema.Array(Schema.Struct({ ...Entry.fields, id: Schema.String })),
    removed: Schema.Array(Schema.Struct({ ...Entry.fields, id: Schema.String })),
    renamed: Schema.Array(
      Schema.Struct({
        ...Entry.fields,
        from: Schema.String,
        to: Schema.String,
        parts: Schema.optionalKey(Schema.Array(Schema.String)),
      }),
    ),
    changed: Schema.Array(
      Schema.Struct({ ...Entry.fields, id: Schema.String, parts: Schema.Array(Schema.String) }),
    ),
    unchanged: Schema.Int,
  }),
);

describe("catchwire diff", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect("lists the added, removed, renamed and changed mutants between two commits", () =>
      Effect.gen(function* () {
        const root = yield* branchedRepo(base);
        yield* commitTree(root, head);
        expect(yield* catchwire(root, "diff", "main", "feature")).toStrictEqual({
          code: 0,
          stdout: lines(
            'mutants/math.toml:23: "div divides": added',
            'mutants/math.toml:9: "add rejects strings": removed',
            'mutants/math.toml:9: "sub returns the difference": renamed from "sub subtracts"',
            'mutants/math.toml:16: "mul multiplies": changed (edits)',
            "1 mutant added, 1 removed, 1 renamed, 1 changed, 1 unchanged in feature since main",
          ),
          stderr: "",
        });
      }),
    );

    it.effect("prints the same diff as one JSON document with --json", () =>
      Effect.gen(function* () {
        const root = yield* branchedRepo(base);
        yield* commitTree(root, head);
        const result = yield* catchwire(root, "diff", "--json", "main", "feature");
        expect(result).toMatchObject({ code: 0, stderr: "" });
        expect(yield* Schema.decodeEffect(DiffJson)(result.stdout)).toStrictEqual({
          base: yield* sha(root, "main"),
          head: yield* sha(root, "feature"),
          added: [
            { catalog: "mutants/math.toml", line: 23, id: "div divides", file: "src/math.ts" },
          ],
          removed: [
            {
              catalog: "mutants/math.toml",
              line: 9,
              id: "add rejects strings",
              file: "src/math.ts",
            },
          ],
          renamed: [
            {
              catalog: "mutants/math.toml",
              line: 9,
              from: "sub subtracts",
              to: "sub returns the difference",
              file: "src/math.ts",
            },
          ],
          changed: [
            {
              catalog: "mutants/math.toml",
              line: 16,
              id: "mul multiplies",
              file: "src/math.ts",
              parts: ["edits"],
            },
          ],
          unchanged: 1,
        });
      }),
    );

    it.effect("counts a mutant whose id and replace both change as removed and added", () =>
      Effect.gen(function* () {
        const root = yield* branchedRepo(base);
        yield* commitTree(root, {
          "mutants/math.toml": catalog(
            sum,
            strings,
            mutant("sub returns the difference", {
              find: "a - b",
              replace: "a * b",
              title: "sub subtracts",
            }),
            multiplies,
          ),
        });
        expect(yield* catchwire(root, "diff", "main", "feature")).toStrictEqual({
          code: 0,
          stdout: lines(
            'mutants/math.toml:16: "sub returns the difference": added',
            'mutants/math.toml:16: "sub subtracts": removed',
            "1 mutant added, 1 removed, 0 renamed, 0 changed, 3 unchanged in feature since main",
          ),
          stderr: "",
        });
      }),
    );

    it.effect(
      "renames a mutant whose id and catcher title both change, and says its catcher changed",
      () =>
        Effect.gen(function* () {
          const root = yield* branchedRepo(base);
          yield* commitTree(root, {
            "mutants/math.toml": catalog(
              sum,
              strings,
              mutant("sub returns the difference", { find: "a - b", replace: "a + b" }),
              multiplies,
            ),
          });
          expect(yield* catchwire(root, "diff", "main", "feature")).toStrictEqual({
            code: 0,
            stdout: lines(
              'mutants/math.toml:16: "sub returns the difference": renamed from "sub subtracts", changed (catcher)',
              "0 mutants added, 0 removed, 1 renamed, 0 changed, 3 unchanged in feature since main",
            ),
            stderr: "",
          });
          const result = yield* catchwire(root, "diff", "--json", "main", "feature");
          expect(result).toMatchObject({ code: 0, stderr: "" });
          expect(yield* Schema.decodeEffect(DiffJson)(result.stdout)).toStrictEqual({
            base: yield* sha(root, "main"),
            head: yield* sha(root, "feature"),
            added: [],
            removed: [],
            renamed: [
              {
                catalog: "mutants/math.toml",
                line: 16,
                from: "sub subtracts",
                to: "sub returns the difference",
                file: "src/math.ts",
                parts: ["catcher"],
              },
            ],
            changed: [],
            unchanged: 3,
          });
        }),
    );

    it.effect("compares a diagnostic catcher's test and pinned lines as its catcher", () =>
      Effect.gen(function* () {
        const typecheck = (id: string, catcher: string) => `[[mutant]]
id = ${JSON.stringify(id)}
file = "src/math.ts"
find = "a + b"
replace = "a - b"
catcher = { test = "src/math.ts", harness = "typecheck"${catcher} }
`;
        const root = yield* branchedRepo({
          "catchwire.toml": config,
          "mutants/math.toml": catalog(
            typecheck("add keeps its type", `, lines = ["  return a + b;"]`),
            typecheck("add pins its return", `, lines = ["  return a + b;"]`),
            sum,
          ),
        });
        yield* commitTree(root, {
          "mutants/math.toml": catalog(
            typecheck("add keeps its return type", `, lines = ["  return a + b;"]`),
            typecheck("add pins its return", `, lines = ["  return b + a;"]`),
            mutant("add returns the sum", { find: "a + b", replace: "a - b" }).replace(
              `title = "add returns the sum"`,
              `harness = "typecheck"`,
            ),
          ),
        });
        expect(yield* catchwire(root, "diff", "main", "feature")).toStrictEqual({
          code: 0,
          stdout: lines(
            'mutants/math.toml:2: "add keeps its return type": renamed from "add keeps its type"',
            'mutants/math.toml:9: "add pins its return": changed (catcher)',
            'mutants/math.toml:16: "add returns the sum": changed (catcher)',
            "0 mutants added, 0 removed, 1 renamed, 2 changed, 0 unchanged in feature since main",
          ),
          stderr: "",
        });
      }),
    );

    it.effect("counts a catalog moved with git mv as no change", () =>
      Effect.gen(function* () {
        const root = yield* branchedRepo(base);
        yield* git(root, "mv", "mutants/math.toml", "mutants/arithmetic.toml");
        yield* git(root, "commit", "-qm", "move");
        yield* git(root, "checkout", "-q", "main");
        expect(yield* catchwire(root, "diff", "main", "feature")).toStrictEqual({
          code: 0,
          stdout: lines(
            "0 mutants added, 0 removed, 0 renamed, 0 changed, 4 unchanged in feature since main",
          ),
          stderr: "",
        });
      }),
    );

    it.effect(
      "matches mutants only within a catalog, so a mutant that moves to another catalog is removed and added",
      () =>
        Effect.gen(function* () {
          const root = yield* branchedRepo(base);
          yield* commitTree(root, {
            "mutants/math.toml": catalog(sum, strings, subtracts),
            "mutants/product.toml": catalog(multiplies),
          });
          expect(yield* catchwire(root, "diff", "main", "feature")).toStrictEqual({
            code: 0,
            stdout: lines(
              'mutants/product.toml:2: "mul multiplies": added',
              'mutants/math.toml:23: "mul multiplies": removed',
              "1 mutant added, 1 removed, 0 renamed, 0 changed, 3 unchanged in feature since main",
            ),
            stderr: "",
          });
        }),
    );

    it.effect(
      "pairs a moved catalog with its old path, and a new catalog at that path with none",
      () =>
        Effect.gen(function* () {
          const root = yield* branchedRepo(base);
          yield* git(root, "mv", "mutants/math.toml", "mutants/arithmetic.toml");
          yield* writeTree(root, {
            "mutants/math.toml": mutant("div divides", { find: "a / b", replace: "a * b" }),
          });
          expect(yield* catchwire(root, "diff", "main")).toStrictEqual({
            code: 0,
            stdout: lines(
              'mutants/math.toml:2: "div divides": added',
              "1 mutant added, 0 removed, 0 renamed, 0 changed, 4 unchanged since main; the working tree has uncommitted changes, and the comparison included them",
            ),
            stderr: "",
          });
        }),
    );

    it.effect("lists renamed mutants in the head's order", () =>
      Effect.gen(function* () {
        const root = yield* branchedRepo(base);
        yield* commitTree(root, {
          "mutants/math.toml": catalog(
            sum,
            mutant("sub returns the difference", {
              find: "a - b",
              replace: "a + b",
              title: "sub subtracts",
            }),
            mutant("add refuses strings", {
              find: "typeof a",
              replace: "typeof b",
              title: "add rejects strings",
            }),
            multiplies,
          ),
        });
        expect(yield* catchwire(root, "diff", "main", "feature")).toStrictEqual({
          code: 0,
          stdout: lines(
            'mutants/math.toml:9: "sub returns the difference": renamed from "sub subtracts"',
            'mutants/math.toml:16: "add refuses strings": renamed from "add rejects strings"',
            "0 mutants added, 0 removed, 2 renamed, 0 changed, 2 unchanged in feature since main",
          ),
          stderr: "",
        });
      }),
    );

    it.effect("pairs removed and added mutants with equal edits in catalog order", () =>
      Effect.gen(function* () {
        const negates = { find: "-a", replace: "a", title: "negates" };
        const root = yield* branchedRepo({
          "catchwire.toml": config,
          "mutants/sign.toml": catalog(
            mutant("neg negates", negates),
            mutant("neg flips the sign", negates),
          ),
        });
        yield* commitTree(root, {
          "mutants/sign.toml": catalog(
            mutant("neg returns the opposite", negates),
            mutant("neg changes the sign", negates),
          ),
        });
        expect(yield* catchwire(root, "diff", "main", "feature")).toStrictEqual({
          code: 0,
          stdout: lines(
            'mutants/sign.toml:2: "neg returns the opposite": renamed from "neg negates"',
            'mutants/sign.toml:9: "neg changes the sign": renamed from "neg flips the sign"',
            "0 mutants added, 0 removed, 2 renamed, 0 changed, 0 unchanged in feature since main",
          ),
          stderr: "",
        });
      }),
    );

    it.effect("lists removed mutants in the base's catalog order", () =>
      Effect.gen(function* () {
        const negates = mutant("neg negates", { find: "-a", replace: "a" });
        const root = yield* branchedRepo({
          "catchwire.toml": config,
          "mutants/math.toml": sum,
          "mutants/sign.toml": catalog(
            negates,
            mutant("abs drops the sign", { find: "Math.abs(a)", replace: "a" }),
          ),
        });
        yield* git(root, "rm", "-q", "mutants/math.toml");
        yield* commitTree(root, { "mutants/sign.toml": negates });
        expect(yield* catchwire(root, "diff", "main", "feature")).toStrictEqual({
          code: 0,
          stdout: lines(
            'mutants/math.toml:2: "add returns the sum": removed',
            'mutants/sign.toml:9: "abs drops the sign": removed',
            "0 mutants added, 2 removed, 0 renamed, 0 changed, 1 unchanged in feature since main",
          ),
          stderr: "",
        });
      }),
    );

    it.effect(
      "reads the catalogs and catchwire.toml of the head commit, and applies its globs to the base",
      () =>
        Effect.gen(function* () {
          const root = yield* branchedRepo(base);
          yield* git(root, "rm", "-q", "mutants/math.toml");
          yield* commitTree(root, {
            "catchwire.toml": config.replace("mutants/*.toml", "catalogs/*.toml"),
            "catalogs/math.toml": catalog(sum, strings, subtracts),
          });
          yield* git(root, "checkout", "-q", "main");
          yield* writeTree(root, { "mutants/math.toml": catalog(sum) });
          expect(yield* catchwire(root, "diff", "main", "feature")).toStrictEqual({
            code: 0,
            stdout: lines(
              'catalogs/math.toml:2: "add returns the sum": added',
              'catalogs/math.toml:9: "add rejects strings": added',
              'catalogs/math.toml:16: "sub subtracts": added',
              "3 mutants added, 0 removed, 0 renamed, 0 changed, 0 unchanged in feature since main",
            ),
            stderr: "",
          });
        }),
    );

    it.effect("lists every mutant of a deleted catalog as removed", () =>
      Effect.gen(function* () {
        const root = yield* branchedRepo({
          ...base,
          "mutants/sign.toml": mutant("neg negates", { find: "-a", replace: "a" }),
        });
        yield* git(root, "rm", "-q", "mutants/sign.toml");
        yield* git(root, "commit", "-qm", "delete");
        expect(yield* catchwire(root, "diff", "main", "feature")).toStrictEqual({
          code: 0,
          stdout: lines(
            'mutants/sign.toml:2: "neg negates": removed',
            "0 mutants added, 1 removed, 0 renamed, 0 changed, 4 unchanged in feature since main",
          ),
          stderr: "",
        });
      }),
    );

    it.effect("compares with the merge base, so later commits on the base do not count", () =>
      Effect.gen(function* () {
        const root = yield* branchedRepo(base);
        yield* git(root, "checkout", "-q", "main");
        yield* commitTree(root, {
          "mutants/math.toml": catalog(
            sum,
            strings,
            subtracts,
            multiplies,
            mutant("div divides", { find: "a / b", replace: "a * b" }),
          ),
        });
        expect(yield* catchwire(root, "diff", "main", "feature")).toStrictEqual({
          code: 0,
          stdout: lines(
            "0 mutants added, 0 removed, 0 renamed, 0 changed, 4 unchanged in feature since main",
          ),
          stderr: "",
        });
      }),
    );

    it.effect("compares the working tree without a head, and says it has uncommitted changes", () =>
      Effect.gen(function* () {
        const root = yield* branchedRepo(base);
        yield* writeTree(root, {
          "mutants/math.toml": catalog(
            sum,
            strings,
            subtracts,
            mutant("mul multiplies", { find: "a * b", replace: "a / b", title: "multiplies" }),
          ),
        });
        expect(yield* catchwire(root, "diff", "main")).toStrictEqual({
          code: 0,
          stdout: lines(
            'mutants/math.toml:23: "mul multiplies": changed (catcher)',
            "0 mutants added, 0 removed, 0 renamed, 1 changed, 3 unchanged since main; the working tree has uncommitted changes, and the comparison included them",
          ),
          stderr: "",
        });
      }),
    );

    it.effect("prints a head catalog that does not decode as check does, and exits 1", () =>
      Effect.gen(function* () {
        const root = yield* branchedRepo(base);
        yield* writeTree(root, { "mutants/math.toml": "[[mutant]\n" });
        const checked = yield* catchwire(root, "check");
        expect(checked.stdout).toMatch(/^mutants\/math\.toml: not valid TOML: /u);
        expect(yield* catchwire(root, "diff", "main")).toStrictEqual({ ...checked, code: 1 });
      }),
    );

    it.effect("prints a base catalog that does not decode with its commit, and exits 1", () =>
      Effect.gen(function* () {
        const root = yield* branchedRepo({
          ...base,
          "src/math.ts": "export const add = (a: number, b: number) => a + b;\n",
          "src/math.test.ts": "",
          "mutants/math.toml": sum.replace(/^catcher = .*\n/mu, ""),
        });
        const checked = yield* catchwire(root, "check");
        expect(checked.stdout).toMatch(/^mutants\/math\.toml:\d+: "add returns the sum": /u);
        yield* commitTree(root, { "mutants/math.toml": sum });
        const atBase = `${yield* sha(root, "main")}:mutants/`;
        expect(yield* catchwire(root, "diff", "main", "feature")).toStrictEqual({
          ...checked,
          stdout: checked.stdout.replace(/^mutants\//mu, atBase),
        });
      }),
    );

    it.effect(
      "prints a catalog in a commit that is not UTF-8 text as check does, and exits 1",
      () =>
        Effect.gen(function* () {
          const root = yield* branchedRepo(base);
          const bytes = new TextEncoder().encode(sum.replace("sum", "sum\u0000"));
          bytes[bytes.indexOf(0)] = 0xff;
          yield* writeTree(root, { "mutants/math.toml": bytes });
          const checked = yield* catchwire(root, "check");
          expect(checked.stdout).toBe(
            lines("mutants/math.toml: is not UTF-8 text", "1 problem in 1 catalog"),
          );
          yield* git(root, "commit", "-qam", "change");
          expect(yield* catchwire(root, "diff", "main", "feature")).toStrictEqual({
            ...checked,
            stdout: `feature:${checked.stdout}`,
          });
        }),
    );

    it.effect("prints two mutants with one id as check does, and exits 1", () =>
      Effect.gen(function* () {
        const root = yield* branchedRepo(base);
        yield* writeTree(root, {
          "mutants/math.toml": catalog(
            sum,
            mutant("add returns the sum", { find: "a", replace: "b" }),
          ),
        });
        expect(yield* catchwire(root, "diff", "main")).toStrictEqual({
          code: 1,
          stdout: lines(
            'mutants/math.toml:9: "add returns the sum": duplicate id: another mutant at mutants/math.toml:2 has it',
            "1 problem in 1 catalog",
          ),
          stderr: "",
        });
        yield* git(root, "commit", "-qam", "duplicate");
        expect(yield* catchwire(root, "diff", "main", "feature")).toStrictEqual({
          code: 1,
          stdout: lines(
            'feature:mutants/math.toml:9: "add returns the sum": duplicate id: another mutant at feature:mutants/math.toml:2 has it',
            "1 problem in 1 catalog",
          ),
          stderr: "",
        });
      }),
    );

    it.effect("reads a head named like a file in the working tree as a commit", () =>
      Effect.gen(function* () {
        const root = yield* branchedRepo(base);
        yield* commitTree(root, head);
        yield* writeTree(root, { feature: "" });
        const result = yield* catchwire(root, "diff", "main", "feature");
        expect(result).toMatchObject({ code: 0, stderr: "" });
        expect(result.stdout).toMatch(/^1 mutant added, 1 removed, 1 renamed, 1 changed, /mu);
      }),
    );

    it.effect("exits 2 on a base git cannot find", () =>
      Effect.gen(function* () {
        const root = yield* branchedRepo(base);
        const result = yield* catchwire(root, "diff", "nope");
        expect(result).toMatchObject({ code: 2, stdout: "" });
        expect(result.stderr).toMatch(/^catchwire: git merge-base nope HEAD failed: fatal: .+\n$/u);
      }),
    );
  });
});
