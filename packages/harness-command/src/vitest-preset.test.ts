import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { harness, parsed, request, vitestRepo } from "../test/harness-session.ts";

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

const ask = (cwd: string, titles: ReadonlyArray<string>, args?: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const session = yield* harness(cwd, args);
    const handshake = parsed(yield* session.line);
    const replies: unknown[] = [];
    for (const [index, title] of titles.entries()) {
      yield* session.send(request(index + 1, "src/math.test.ts", title));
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
    );

    it.effect("matches the title literally, as a part of the test's full name", () =>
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
    );

    it.effect("runs vitest with the launcher given after --", () =>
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
    );

    it.effect("exits 1 and says why when the test file does not load", () =>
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
    );

    it.effect("exits 1 on a line that is not a run request, and 0 when stdin closes", () =>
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
    );
  });
});
