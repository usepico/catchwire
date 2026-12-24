import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  addMutant,
  addRepo,
  catchwireIn,
  exampleRepo,
  type Tree,
  writeTree,
} from "../test/example-repo.ts";
import {
  fakeConfig,
  fakeHarness,
  fakeMutant,
  fakeRepo,
  scratchDirectory,
} from "../test/fake-harness.ts";
import { branchedRepo, commitTree } from "../test/git-repo.ts";
import { timeless } from "../test/observe.ts";

const decodeLine = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const runJson = (tree: Tree | string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const root = typeof tree === "string" ? tree : yield* exampleRepo(tree);
    const tmp = yield* scratchDirectory;
    const launch = { cwd: root, env: { TMPDIR: tmp } };
    const json = yield* catchwireIn(launch, [...args, "--json"]);
    const human = yield* catchwireIn(launch, args);
    const objects = yield* Effect.forEach(
      json.stdout.split("\n").filter((line) => line !== ""),
      (line) => decodeLine(line),
    );
    expect(json.stdout.endsWith("\n")).toBe(true);
    return { code: json.code, stderr: json.stderr, objects, human };
  });

const header = { catchwire: 1 };
const fakeCatcher = (title: string) => ({ harness: "fake", test: "checks/value.txt", title });
const at = (line: number, id: string) => ({
  ...header,
  kind: "mutant",
  catalog: "mutants/fake.toml",
  line,
  id,
  file: "checks/value.txt",
});
const counts = {
  mutants: 0,
  caught: 0,
  survived: 0,
  empty: 0,
  broken: 0,
  failing: 0,
  problems: 0,
};
const summary = (fields: Record<string, number | boolean>) => ({
  ...header,
  kind: "summary",
  ...counts,
  ms: expect.any(Number),
  jobs: 2,
  uncommitted: false,
  ...fields,
});

const timeoutForRepeatedRuns = 15_000;

describe("catchwire run --json", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect("prints one object per mutant in catalog order, then the summary", () =>
      Effect.gen(function* () {
        const result = yield* runJson(
          fakeRepo([
            fakeMutant("the value is one, slowly", { title: "after 300ms: expect 1" }),
            fakeMutant("the value ignores a leading space", { title: "expect 1", replace: " 1" }),
            fakeMutant("the value has a test", { title: "absent" }),
            fakeMutant("the harness survives the value", { title: "crash" }),
            fakeMutant("the value is not three", { title: "expect 1", replace: "3" }),
          ]),
          ["run", "--jobs", "2"],
        );
        expect(result.code).toBe(1);
        expect(result.human.code).toBe(1);
        expect(result.stderr).toBe("");
        expect(result.objects).toStrictEqual([
          {
            ...at(2, "the value is one, slowly"),
            catcher: fakeCatcher("after 300ms: expect 1"),
            outcome: "caught",
            reason: "assertion",
            detail: "assertion",
            ms: expect.any(Number),
          },
          {
            ...at(9, "the value ignores a leading space"),
            catcher: fakeCatcher("expect 1"),
            outcome: "survived",
            detail: "every test passed",
            ms: expect.any(Number),
          },
          {
            ...at(16, "the value has a test"),
            catcher: fakeCatcher("absent"),
            outcome: "empty",
            detail: "no test matches the catcher's title",
            ms: 0,
          },
          {
            ...at(23, "the harness survives the value"),
            catcher: fakeCatcher("crash"),
            outcome: "broken",
            detail: "the harness exited with code 1 before replying",
            output: ["first line", "boom"],
            ms: expect.any(Number),
          },
          {
            ...at(30, "the value is not three"),
            catcher: fakeCatcher("expect 1"),
            outcome: "caught",
            reason: "assertion",
            detail: "assertion",
            ms: expect.any(Number),
          },
          summary({ mutants: 5, caught: 2, survived: 1, empty: 1, broken: 1 }),
        ]);
        expect(timeless(result.human.stdout)).toContain(
          "5 mutants tested in Xs: 2 caught, 1 survived, 1 empty, 1 broken\n",
        );
      }),
    );

    it.effect("prints the catchers that fail on the unmutated source, then the summary", () =>
      Effect.gen(function* () {
        const result = yield* runJson(
          fakeRepo([
            fakeMutant("the value is one", { title: "expect 1" }),
            fakeMutant("the value is two", { title: "expect 2" }),
          ]),
          ["run", "--jobs", "2"],
        );
        expect(result).toMatchObject({ code: 1, stderr: "", human: { code: 1 } });
        expect(result.objects).toStrictEqual([
          { ...header, kind: "baseline", catcher: fakeCatcher("expect 2"), reason: "assertion" },
          summary({ failing: 1 }),
        ]);
      }),
    );

    it.effect("prints check's problems, then the summary", () =>
      Effect.gen(function* () {
        const result = yield* runJson(
          {
            ...addRepo,
            "catchwire.toml": fakeConfig().replace(
              'tests = ["checks/*.txt"]',
              'tests = ["**/*.test.ts"]',
            ),
            "harness.cjs": fakeHarness,
            "mutants/add.toml": addMutant.replace("a + b", "a * b"),
          },
          ["run", "--jobs", "2"],
        );
        expect(result).toMatchObject({ code: 1, stderr: "", human: { code: 1 } });
        expect(result.objects).toStrictEqual([
          {
            ...header,
            kind: "problem",
            file: "mutants/add.toml",
            line: 4,
            id: "add returns the sum",
            message: 'find "a * b" matches 0 times in src/add.ts',
          },
          summary({ problems: 1 }),
        ]);
      }),
    );

    it.effect("prints a line a harness wrote after its last reply as a problem", () =>
      Effect.gen(function* () {
        const result = yield* runJson(
          fakeRepo([fakeMutant("the harness answers once", { title: "extra line" })]),
          ["run", "--jobs", "2"],
        );
        expect(result).toMatchObject({ code: 1, stderr: "", human: { code: 1 } });
        expect(result.objects.slice(1)).toStrictEqual([
          {
            ...header,
            kind: "problem",
            harness: "fake",
            message: "wrote a line that answers no request: not json",
          },
          summary({ mutants: 1, caught: 1, problems: 1 }),
        ]);
      }),
    );

    it.effect(
      "names a diagnostic catcher's pinned lines in a mutant, not in a baseline",
      () =>
        Effect.gen(function* () {
          const pinned = (diagnostics: string, file: string, find: string, replace: string) => ({
            "catchwire.toml": fakeConfig(),
            "harness.cjs": fakeHarness,
            "diagnostics.txt": diagnostics,
            "checks/a.txt": "first\npinned\n",
            "lib/b.txt": "other\n",
            "mutants/fake.toml": `[[mutant]]
id = "a diagnostic on the pinned line catches"
file = "${file}"
find = "${find}"
replace = "${replace}"
catcher = { test = "checks/a.txt", harness = "fake", lines = ["pinned"] }
`,
          });
          const catcher = { harness: "fake", test: "checks/a.txt" };
          const caught = yield* runJson(
            pinned("none\n", "diagnostics.txt", "none", "checks/a.txt:2"),
            ["run", "--jobs", "2"],
          );
          expect(caught).toMatchObject({ code: 0, stderr: "", human: { code: 0 } });
          expect(caught.objects).toStrictEqual([
            {
              ...header,
              kind: "mutant",
              catalog: "mutants/fake.toml",
              line: 2,
              id: "a diagnostic on the pinned line catches",
              file: "diagnostics.txt",
              catcher: { ...catcher, lines: ["pinned"] },
              outcome: "caught",
              reason: "diagnostic",
              detail: "diagnostic",
              ms: expect.any(Number),
            },
            summary({ mutants: 1, caught: 1 }),
          ]);
          const failing = yield* runJson(pinned("checks/a.txt:2\n", "lib/b.txt", "other", "x"), [
            "run",
            "--jobs",
            "2",
          ]);
          expect(failing).toMatchObject({ code: 1, stderr: "", human: { code: 1 } });
          expect(failing.objects).toStrictEqual([
            {
              ...header,
              kind: "baseline",
              catcher,
              reason: "diagnostic",
              diagnostic: { file: "checks/a.txt", line: 2, message: "error FAKE1: declared" },
            },
            summary({ failing: 1 }),
          ]);
        }),
      timeoutForRepeatedRuns,
    );

    it.effect("catchwire changed --json prints the source files with no mutant, then the run", () =>
      Effect.gen(function* () {
        const root = yield* branchedRepo({
          ...fakeRepo([fakeMutant("the value is one", { title: "expect 1" })]),
          "catchwire.toml": fakeConfig([], '\n[changed]\nsource = ["src/**/*.ts"]\n'),
          "src/add.ts": "export const add = 1;\n",
        });
        yield* commitTree(root, {
          "src/add.ts": "export const add = 1;\nexport const sub = 2;\n",
          "mutants/more.toml": fakeMutant("the value is not three", {
            title: "expect 1",
            replace: "3",
          }),
        });
        yield* writeTree(root, { "notes.txt": "uncommitted\n" });
        const result = yield* runJson(root, ["changed", "main", "--jobs", "2"]);
        expect(result).toMatchObject({ code: 1, stderr: "", human: { code: 1 } });
        expect(result.objects).toStrictEqual([
          { ...header, kind: "unmutated", file: "src/add.ts" },
          {
            ...at(2, "the value is not three"),
            catalog: "mutants/more.toml",
            catcher: fakeCatcher("expect 1"),
            outcome: "caught",
            reason: "assertion",
            detail: "assertion",
            ms: expect.any(Number),
          },
          summary({
            mutants: 1,
            caught: 1,
            gained: 1,
            unmutated: 1,
            changed: 1,
            selected: 0,
            uncommitted: true,
          }),
        ]);
        const quiet = yield* branchedRepo(
          fakeRepo([fakeMutant("the value is one", { title: "expect 1" })]),
        );
        const nothing = yield* runJson(quiet, ["changed", "main", "--jobs", "2"]);
        expect(nothing).toMatchObject({ code: 0, stderr: "" });
        expect(nothing.objects).toStrictEqual([
          summary({ gained: 0, unmutated: 0, changed: 0, selected: 0 }),
        ]);
        expect(nothing.human.stdout).toBe(
          "no source file gained code since main, no mutant was added or changed, and no changed file selects a mutant, so there is nothing to check\n",
        );
      }),
    );
  });
});

// throwaway
