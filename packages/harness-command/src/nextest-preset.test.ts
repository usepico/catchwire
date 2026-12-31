import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { exampleRepo, harness, parsed, request, running } from "../test/harness-session.ts";

const manifest = (name: string): string => `[package]
name = "${name}"
version = "0.1.0"
edition = "2021"
`;

const lib = `pub fn add(a: i32, b: i32) -> i32 {
    a + b
}

#[cfg(test)]
mod tests {
    use super::add;

    #[test]
    fn adds() {
        assert_eq!(add(2, 3), 5);
    }

    #[test]
    fn compares() {
        assert!(add(2, 3) == 6);
    }

    #[test]
    fn panics() {
        panic!("boom");
    }

    #[test]
    fn unwraps() {
        "x".parse::<i32>().unwrap();
    }

    #[test]
    fn sleeps() {
        std::thread::sleep(std::time::Duration::from_secs(30));
    }

    #[test]
    #[ignore]
    fn is_ignored() {}

    #[test]
    fn sums_加() {}
}
`;

// The repo's own nextest config still applies under the preset's profile, except its
// default-filter: a catcher names its test, so a filter that hides tests must not hide it.
const crate = {
  "Cargo.toml": manifest("example"),
  "src/lib.rs": lib,
  ".config/nextest.toml": `[profile.default]
default-filter = "not test(adds)"

[[profile.default.overrides]]
filter = "test(sleeps)"
slow-timeout = { period = "500ms", terminate-after = 2 }
`,
};

const timeoutForCargoRuns = 120_000;

const ask = (
  cwd: string,
  titles: ReadonlyArray<string | undefined>,
  args: ReadonlyArray<string> = ["nextest"],
  file = "src/lib.rs",
) =>
  Effect.gen(function* () {
    const session = yield* harness(cwd, args);
    const handshake = parsed(yield* session.line);
    const replies: unknown[] = [];
    for (const [index, title] of titles.entries()) {
      yield* session.send(request(index + 1, file, title));
      replies.push(parsed(yield* session.line));
    }
    return { handshake, replies, ...(yield* session.close) };
  }).pipe(Effect.scoped);

describe("catchwire-command nextest", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect(
      "sends the panic message and its location as `error`",
      () =>
        Effect.gen(function* () {
          const root = yield* exampleRepo(crate);
          const result = yield* ask(root, ["panics", "compares", "sleeps"]);
          const [panics, compares, sleeps] = result.replies as ReadonlyArray<{ error?: string }>;
          expect(panics?.error).toContain("src/lib.rs:21:9");
          expect(panics?.error).toContain("boom");
          expect(compares?.error).toContain("src/lib.rs:");
          expect(compares?.error).toContain("assertion");
          expect(sleeps).toMatchObject({ reason: "timeout" });
        }),
      timeoutForCargoRuns,
    );

    it.effect(
      "shakes hands, then reports what each requested test did, read from the JUnit report",
      () =>
        Effect.gen(function* () {
          const root = yield* exampleRepo(crate);
          const result = yield* ask(root, [
            "adds",
            "compares",
            "panics",
            "unwraps",
            "sleeps",
            "is_ignored",
            "no_such_test",
          ]);
          expect(result).toMatchObject({
            handshake: { catchwire: 1 },
            replies: [
              { id: 1, status: "passed" },
              { id: 2, status: "failed", reason: "assertion" },
              { id: 3, status: "failed", reason: "thrown" },
              { id: 4, status: "failed", reason: "thrown" },
              { id: 5, status: "failed", reason: "timeout" },
              { id: 6, status: "not-found" },
              { id: 7, status: "not-found" },
            ],
            code: 0,
            stderr: "",
          });
          for (const reply of result.replies)
            expect(reply).toHaveProperty("ms", expect.any(Number));
        }),
      timeoutForCargoRuns,
    );

    it.effect(
      "runs every test of the package for a request without a title",
      () =>
        Effect.gen(function* () {
          const twoTests = (second: string) => ({
            "Cargo.toml": manifest("example"),
            "src/lib.rs": `#[cfg(test)]
mod tests {
    #[test]
    fn adds() {
        assert_eq!(2 + 3, 5);
    }

    #[test]
    fn subtracts() {
        assert_eq!(3 - 2, ${second});
    }
}
`,
          });
          const passing = yield* ask(yield* exampleRepo(twoTests("1")), [undefined]);
          expect(passing).toMatchObject({
            replies: [{ id: 1, status: "passed" }],
            code: 0,
            stderr: "",
          });
          const failing = yield* ask(yield* exampleRepo(twoTests("0")), [undefined]);
          expect(failing).toMatchObject({
            replies: [{ id: 1, status: "failed", reason: "assertion" }],
            code: 0,
            stderr: "",
          });
        }),
      timeoutForCargoRuns,
    );

    it.effect(
      "matches the title literally, as a part of the test's path",
      () =>
        Effect.gen(function* () {
          const root = yield* exampleRepo(crate);
          const result = yield* ask(root, [
            "tests::adds",
            "dds",
            "sums_加",
            "adds)",
            "adds,",
            "adds\\",
            " adds",
            "a.ds",
            "example tests::adds",
          ]);
          expect(result).toMatchObject({
            replies: [
              { id: 1, status: "passed" },
              { id: 2, status: "passed" },
              { id: 3, status: "passed" },
              { id: 4, status: "not-found" },
              { id: 5, status: "not-found" },
              { id: 6, status: "not-found" },
              { id: 7, status: "not-found" },
              { id: 8, status: "not-found" },
              { id: 9, status: "not-found" },
            ],
            code: 0,
            stderr: "",
          });
        }),
      timeoutForCargoRuns,
    );

    it.effect(
      "runs only the tests of the package whose directory holds the catcher's file",
      () =>
        Effect.gen(function* () {
          const adds = (body: string) => `#[cfg(test)]
mod tests {
    #[test]
    fn adds() {
        ${body}
    }
}
`;
          const root = yield* exampleRepo({
            "Cargo.toml": '[workspace]\nmembers = ["a", "b"]\nresolver = "2"\n',
            "a/Cargo.toml": manifest("a"),
            "a/src/lib.rs": adds("assert_eq!(1 + 1, 2);"),
            "b/Cargo.toml": manifest("b"),
            "b/src/lib.rs": adds("assert_eq!(1 + 1, 3);"),
          });
          expect(yield* ask(root, ["adds"], undefined, "a/src/lib.rs")).toMatchObject({
            replies: [{ id: 1, status: "passed" }],
            code: 0,
          });
          expect(yield* ask(root, ["adds"], undefined, "b/src/lib.rs")).toMatchObject({
            replies: [{ id: 1, status: "failed", reason: "assertion" }],
            code: 0,
          });
          const rooted = yield* exampleRepo({
            "Cargo.toml": `${manifest("root")}
[workspace]
members = ["member"]
default-members = [".", "member"]
`,
            "src/lib.rs": adds("assert_eq!(1 + 1, 2);"),
            "member/Cargo.toml": manifest("member"),
            "member/src/lib.rs": adds("assert_eq!(1 + 1, 3);"),
          });
          expect(yield* ask(rooted, ["adds"])).toMatchObject({
            replies: [{ id: 1, status: "passed" }],
            code: 0,
          });
          const outside = yield* ask(root, ["adds"], undefined, "tests/adds.rs");
          expect(outside).toMatchObject({ replies: [undefined], code: 1 });
          expect(outside.stderr).toBe(
            "catchwire-command: could not find a `Cargo.toml` with a `[package]` table in `tests` or any parent directory\n",
          );
        }),
      timeoutForCargoRuns,
    );

    it.effect(
      "exits 1 and says why when the crate does not compile",
      () =>
        Effect.gen(function* () {
          const root = yield* exampleRepo({
            ...crate,
            "src/lib.rs": lib.replace("a + b", 'a + "b"'),
          });
          const result = yield* ask(root, ["adds"]);
          expect(result).toMatchObject({ replies: [undefined], code: 1 });
          expect(result.stderr).toMatch(
            /^catchwire-command: nextest exited with code 101 and wrote no JUnit report: [^]*could not compile `example`/u,
          );
        }),
      timeoutForCargoRuns,
    );

    it.effect(
      "runs nextest with the launcher given after --",
      () =>
        Effect.gen(function* () {
          const root = yield* exampleRepo(crate);
          const launched = yield* ask(
            root,
            ["adds"],
            ["nextest", "--", "env", "cargo", "nextest", "run"],
          );
          expect(launched).toMatchObject({ replies: [{ id: 1, status: "passed" }], code: 0 });
          const failing = yield* ask(root, ["adds"], ["nextest", "--", "false"]);
          expect(failing).toMatchObject({ replies: [undefined], code: 1 });
          expect(failing.stderr).toBe(
            "catchwire-command: nextest exited with code 1 and wrote no JUnit report: \n",
          );
          const exited = yield* ask(
            root,
            ["adds"],
            ["nextest", "--", "sh", "-c", 'cargo nextest run "$@"; exit 3', "sh"],
          );
          expect(exited).toMatchObject({ replies: [undefined], code: 1 });
          expect(exited.stderr).toMatch(
            /^catchwire-command: nextest exited with code 3 and no failed test: [^]*1 test run: 1 passed/u,
          );
          const silent = yield* ask(root, ["adds"], ["nextest", "--", "true"]);
          expect(silent).toMatchObject({ replies: [undefined], code: 1 });
          expect(silent.stderr).toBe(
            "catchwire-command: nextest exited with code 0 and wrote no JUnit report: \n",
          );
        }),
      timeoutForCargoRuns,
    );
  });
});

const waitForFile = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    for (let tries = 0; tries < 1200; tries++) {
      if (yield* fs.exists(path)) return yield* fs.readFileString(path);
      yield* Effect.sleep(Duration.millis(50));
    }
    return yield* Effect.die(`${path} never appeared`);
  });

describe("catchwire-command nextest, when catchwire goes away", () => {
  it.live(
    "stops the running test, which nextest starts in a process group of its own, when stdin closes",
    () =>
      Effect.gen(function* () {
        const root = yield* exampleRepo({
          "Cargo.toml": manifest("example"),
          "src/lib.rs": `#[test]
fn hangs() {
    std::fs::write("test.pid", std::process::id().to_string()).unwrap();
    std::thread::sleep(std::time::Duration::from_secs(600));
}
`,
        });
        const session = yield* harness(root, ["nextest"]);
        yield* session.line;
        yield* session.send(request(1, "src/lib.rs", "hangs"));
        const test = Number(yield* waitForFile(`${root}/test.pid`));
        yield* session.close.pipe(Effect.timeout(Duration.seconds(10)));
        expect(yield* running([test])).toStrictEqual([]);
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    timeoutForCargoRuns,
  );
});
