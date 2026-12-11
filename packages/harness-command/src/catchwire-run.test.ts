import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { catchwireRun, harnessCommand, vitestRepo } from "../test/harness-session.ts";

const toml = (values: ReadonlyArray<string>): string =>
  `[${values.map((value) => JSON.stringify(value)).join(", ")}]`;

const config = `catalogs = ["mutants/*.toml"]

[harness.vitest]
tests = ["src/*.test.ts"]
command = ${toml(harnessCommand)}

[harness.mute]
tests = ["mute/*.test.ts"]
command = ["true"]
`;

const mutant = (
  id: string,
  { file, find, replace, test, title, harness }: Readonly<Record<string, string>>,
): string => `[[mutant]]
id = ${JSON.stringify(id)}
file = ${JSON.stringify(file)}
find = ${JSON.stringify(find)}
replace = ${JSON.stringify(replace)}
catcher = { test = ${JSON.stringify(test)}, title = ${JSON.stringify(title)}${harness === undefined ? "" : `, harness = ${JSON.stringify(harness)}`} }
`;

const add = {
  file: "src/add.ts",
  find: "a + b",
  test: "src/add.test.ts",
  title: "adds two numbers",
};

const addMutants = [
  mutant("add returns the sum", { ...add, replace: "a - b" }),
  mutant("add ignores the order of its arguments", { ...add, replace: "b + a" }),
  mutant("add has a test for this", { ...add, replace: "a - b", title: "no such test" }),
  mutant("add runs under a harness that never shakes hands", {
    ...add,
    replace: "a - b",
    harness: "mute",
  }),
];

const addRepo = (mutants: ReadonlyArray<string>) => ({
  "catchwire.toml": config,
  "src/add.ts": "export const add = (a: number, b: number) => a + b;\n",
  "src/add.test.ts": `import { expect, test } from "vitest";
import { add } from "./add.ts";

test("adds two numbers", () => expect(add(2, 3)).toBe(5));
`,
  "mutants/add.toml": mutants.join("\n"),
});

const timeless = (stdout: string): string =>
  stdout.replace(/ tested in [\dm. ]+s/u, " tested in Xs");

const run = (files: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* vitestRepo(files);
    const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "catchwire-tmp-" });
    const result = yield* catchwireRun(root, tmp);
    return { ...result, stdout: timeless(result.stdout) };
  });

const timeoutForVitestRuns = 60_000;

describe("catchwire run with catchwire-command vitest", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect(
      "prints each verdict and exits 1, or 0 when every mutant is caught",
      () =>
        Effect.gen(function* () {
          expect(yield* run(addRepo(addMutants))).toMatchObject({
            code: 1,
            stdout: [
              'mutants/add.toml:2: "add returns the sum": caught (assertion)',
              'mutants/add.toml:9: "add ignores the order of its arguments": survived (every test passed)',
              `mutants/add.toml:16: "add has a test for this": empty (no test matches the catcher's title)`,
              'mutants/add.toml:23: "add runs under a harness that never shakes hands": broken (on the unmutated source, the harness exited with code 0 before its handshake)',
              "4 mutants tested in Xs: 1 caught, 1 survived, 1 empty, 1 broken",
              "",
            ].join("\n"),
          });
          expect(yield* run(addRepo(addMutants.slice(0, 1)))).toMatchObject({
            code: 0,
            stdout: [
              'mutants/add.toml:2: "add returns the sum": caught (assertion)',
              "1 mutant tested in Xs: 1 caught",
              "",
            ].join("\n"),
          });
        }),
      timeoutForVitestRuns,
    );

    it.effect(
      "matches the catcher's title literally, not as a pattern",
      () =>
        Effect.gen(function* () {
          const target = { file: "src/values.ts", find: "y = 1", replace: "y = 2" };
          const result = yield* run({
            "catchwire.toml": config,
            "src/values.ts": "export const x = 1;\nexport const y = 1;\n",
            "src/values.test.ts": `import { expect, test } from "vitest";
import { x, y } from "./values.ts";

test("a.b", () => expect(x).toBe(1));
test("axb", () => expect(y).toBe(1));
`,
            "mutants/values.toml": [
              mutant("y is one, caught by a.b", {
                ...target,
                test: "src/values.test.ts",
                title: "a.b",
              }),
              mutant("y is one, caught by axb", {
                ...target,
                test: "src/values.test.ts",
                title: "axb",
              }),
            ].join("\n"),
          });
          expect(result).toMatchObject({
            code: 1,
            stdout: [
              'mutants/values.toml:2: "y is one, caught by a.b": survived (every test passed)',
              'mutants/values.toml:9: "y is one, caught by axb": caught (assertion)',
              "2 mutants tested in Xs: 1 caught, 1 survived",
              "",
            ].join("\n"),
          });
        }),
      timeoutForVitestRuns,
    );
  });
});
