import * as BunServices from "@effect/platform-bun/BunServices";
import { RunRequestLine } from "@usepico/catchwire-protocol";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import {
  catchwireRun,
  exampleRepo,
  harness,
  harnessMain,
  parsed,
  vitestRepo,
} from "../test/harness-session.ts";

const tsconfig = JSON.stringify({
  compilerOptions: { strict: true, noEmit: true, module: "preserve", target: "esnext", types: [] },
  include: ["src", "lib"],
});

// TypeScript 5.9 prints pretty diagnostics even to a pipe when tsconfig sets "pretty": true,
// unless the command line says --pretty false; this stands in for it.
const tsc5WithPrettyConfig = `#!/bin/sh
case " $* " in
  *" --pretty false "*) echo "src/kind.ts(7,10): error TS2678: Type '\\"b\\"' is not comparable to type '\\"a\\"'." ;;
  *) printf '\\033[96msrc/kind.ts\\033[0m:\\033[93m7\\033[0m:\\033[93m10\\033[0m - \\033[91merror\\033[0m TS2678: Type...\\n' ;;
esac
exit 2
`;

const kind = `export type Kind = "a" | "b";

export const label = (kind: Kind): string => {
  switch (kind) {
    case "a":
      return "A";
    case "b":
      return "B";
  }
};
`;

const encodeRequest = Schema.encodeSync(RunRequestLine);

const ask = (cwd: string, args: ReadonlyArray<string> = ["tsc"]) =>
  Effect.gen(function* () {
    const session = yield* harness(cwd, args);
    const handshake = parsed(yield* session.line);
    yield* session.send(
      encodeRequest({ id: 1, run: { test: "src", changed: [], timeoutMs: 60000 } }),
    );
    const reply = parsed(yield* session.line);
    return { handshake, reply, ...(yield* session.close) };
  }).pipe(Effect.scoped);

const timeoutForTscRuns = 60_000;

describe("catchwire-command tsc", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect(
      "reports each tsc error as a diagnostic, and passes when tsc finds none",
      () =>
        Effect.gen(function* () {
          const broken = yield* vitestRepo({
            "tsconfig.json": tsconfig,
            "src/kind.ts": kind.replace(' | "b"', ""),
            "lib/count.ts": "export const count: number = 1;\n",
          });
          expect(yield* ask(broken)).toMatchObject({
            handshake: { catchwire: 1 },
            reply: {
              id: 1,
              status: "failed",
              reason: "diagnostic",
              diagnostics: [
                { file: "src/kind.ts", line: 7, message: expect.stringMatching(/^error TS\d+: /u) },
              ],
            },
            code: 0,
            stderr: "",
          });
          const clean = yield* vitestRepo({ "tsconfig.json": tsconfig, "src/kind.ts": kind });
          expect(yield* ask(clean)).toMatchObject({
            reply: { id: 1, status: "passed" },
            code: 0,
            stderr: "",
          });
        }),
      timeoutForTscRuns,
    );

    it.effect(
      "asks tsc for plain output when the repo's tsconfig asks for pretty output",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const root = yield* exampleRepo({ "node_modules/.bin/tsc": tsc5WithPrettyConfig });
          yield* fs.chmod(`${root}/node_modules/.bin/tsc`, 0o755);
          expect(yield* ask(root)).toMatchObject({
            reply: {
              status: "failed",
              reason: "diagnostic",
              diagnostics: [{ file: "src/kind.ts", line: 7 }],
            },
            code: 0,
          });
        }),
      timeoutForTscRuns,
    );

    it.effect(
      "parses an error line whole when the command writes to stderr in the middle of it",
      () =>
        Effect.gen(function* () {
          const root = yield* vitestRepo({ "tsconfig.json": tsconfig, "src/kind.ts": kind });
          const result = yield* ask(root, [
            "tsc",
            "--",
            "sh",
            "-c",
            "printf 'src/ki'; sleep 0.2; echo warning >&2; sleep 0.2; echo 'nd.ts(7,1): error TS2678: sample'; exit 2",
          ]);
          expect(result).toMatchObject({
            reply: {
              status: "failed",
              reason: "diagnostic",
              diagnostics: [{ file: "src/kind.ts", line: 7, message: "error TS2678: sample" }],
            },
            code: 0,
          });
        }),
      timeoutForTscRuns,
    );

    it.effect(
      "exits with the command's output when the command fails without a diagnostic",
      () =>
        Effect.gen(function* () {
          const root = yield* vitestRepo({ "tsconfig.json": tsconfig, "src/kind.ts": kind });
          const result = yield* ask(root, [
            "tsc",
            "--",
            "sh",
            "-c",
            "echo 'error TS5083: Cannot read file tsconfig.json.'; exit 2",
          ]);
          expect(result).toMatchObject({
            reply: undefined,
            code: 1,
            stderr:
              "catchwire-command: the command exited with code 2 and reported no diagnostic: error TS5083: Cannot read file tsconfig.json.\n",
          });
        }),
      timeoutForTscRuns,
    );
  });
});

const toml = (values: ReadonlyArray<string>): string =>
  `[${values.map((value) => JSON.stringify(value)).join(", ")}]`;

const config = (command: ReadonlyArray<string>) => `catalogs = ["mutants/*.toml"]

[harness.typecheck]
tests = ["src", "lib"]
command = ${toml(["bun", harnessMain, "tsc", ...command])}
`;

const mutant = (id: string, find: string, replace: string, catcher: string): string => `[[mutant]]
id = ${JSON.stringify(id)}
file = "src/kind.ts"
find = ${JSON.stringify(find)}
replace = ${JSON.stringify(replace)}
catcher = ${catcher}
`;

const noB = (catcher: string, id = "a kind can be b") => mutant(id, ' | "b"', "", catcher);

const kindRepo = (
  mutants: ReadonlyArray<string>,
  extra: Readonly<Record<string, string>> = {},
) => ({
  "catchwire.toml": config([]),
  "tsconfig.json": tsconfig,
  "src/kind.ts": kind,
  "lib/count.ts": "export const count: number = 1;\n",
  "mutants/kind.toml": mutants.join("\n"),
  ...extra,
});

const timeless = (stdout: string): string =>
  stdout
    .replace(/ tested in [\dm. ]+s/u, " tested in Xs")
    .replaceAll(/error TS\d+: [^\n)]*/gu, "error TS<n>: <message>");

const run = (files: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* vitestRepo(files);
    const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "catchwire-tmp-" });
    const result = yield* catchwireRun(root, tmp);
    return { ...result, stdout: timeless(result.stdout) };
  });

describe("catchwire run with catchwire-command tsc", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect(
      "catches a mutant by a type error under the catcher's test or on its pinned lines",
      () =>
        Effect.gen(function* () {
          const result = yield* run(
            kindRepo([
              noB('{ test = "src", harness = "typecheck" }'),
              noB(
                `{ test = "src/kind.ts", harness = "typecheck", lines = ['    case "b":'] }`,
                "a kind can be b, pinned where the error lands",
              ),
              noB(
                `{ test = "src/kind.ts", harness = "typecheck", lines = ["export const label = (kind: Kind): string => {"] }`,
                "a kind can be b, pinned where no error lands",
              ),
              noB('{ test = "lib", harness = "typecheck" }', "a kind can be b, caught in lib"),
            ]),
          );
          expect(result).toMatchObject({
            code: 1,
            stdout: [
              'mutants/kind.toml:2: "a kind can be b": caught (diagnostic)',
              'mutants/kind.toml:9: "a kind can be b, pinned where the error lands": caught (diagnostic)',
              'mutants/kind.toml:16: "a kind can be b, pinned where no error lands": survived (no diagnostic on the pinned line "export const label = (kind: Kind): string => {"; the first in src/kind.ts is at src/kind.ts:7: error TS<n>: <message>)',
              'mutants/kind.toml:23: "a kind can be b, caught in lib": broken (every diagnostic lands outside lib, the first at src/kind.ts:7: error TS<n>: <message>)',
              "4 mutants tested in Xs: 2 caught, 1 survived, 1 broken",
              "",
            ].join("\n"),
            stderr: "",
          });
        }),
      timeoutForTscRuns,
    );

    it.effect(
      "stops before any mutant when the type check fails on the unmutated source",
      () =>
        Effect.gen(function* () {
          const result = yield* run(
            kindRepo([noB('{ test = "src", harness = "typecheck" }')], {
              "lib/count.ts": 'export const count: number = "one";\n',
            }),
          );
          expect(result).toMatchObject({
            code: 1,
            stdout: [
              "src: fails on the unmutated source (diagnostic)",
              "  lib/count.ts:1: error TS<n>: <message>",
              "1 catcher fails on the unmutated source, so catchwire applied no mutant",
              "",
            ].join("\n"),
            stderr: "",
          });
        }),
      timeoutForTscRuns,
    );

    it.effect(
      "runs the type check once on the unmutated source for the mutants that share a catcher",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const log = path.join(
            yield* fs.makeTempDirectoryScoped({ prefix: "catchwire-starts-" }),
            "starts.log",
          );
          const catcher = '{ test = "src", harness = "typecheck" }';
          const result = yield* run(
            kindRepo(
              [
                noB(catcher),
                mutant("a has label A", 'return "A";', "return 1;", catcher),
                mutant("b has label B", 'return "B";', "return 2;", catcher),
                mutant("a label is a string", "): string =>", "): number =>", catcher),
                mutant("a is a kind", 'case "a":', 'case "c":', catcher),
              ],
              {
                "catchwire.toml": config(["--", "sh", "-c", `echo start >> '${log}'; exec tsc`]),
              },
            ),
          );
          expect(result).toMatchObject({ code: 0, stderr: "" });
          expect(yield* fs.readFileString(log)).toBe("start\n".repeat(6));
        }),
      timeoutForTscRuns,
    );

    it.effect(
      "shows the command's failure line and the end of stdout and of stderr under a broken verdict",
      () =>
        Effect.gen(function* () {
          const script =
            'i=1; while [ $i -le 25 ]; do echo warning-$i >&2; i=$((i+1)); done; sleep 0.3; echo "error TS5083: Cannot read file tsconfig.json."; exit 2';
          const result = yield* run(
            kindRepo([noB('{ test = "src", harness = "typecheck" }')], {
              "catchwire.toml": config(["--", "sh", "-c", script]),
            }),
          );
          const warnings = Array.from({ length: 9 }, (_, index) => `  warning-${index + 17}`);
          expect(result).toMatchObject({
            code: 1,
            stdout: [
              'mutants/kind.toml:2: "a kind can be b": broken (on the unmutated source, the harness exited with code 1 before replying)',
              "  catchwire-command: the command exited with code 2 and reported no diagnostic: error TS<n>: <message>",
              ...warnings,
              "1 mutant tested in Xs: 1 broken",
              "",
            ].join("\n"),
          });
        }),
      timeoutForTscRuns,
    );
  });
});
