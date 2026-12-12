import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";
import { catchwireRun, exampleRepo, nextestCommand } from "../test/harness-session.ts";

const toml = (values: ReadonlyArray<string>): string =>
  `[${values.map((value) => JSON.stringify(value)).join(", ")}]`;

const mutant = (id: string, replace: string, title: string): string => `[[mutant]]
id = ${JSON.stringify(id)}
file = "src/lib.rs"
find = "a + b"
replace = ${JSON.stringify(replace)}
catcher = { test = "src/lib.rs", title = ${JSON.stringify(title)} }
`;

const crate = {
  "catchwire.toml": `catalogs = ["mutants/*.toml"]

[harness.rust]
tests = ["src/**/*.rs"]
command = ${toml(nextestCommand)}
`,
  "Cargo.toml": `[package]
name = "example"
version = "0.1.0"
edition = "2021"
`,
  "src/lib.rs": `pub fn add(a: i32, b: i32) -> i32 {
    a + b
}

pub fn double(a: i32) -> i32 {
    a * 2
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adds() {
        assert_eq!(add(2, 3), 5);
    }

    #[test]
    fn doubles() {
        assert_eq!(double(2), 4);
    }
}
`,
  "mutants/add.toml": [
    mutant("add returns the sum", "a - b", "tests::adds"),
    mutant("add is pinned by the doubling test", "a - b", "tests::doubles"),
    mutant("add has a test for this", "a - b", "no_such_test"),
    mutant("add compiles with a string", 'a + "b"', "tests::adds"),
  ].join("\n"),
};

// cargo compiles the binary's absolute path into the integration test through CARGO_BIN_EXE_.
const binaryCrate = {
  "catchwire.toml": `catalogs = ["mutants/*.toml"]

[harness.rust]
tests = ["tests/**/*.rs"]
command = ${toml(nextestCommand)}
`,
  "Cargo.toml": `[package]
name = "greeter"
version = "0.1.0"
edition = "2021"
`,
  "src/main.rs": `fn main() {
    println!("hello");
}
`,
  "tests/cli.rs": `#[test]
fn prints_hello() {
    let output = std::process::Command::new(env!("CARGO_BIN_EXE_greeter"))
        .output()
        .unwrap();
    assert_eq!(String::from_utf8(output.stdout).unwrap(), "hello\\n");
}
`,
  "mutants/greeter.toml": `[[mutant]]
id = "greeter prints hello"
file = "src/main.rs"
find = '"hello"'
replace = '"bye"'
catcher = { test = "tests/cli.rs", title = "prints_hello" }
`,
};

const cargoBuildTests = (cwd: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(ChildProcess.make("cargo", ["build", "--tests"], { cwd }));
    yield* Stream.runDrain(handle.all);
    return Number(yield* handle.exitCode);
  }).pipe(Effect.scoped);

const timeoutForCargoRuns = 180_000;

describe("catchwire run with catchwire-command nextest", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect(
      "prints a verdict per mutant of a Rust crate: caught, survived, empty and broken",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const root = yield* exampleRepo(crate);
          const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "catchwire-tmp-" });
          const result = yield* catchwireRun(root, tmp);
          const lines = result.stdout.split("\n");
          expect(result.code).toBe(1);
          expect(lines.slice(0, 4)).toStrictEqual([
            'mutants/add.toml:2: "add returns the sum": caught (assertion)',
            'mutants/add.toml:9: "add is pinned by the doubling test": survived (every test passed)',
            `mutants/add.toml:16: "add has a test for this": empty (no test matches the catcher's title)`,
            'mutants/add.toml:23: "add compiles with a string": broken (the harness exited with code 1 before replying)',
          ]);
          expect(result.stdout).toContain("could not compile `example`");
          expect(lines.at(-2)).toMatch(
            /^4 mutants tested in .*: 1 caught, 1 survived, 1 empty, 1 broken$/u,
          );
        }),
      timeoutForCargoRuns,
    );
    it.effect(
      "runs the mutated binary, not the one the working tree built before the run",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const root = yield* exampleRepo(binaryCrate);
          expect(yield* cargoBuildTests(root)).toBe(0);
          const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "catchwire-tmp-" });
          const result = yield* catchwireRun(root, tmp);
          expect(result.stdout.split("\n")[0]).toBe(
            'mutants/greeter.toml:2: "greeter prints hello": caught (assertion)',
          );
          expect(result.code).toBe(0);
        }),
      timeoutForCargoRuns,
    );
  });
});
