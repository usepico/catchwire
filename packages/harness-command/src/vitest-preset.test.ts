import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { harness, killed, parsed, request, running, vitestRepo } from "../test/harness-session.ts";

const tests = `import { describe, expect, test } from "vitest";

test("adds two numbers", () => expect(1 + 1).toBe(2));
test("compares", () => expect(1).toBe(2));
test("throws", () => {
  throw new Error("boom");
});
test("waits", () => new Promise((resolve) => setTimeout(resolve, 1000)), 50);
test.skip("is skipped", () => {});
test("a.b", () => expect(1).toBe(1));
test("axb", () => expect(1).toBe(2));
describe("group", () => {
  test("inner", () => expect(1).toBe(1));
});
`;

const timeoutForVitestRuns = 30_000;

const ask = (
  cwd: string,
  titles: ReadonlyArray<string | undefined>,
  args?: ReadonlyArray<string>,
  file = "src/math.test.ts",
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

describe("catchwire-command vitest", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect(
      "shakes hands, then reports what each requested test did, read from the JUnit report",
      () =>
        Effect.gen(function* () {
          const root = yield* vitestRepo({ "src/math.test.ts": tests });
          const result = yield* ask(root, [
            "adds two numbers",
            "compares",
            "throws",
            "waits",
            "is skipped",
            "no such test",
          ]);
          expect(result).toMatchObject({
            handshake: { catchwire: 1 },
            replies: [
              { id: 1, status: "passed" },
              { id: 2, status: "failed", reason: "assertion" },
              { id: 3, status: "failed", reason: "thrown" },
              { id: 4, status: "failed", reason: "timeout" },
              { id: 5, status: "skipped" },
              { id: 6, status: "not-found" },
            ],
            code: 0,
            stderr: "",
          });
          for (const reply of result.replies)
            expect(reply).toHaveProperty("ms", expect.any(Number));
        }),
      timeoutForVitestRuns,
    );

    it.effect(
      "sends the failure's text as `error`: the message and the location of the failed line",
      () =>
        Effect.gen(function* () {
          const root = yield* vitestRepo({ "src/math.test.ts": tests });
          const result = yield* ask(root, ["compares", "throws", "adds two numbers"]);
          const [compares, throws, passes] = result.replies as ReadonlyArray<{ error?: string }>;
          expect(compares?.error).toContain("expected 1 to be 2");
          expect(throws?.error).toContain("Error: boom");
          expect(throws?.error).toContain("src/math.test.ts:6:9");
          expect(passes).not.toHaveProperty("error");
        }),
      timeoutForVitestRuns,
    );

    it.effect(
      "falls back to the failure's message when the report has no stack trace",
      () =>
        Effect.gen(function* () {
          const root = yield* vitestRepo({
            "src/math.test.ts": tests,
            "vitest.config.ts": `export default { test: { reporters: [["junit", { stackTrace: false }]] } };\n`,
          });
          const result = yield* ask(root, ["compares"]);
          expect(result.replies).toMatchObject([
            { status: "failed", error: expect.stringContaining("expected 1 to be 2") },
          ]);
          expect((result.replies[0] as { error: string }).error).not.toContain("❯");
        }),
      timeoutForVitestRuns,
    );

    it.effect(
      "matches the title literally, as a part of the test's full name",
      () =>
        Effect.gen(function* () {
          const root = yield* vitestRepo({ "src/math.test.ts": tests });
          const result = yield* ask(root, ["a.b", "group > inner", "inner", "group inner"]);
          expect(result.replies).toMatchObject([
            { id: 1, status: "passed" },
            { id: 2, status: "passed" },
            { id: 3, status: "passed" },
            { id: 4, status: "not-found" },
          ]);
        }),
      timeoutForVitestRuns,
    );

    it.effect(
      "runs every test of the file for a request without a title",
      () =>
        Effect.gen(function* () {
          const root = yield* vitestRepo({
            "src/pass.test.ts": `import { expect, test } from "vitest";

test("adds", () => expect(1 + 1).toBe(2));
test("subtracts", () => expect(2 - 1).toBe(1));
`,
            "src/fail.test.ts": `import { expect, test } from "vitest";

test("adds", () => expect(1 + 1).toBe(2));
test("subtracts", () => expect(2 - 1).toBe(0));
`,
          });
          const passing = yield* ask(root, [undefined], undefined, "src/pass.test.ts");
          expect(passing).toMatchObject({
            replies: [{ id: 1, status: "passed" }],
            code: 0,
            stderr: "",
          });
          const failing = yield* ask(root, [undefined], undefined, "src/fail.test.ts");
          expect(failing).toMatchObject({
            replies: [{ id: 1, status: "failed", reason: "assertion" }],
            code: 0,
            stderr: "",
          });
        }),
      timeoutForVitestRuns,
    );

    it.effect(
      "runs vitest with the launcher given after --",
      () =>
        Effect.gen(function* () {
          const root = yield* vitestRepo({ "src/math.test.ts": tests });
          const launched = yield* ask(
            root,
            ["adds two numbers"],
            ["vitest", "--", "bun", "--bun", "node_modules/vitest/vitest.mjs", "run"],
          );
          expect(launched.replies).toMatchObject([{ id: 1, status: "passed" }]);
          const missing = yield* ask(root, ["adds two numbers"], ["vitest", "--", "false"]);
          expect(missing.code).toBe(1);
          expect(missing.stderr).toBe(
            "catchwire-command: vitest exited with code 1 and wrote no JUnit report: \n",
          );
        }),
      timeoutForVitestRuns,
    );

    it.effect(
      "reports a hook that fails as a failure of the test it runs for",
      () =>
        Effect.gen(function* () {
          const root = yield* vitestRepo({
            "src/hook.test.ts": `import { beforeAll, describe, expect, test } from "vitest";

beforeAll(() => new Promise((resolve) => setTimeout(resolve, 1000)), 50);
test("adds", () => expect(1).toBe(1));
`,
            "src/group.test.ts": `import { beforeAll, describe, expect, test } from "vitest";

describe("group", () => {
  beforeAll(() => {
    throw new Error("the hook fails");
  });
  test("adds", () => expect(1).toBe(1));
});
`,
          });
          const timedOut = yield* ask(root, ["adds"], undefined, "src/hook.test.ts");
          expect(timedOut).toMatchObject({
            replies: [{ id: 1, status: "failed", reason: "timeout" }],
            code: 0,
          });
          const thrown = yield* ask(root, ["adds"], undefined, "src/group.test.ts");
          expect(thrown).toMatchObject({
            replies: [{ id: 1, status: "failed", reason: "thrown" }],
            code: 0,
          });
        }),
      timeoutForVitestRuns,
    );

    it.effect(
      "reports a test named like its file as a test",
      () =>
        Effect.gen(function* () {
          const root = yield* vitestRepo({
            "src/named.test.ts": `import { expect, test } from "vitest";

test("src/named.test.ts", () => expect(1).toBe(1));
`,
            "src/alone.test.ts": `import { expect, test } from "vitest";

test("src/alone.test.ts", () => expect(1).toBe(2));
`,
          });
          const passing = yield* ask(root, ["src/named.test.ts"], undefined, "src/named.test.ts");
          expect(passing).toMatchObject({ replies: [{ id: 1, status: "passed" }], code: 0 });
          const failing = yield* ask(root, ["src/alone.test.ts"], undefined, "src/alone.test.ts");
          expect(failing).toMatchObject({
            replies: [{ id: 1, status: "failed", reason: "assertion" }],
            code: 0,
          });
        }),
      timeoutForVitestRuns,
    );

    it.effect(
      "reports the requested test file, not a file whose path extends its name",
      () =>
        Effect.gen(function* () {
          const root = yield* vitestRepo({
            "src/add.test.ts": `import { expect, test } from "vitest";

test("adds", () => expect(1 + 1).toBe(2));
`,
            "src/add.test.tsx": `import { expect, test } from "vitest";

test("adds", () => expect(1 + 1).toBe(3));
`,
          });
          const result = yield* ask(root, ["adds"], undefined, "src/add.test.ts");
          expect(result).toMatchObject({ replies: [{ id: 1, status: "passed" }], code: 0 });
        }),
      timeoutForVitestRuns,
    );

    it.effect(
      "replies to a run whose JUnit report ends in a bare <",
      () =>
        Effect.gen(function* () {
          const root = yield* vitestRepo({
            "src/math.test.ts": tests,
            "launcher.cjs": `const report = process.argv.find((arg) => arg.startsWith("--outputFile.junit="));
require("node:fs").writeFileSync(report.slice("--outputFile.junit=".length), "<testsuite></testsuite><");
`,
          });
          const result = yield* ask(
            root,
            ["adds two numbers"],
            ["vitest", "--", "bun", "launcher.cjs"],
          );
          expect(result).toMatchObject({ replies: [{ id: 1 }], code: 0 });
        }),
      timeoutForVitestRuns,
    );

    it.effect(
      "says why vitest failed with at most the last 64 KiB of its output",
      () =>
        Effect.gen(function* () {
          const root = yield* vitestRepo({
            "src/math.test.ts": tests,
            "launcher.cjs": `process.stdout.write("界".repeat(400000) + "END");
process.exitCode = 1;
`,
          });
          const result = yield* ask(
            root,
            ["adds two numbers"],
            ["vitest", "--", "bun", "launcher.cjs"],
          );
          expect(result).toMatchObject({ replies: [undefined], code: 1 });
          expect(result.stderr).toMatch(/^catchwire-command: vitest exited with code 1 .*END\n$/u);
          const prefix = "catchwire-command: vitest exited with code 1 and wrote no JUnit report: ";
          expect(new TextEncoder().encode(result.stderr).length).toBeLessThanOrEqual(
            prefix.length + 64 * 1024 + 1,
          );
        }),
      timeoutForVitestRuns,
    );

    it.effect(
      "exits 1 and says why when the test file does not load",
      () =>
        Effect.gen(function* () {
          const root = yield* vitestRepo({
            "src/math.test.ts": 'throw new Error("the module fails");\n',
          });
          const result = yield* ask(root, ["adds two numbers"]);
          expect(result.replies).toStrictEqual([undefined]);
          expect(result.code).toBe(1);
          expect(result.stderr).toBe(
            "catchwire-command: vitest exited with code 1 and no failed test: Error: the module fails\n",
          );
        }),
      timeoutForVitestRuns,
    );

    it.effect(
      "exits 1 on a line that is not a run request, and 0 when stdin closes",
      () =>
        Effect.gen(function* () {
          const root = yield* vitestRepo({ "src/math.test.ts": tests });
          const garbled = yield* Effect.scoped(
            Effect.gen(function* () {
              const session = yield* harness(root);
              yield* session.line;
              yield* session.send("garbage");
              return yield* session.close;
            }),
          );
          expect(garbled.code).toBe(1);
          expect(garbled.stderr).toContain("catchwire-command: not a run request: garbage: ");
          expect(yield* ask(root, [])).toMatchObject({ replies: [], code: 0, stderr: "" });
        }),
      timeoutForVitestRuns,
    );
  });
});

const waitForFile = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    for (let tries = 0; tries < 200; tries++) {
      if (yield* fs.exists(path)) return yield* fs.readFileString(path);
      yield* Effect.sleep(Duration.millis(50));
    }
    return yield* Effect.die(`${path} never appeared`);
  });

describe("catchwire-command vitest, when catchwire goes away", () => {
  it.live(
    "stops the running test and exits when stdin closes mid-run",
    () =>
      Effect.gen(function* () {
        const root = yield* vitestRepo({
          "src/hang.test.ts": `import { writeFileSync } from "node:fs";
import { test } from "vitest";

test("hangs", () => {
  writeFileSync("worker.pid", String(process.pid));
  return new Promise(() => {});
}, 600000);
`,
        });
        const session = yield* harness(root);
        yield* session.line;
        yield* session.send(request(1, "src/hang.test.ts", "hangs"));
        const worker = Number(yield* waitForFile(`${root}/worker.pid`));
        yield* session.close.pipe(Effect.timeout(Duration.seconds(10)));
        expect(yield* running([worker])).toStrictEqual([]);
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    timeoutForVitestRuns,
  );

  it.live(
    "stops a process the running test started in its own process group when stdin closes",
    () =>
      Effect.gen(function* () {
        const root = yield* vitestRepo({
          "src/hang.test.ts": `import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { test } from "vitest";

test("hangs", () => {
  const child = spawn("sleep", ["120"], { detached: true, stdio: "ignore" });
  writeFileSync("detached.pid", String(child.pid));
  return new Promise(() => {});
}, 600000);
`,
        });
        const session = yield* harness(root);
        yield* session.line;
        yield* session.send(request(1, "src/hang.test.ts", "hangs"));
        const detached = Number(yield* waitForFile(`${root}/detached.pid`));
        yield* Effect.addFinalizer(() => killed(detached));
        yield* session.close.pipe(Effect.timeout(Duration.seconds(10)));
        expect(yield* running([detached])).toStrictEqual([]);
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    timeoutForVitestRuns,
  );
});
