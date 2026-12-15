import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Tree } from "./example-repo.ts";
import { fakeConfig, fakeHarness } from "./fake-harness.ts";
import { branchedRepo, changedIn } from "./git-repo.ts";
import { timeless } from "./observe.ts";

export const lines = (...all: ReadonlyArray<string>): string => [...all, ""].join("\n");

export const mutant = (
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

export const add = (more = "") =>
  mutant("add returns the sum", {
    file: "src/add.ts",
    find: "a + b",
    replace: "a * b",
    test: "src/add.test.ts",
    more,
  });
export const sub = (more = "") =>
  mutant("sub returns the difference", {
    file: "src/sub.ts",
    find: "a - b",
    replace: "a + b",
    test: "src/sub.test.ts",
    more,
  });
export const mul = mutant("mul returns the product", {
  file: "lib/mul.ts",
  find: "a * b",
  replace: "a + b",
  test: "checks/mul.txt",
});

export const config = (extra = "") =>
  fakeConfig([], extra).replace(
    'tests = ["checks/*.txt"]',
    'tests = ["checks/*.txt", "src/*.test.ts"]',
  );

export const math = (select: string, more = "") => `${select}\n\n${add()}\n${sub(more)}`;

export const base: Tree = {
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

export const addCaught = 'mutants/math.toml:4: "add returns the sum": caught (assertion)';
export const subCaught = 'mutants/math.toml:11: "sub returns the difference": caught (assertion)';
export const mulCaught = 'mutants/other.toml:4: "mul returns the product": caught (assertion)';

export const selectedSummary = (n: number, changed = 0) =>
  `0 source files gained code since main; ${changed} ${changed === 1 ? "mutant" : "mutants"} added or changed, ${n} selected by changed files`;

export const nothing = lines(
  "no source file gained code since main, no mutant was added or changed, and no changed file selects a mutant, so there is nothing to check",
);

export const diagnostic = `[[mutant]]
id = "add is checked"
file = "src/add.ts"
find = "a + b"
replace = "a - b"
catcher = { test = "checks", harness = "fake" }
`;

export const decodeSummary = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ changed: Schema.Int, selected: Schema.Int })),
);

export const changedAfter = <E, R>(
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
