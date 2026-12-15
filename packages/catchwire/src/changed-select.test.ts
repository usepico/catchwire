import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { catchwireIn, type Tree, writeTree } from "../test/example-repo.ts";
import { fakeConfig, fakeHarness, scratchDirectory } from "../test/fake-harness.ts";
import { branchedRepo, changedIn, commitTree, git } from "../test/git-repo.ts";
import { timeless } from "../test/observe.ts";

const lines = (...all: ReadonlyArray<string>): string => [...all, ""].join("\n");

const mutant = (
  id: string,
  {
    file,
    find,
    replace,
    test,
    more = "",
  }: Record<"file" | "find" | "replace" | "test", string> & {
    readonly more?: string;
  },
): string => `[[mutant]]
id = ${JSON.stringify(id)}
file = ${JSON.stringify(file)}
find = ${JSON.stringify(find)}
replace = ${JSON.stringify(replace)}
catcher = { test = ${JSON.stringify(test)}, title = "asserts" }
${more}`;

const add = (more = "") =>
  mutant("add returns the sum", {
    file: "src/add.ts",
    find: "a + b",
    replace: "a * b",
    test: "src/add.test.ts",
    more,
  });
const sub = (more = "") =>
  mutant("sub returns the difference", {
    file: "src/sub.ts",
    find: "a - b",
    replace: "a + b",
    test: "src/sub.test.ts",
    more,
  });
const mul = mutant("mul returns the product", {
  file: "lib/mul.ts",
  find: "a * b",
  replace: "a + b",
  test: "checks/mul.txt",
});

const config = (extra = "") =>
  fakeConfig([], extra).replace(
    'tests = ["checks/*.txt"]',
    'tests = ["checks/*.txt", "src/*.test.ts"]',
  );

const math = (select: string, more = "") => `${select}\n\n${add()}\n${sub(more)}`;

const base: Tree = {
  "catchwire.toml": config(),
  "harness.cjs": fakeHarness,
  "bun.lock": "{}\n",
  "src/add.ts": "export const add = (a, b) => a + b;\n",
  "src/sub.ts": "export const sub = (a, b) => a - b;\n",
  "src/helper.ts": "export const helper = 1;\n",
  "src/README.md": "# math\n",
  "lib/mul.ts": "export const mul = (a, b) => a * b;\n",
  "docs/guide.md": "# guide\n",
  "notes/todo.md": "# todo\n",
  "src/add.test.ts": "src/add.ts contains a + b\n",
  "src/sub.test.ts": "src/sub.ts contains a - b\n",
  "checks/mul.txt": "lib/mul.ts contains a * b\n",
  "mutants/math.toml": math('select = ["src/**"]'),
  "mutants/other.toml": `select = ["lib/**"]\n\n${mul}`,
};

const addCaught = 'mutants/math.toml:4: "add returns the sum": caught (assertion)';
const subCaught = 'mutants/math.toml:11: "sub returns the difference": caught (assertion)';
const mulCaught = 'mutants/other.toml:4: "mul returns the product": caught (assertion)';

const selectedSummary = (n: number, changed = 0) =>
  `0 source files gained code since main; ${changed} ${changed === 1 ? "mutant" : "mutants"} added or changed, ${n} selected by changed files`;

const nothing = lines(
  "no source file gained code since main, no mutant was added or changed, and no changed file selects a mutant, so there is nothing to check",
);

const decodeSummary = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ changed: Schema.Int, selected: Schema.Int })),
);

const changedAfter = <E, R>(
  tree: Tree,
  change: (root: string) => Effect.Effect<unknown, E, R>,
  flags: ReadonlyArray<string> = [],
) =>
  Effect.gen(function* () {
    const root = yield* branchedRepo(tree);
    yield* change(root);
    const result = yield* changedIn(root, "main", flags);
    return { ...result, stdout: timeless(result.stdout) };
  });

describe("catchwire changed selects existing mutants by the changed paths", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect("runs the mutants of a catalog whose select matches a changed file", () =>
      Effect.gen(function* () {
        const result = yield* changedAfter(base, (root) =>
          commitTree(root, { "src/helper.ts": "export const helper = 1; // one\n" }),
        );
        expect(result).toStrictEqual({
          code: 0,
          stdout: lines(
            selectedSummary(2),
            addCaught,
            subCaught,
            "2 mutants tested in Xs: 2 caught",
          ),
          stderr: "",
        });
      }),
    );

    it.effect("runs the mutants of a catcher test edited without weakening it", () =>
      Effect.gen(function* () {
        const tree = { ...base, "mutants/math.toml": math(""), "mutants/other.toml": mul };
        const result = yield* changedAfter(tree, (root) =>
          commitTree(root, { "src/add.test.ts": "src/add.ts contains a + b\n# one more note\n" }),
        );
        expect(result).toStrictEqual({
          code: 0,
          stdout: lines(selectedSummary(1), addCaught, "1 mutant tested in Xs: 1 caught"),
          stderr: "",
        });
      }),
    );

    it.effect("runs the mutants of a changed catcher test, and exits 1 when one survives", () =>
      Effect.gen(function* () {
        const result = yield* changedAfter({ ...base, "mutants/math.toml": math("") }, (root) =>
          commitTree(root, { "src/add.test.ts": "" }),
        );
        expect(result).toStrictEqual({
          code: 1,
          stdout: lines(
            selectedSummary(1),
            'mutants/math.toml:4: "add returns the sum": survived (every test passed)',
            "1 mutant tested in Xs: 1 survived",
          ),
          stderr: "",
        });
      }),
    );

    it.effect("runs a mutant whose file or also file changed, in any spelling of its path", () =>
      Effect.gen(function* () {
        const shared = mutant("mul uses the helper", {
          file: "./lib/mul.ts",
          find: "a * b",
          replace: "a / b",
          test: "checks/mul.txt",
          more: '\n[[mutant.also]]\nfile = "src/helper.ts"\nfind = "1"\nreplace = "2"\n',
        });
        const result = yield* changedAfter(
          { ...base, "mutants/math.toml": math(""), "mutants/other.toml": shared },
          (root) => commitTree(root, { "src/helper.ts": "export const helper = 1; // one\n" }),
        );
        expect(result).toStrictEqual({
          code: 0,
          stdout: lines(
            selectedSummary(1),
            'mutants/other.toml:2: "mul uses the helper": caught (assertion)',
            "1 mutant tested in Xs: 1 caught",
          ),
          stderr: "",
        });
      }),
    );

    it.effect("runs a diagnostic catcher's mutants when a file under its directory changes", () =>
      Effect.gen(function* () {
        const diagnostic = `[[mutant]]
id = "add is checked"
file = "src/add.ts"
find = "a + b"
replace = "a - b"
catcher = { test = "checks", harness = "fake" }
`;
        const result = yield* changedAfter(
          {
            ...base,
            "diagnostics.txt": "",
            "mutants/math.toml": diagnostic,
            "mutants/other.toml": mul,
          },
          (root) => commitTree(root, { "checks/new.txt": "new\n" }),
        );
        expect(result).toStrictEqual({
          code: 1,
          stdout: lines(
            selectedSummary(1),
            'mutants/math.toml:2: "add is checked": survived (the harness reported no diagnostic)',
            "1 mutant tested in Xs: 1 survived",
          ),
          stderr: "",
        });
      }),
    );

    it.effect("skips a changed file that a ! glob excludes, unless a mutant names it", () =>
      Effect.gen(function* () {
        const tree = {
          ...base,
          "mutants/math.toml": math('select = ["src/**", "!src/add.ts", "!src/**/*.md"]'),
        };
        const readme = yield* changedAfter(tree, (root) =>
          commitTree(root, { "src/README.md": "# math, again\n" }),
        );
        expect(readme).toStrictEqual({ code: 0, stdout: nothing, stderr: "" });
        const named = yield* changedAfter(tree, (root) =>
          commitTree(root, {
            "src/README.md": "# math, again\n",
            "src/add.ts": "export const add = (a, b) => a + b; // sum\n",
          }),
        );
        expect(named).toStrictEqual({
          code: 0,
          stdout: lines(selectedSummary(1), addCaught, "1 mutant tested in Xs: 1 caught"),
          stderr: "",
        });
      }),
    );

    it.effect(
      "adds a mutant's select to its catalog's, and a select change alone runs nothing",
      () =>
        Effect.gen(function* () {
          const tree = {
            ...base,
            "mutants/math.toml": math('select = ["src/**"]', 'select = ["docs/**"]\n'),
          };
          const docs = yield* changedAfter(tree, (root) =>
            commitTree(root, { "docs/guide.md": "# guide, again\n" }),
          );
          expect(docs).toStrictEqual({
            code: 0,
            stdout: lines(selectedSummary(1), subCaught, "1 mutant tested in Xs: 1 caught"),
            stderr: "",
          });
          const moved = yield* changedAfter(tree, (root) =>
            commitTree(root, {
              "mutants/math.toml": math(
                'select = ["src/**", "notes/**"]',
                'select = ["notes/**"]\n',
              ),
            }),
          );
          expect(moved).toStrictEqual({ code: 0, stdout: nothing, stderr: "" });
        }),
    );

    it.effect("runs every mutant when a changed file matches [select] always, and only then", () =>
      Effect.gen(function* () {
        const always = config('\n[select]\nalways = ["catchwire.toml"]\n');
        const tree = { ...base, "catchwire.toml": always };
        const everything = yield* changedAfter(tree, (root) =>
          commitTree(root, { "catchwire.toml": `${always}# a comment\n` }),
        );
        expect(everything).toStrictEqual({
          code: 0,
          stdout: lines(
            selectedSummary(3),
            addCaught,
            subCaught,
            mulCaught,
            "3 mutants tested in Xs: 3 caught",
          ),
          stderr: "",
        });
        const lock = yield* changedAfter(tree, (root) => commitTree(root, { "bun.lock": "{ }\n" }));
        expect(lock).toStrictEqual({ code: 0, stdout: nothing, stderr: "" });
      }),
    );

    it.effect("counts a deleted file and both paths of a renamed one", () =>
      Effect.gen(function* () {
        const deleted = yield* changedAfter(base, (root) =>
          Effect.andThen(git(root, "rm", "-q", "src/helper.ts"), git(root, "commit", "-qm", "rm")),
        );
        expect(deleted).toStrictEqual({
          code: 0,
          stdout: lines(
            selectedSummary(2),
            addCaught,
            subCaught,
            "2 mutants tested in Xs: 2 caught",
          ),
          stderr: "",
        });
        const renamed = yield* changedAfter(base, (root) =>
          Effect.andThen(
            git(root, "mv", "src/helper.ts", "lib/helper.ts"),
            git(root, "commit", "-qm", "mv"),
          ),
        );
        expect(renamed).toStrictEqual({
          code: 0,
          stdout: lines(
            selectedSummary(3),
            addCaught,
            subCaught,
            mulCaught,
            "3 mutants tested in Xs: 3 caught",
          ),
          stderr: "",
        });
      }),
    );

    it.effect(
      "runs its catalog's selection when a catcher's test loses an assertion, committed or not",
      () =>
        Effect.gen(function* () {
          const weakened = { "src/add.test.ts": "" };
          const committed = yield* changedAfter(base, (root) => commitTree(root, weakened));
          const uncommitted = yield* changedAfter(base, (root) => writeTree(root, weakened));
          const dirty = "; the working tree has uncommitted changes";
          const verdicts = [
            'mutants/math.toml:4: "add returns the sum": survived (every test passed)',
            subCaught,
          ];
          expect([committed, uncommitted]).toStrictEqual([
            {
              code: 1,
              stdout: lines(
                selectedSummary(2),
                ...verdicts,
                "2 mutants tested in Xs: 1 caught, 1 survived",
              ),
              stderr: "",
            },
            {
              code: 1,
              stdout: lines(
                `${selectedSummary(2)}${dirty}, and the comparison included them`,
                ...verdicts,
                `2 mutants tested in Xs: 1 caught, 1 survived${dirty}, and the run included them`,
              ),
              stderr: "",
            },
          ]);
        }),
    );

    it.effect("counts an untracked file", () =>
      Effect.gen(function* () {
        const result = yield* changedAfter(base, (root) =>
          writeTree(root, { "lib/new.ts": "export const x = 1;\n" }),
        );
        const dirty = "; the working tree has uncommitted changes";
        expect(result).toStrictEqual({
          code: 0,
          stdout: lines(
            `${selectedSummary(1)}${dirty}, and the comparison included them`,
            mulCaught,
            `1 mutant tested in Xs: 1 caught${dirty}, and the run included them`,
          ),
          stderr: "",
        });
      }),
    );

    it.effect(
      "reads a ! glob wherever it stands, and across a catalog's and a mutant's select",
      () =>
        Effect.gen(function* () {
          const readme = (root: string) => commitTree(root, { "src/README.md": "# math, again\n" });
          const first = yield* changedAfter(
            { ...base, "mutants/math.toml": math('select = ["!src/**/*.md", "src/**"]') },
            readme,
          );
          expect(first).toStrictEqual({ code: 0, stdout: nothing, stderr: "" });
          const mutantOnly = yield* changedAfter(
            {
              ...base,
              "mutants/math.toml": math('select = ["src/**"]', 'select = ["!src/**/*.md"]\n'),
            },
            readme,
          );
          expect(mutantOnly).toStrictEqual({
            code: 0,
            stdout: lines(selectedSummary(1), addCaught, "1 mutant tested in Xs: 1 caught"),
            stderr: "",
          });
        }),
    );

    it.effect("counts a mutant that is added and selected once, as added", () =>
      Effect.gen(function* () {
        const named = mutant("add is named add", {
          file: "src/add.ts",
          find: "add =",
          replace: "plus =",
          test: "src/add.test.ts",
        });
        const root = yield* branchedRepo(base);
        yield* commitTree(root, {
          "src/helper.ts": "export const helper = 1; // one\n",
          "src/add.test.ts": "src/add.ts contains a + b\nsrc/add.ts contains add =\n",
          "mutants/math.toml": `${math('select = ["src/**"]')}\n${named}`,
        });
        const text = yield* changedIn(root);
        expect({ ...text, stdout: timeless(text.stdout) }).toStrictEqual({
          code: 0,
          stdout: lines(
            selectedSummary(2, 1),
            addCaught,
            subCaught,
            'mutants/math.toml:18: "add is named add": caught (assertion)',
            "3 mutants tested in Xs: 3 caught",
          ),
          stderr: "",
        });
        const tmp = yield* scratchDirectory;
        const json = yield* catchwireIn({ cwd: root, env: { TMPDIR: tmp } }, [
          "changed",
          "main",
          "--json",
        ]);
        const summary = yield* decodeSummary(json.stdout.trim().split("\n").at(-1));
        expect({ code: json.code, ...summary }).toStrictEqual({ code: 0, changed: 1, selected: 2 });
      }),
    );

    it.effect("selects no existing mutant through a select glob under --direct", () =>
      Effect.gen(function* () {
        const helper = (root: string) =>
          commitTree(root, { "src/helper.ts": "export const helper = 1; // one\n" });
        const text = yield* changedAfter(base, helper, ["--direct"]);
        expect(text).toStrictEqual({ code: 0, stdout: nothing, stderr: "" });
        const json = yield* changedAfter(base, helper, ["--direct", "--json"]);
        const summary = yield* decodeSummary(json.stdout.trim().split("\n").at(-1));
        expect({ code: json.code, ...summary }).toStrictEqual({ code: 0, changed: 0, selected: 0 });
      }),
    );

    it.effect("selects no existing mutant through a mutant's own select under --direct", () =>
      Effect.gen(function* () {
        const tree = { ...base, "mutants/math.toml": math("", 'select = ["src/helper.ts"]\n') };
        const helper = (root: string) =>
          commitTree(root, { "src/helper.ts": "export const helper = 1; // one\n" });
        const wide = yield* changedAfter(tree, helper);
        expect(wide).toStrictEqual({
          code: 0,
          stdout: lines(selectedSummary(1), subCaught, "1 mutant tested in Xs: 1 caught"),
          stderr: "",
        });
        const direct = yield* changedAfter(tree, helper, ["--direct"]);
        expect(direct).toStrictEqual({ code: 0, stdout: nothing, stderr: "" });
      }),
    );

    it.effect("runs a mutant whose also file changed under --direct", () =>
      Effect.gen(function* () {
        const shared = mutant("mul uses the helper", {
          file: "lib/mul.ts",
          find: "a * b",
          replace: "a / b",
          test: "checks/mul.txt",
          more: '\n[[mutant.also]]\nfile = "src/helper.ts"\nfind = "1"\nreplace = "2"\n',
        });
        const result = yield* changedAfter(
          { ...base, "mutants/other.toml": shared },
          (root) => commitTree(root, { "src/helper.ts": "export const helper = 1; // one\n" }),
          ["--direct"],
        );
        expect(result).toStrictEqual({
          code: 0,
          stdout: lines(
            selectedSummary(1),
            'mutants/other.toml:2: "mul uses the helper": caught (assertion)',
            "1 mutant tested in Xs: 1 caught",
          ),
          stderr: "",
        });
      }),
    );

    it.effect("lists a source file that gained code with no mutant under --direct", () =>
      Effect.gen(function* () {
        const result = yield* changedAfter(
          { ...base, "catchwire.toml": config('\n[changed]\nsource = ["src/**/*.ts"]\n') },
          (root) =>
            commitTree(root, {
              "src/helper.ts": "export const helper = 1;\nexport const two = 2;\n",
            }),
          ["--direct"],
        );
        expect(result).toStrictEqual({
          code: 1,
          stdout: lines(
            "src/helper.ts: gained code, and no added or changed mutant names it as its file",
            "1 source file gained code since main, 1 with no added or changed mutant; 0 mutants added or changed, 0 selected by changed files",
          ),
          stderr: "",
        });
      }),
    );

    it.effect("runs only the mutant whose file changed under --direct, and counts it", () =>
      Effect.gen(function* () {
        const sum = (root: string) =>
          commitTree(root, { "src/add.ts": "export const add = (a, b) => a + b; // sum\n" });
        const result = yield* changedAfter(base, sum, ["--direct"]);
        expect(result).toStrictEqual({
          code: 0,
          stdout: lines(selectedSummary(1), addCaught, "1 mutant tested in Xs: 1 caught"),
          stderr: "",
        });
        const json = yield* changedAfter(base, sum, ["--direct", "--json"]);
        const summary = yield* decodeSummary(json.stdout.trim().split("\n").at(-1));
        expect({ code: json.code, ...summary }).toStrictEqual({ code: 0, changed: 0, selected: 1 });
      }),
    );

    it.effect("runs only the mutant whose catcher test changed under --direct", () =>
      Effect.gen(function* () {
        const result = yield* changedAfter(
          base,
          (root) =>
            commitTree(root, { "src/sub.test.ts": "src/sub.ts contains a - b\n# a note\n" }),
          ["--direct"],
        );
        expect(result).toStrictEqual({
          code: 0,
          stdout: lines(selectedSummary(1), subCaught, "1 mutant tested in Xs: 1 caught"),
          stderr: "",
        });
      }),
    );

    it.effect("runs every mutant under --direct when a changed file matches [select] always", () =>
      Effect.gen(function* () {
        const always = config('\n[select]\nalways = ["catchwire.toml"]\n');
        const result = yield* changedAfter(
          { ...base, "catchwire.toml": always },
          (root) => commitTree(root, { "catchwire.toml": `${always}# a comment\n` }),
          ["--direct"],
        );
        expect(result).toStrictEqual({
          code: 0,
          stdout: lines(
            selectedSummary(3),
            addCaught,
            subCaught,
            mulCaught,
            "3 mutants tested in Xs: 3 caught",
          ),
          stderr: "",
        });
      }),
    );

    it.effect("runs an added mutant under --direct, and no other", () =>
      Effect.gen(function* () {
        const minus = mutant("add does not subtract", {
          file: "src/add.ts",
          find: "a + b",
          replace: "a - b",
          test: "src/add.test.ts",
        });
        const result = yield* changedAfter(
          base,
          (root) =>
            commitTree(root, { "mutants/math.toml": `${math('select = ["src/**"]')}\n${minus}` }),
          ["--direct"],
        );
        expect(result).toStrictEqual({
          code: 0,
          stdout: lines(
            selectedSummary(0, 1),
            'mutants/math.toml:18: "add does not subtract": caught (assertion)',
            "1 mutant tested in Xs: 1 caught",
          ),
          stderr: "",
        });
      }),
    );
  });
});
