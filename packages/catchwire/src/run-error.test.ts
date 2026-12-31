import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { fakeMutant, fakeRepo, runIn } from "../test/fake-harness.ts";

const failingWith = (error: string) =>
  fakeRepo([fakeMutant("the value is one", { title: `fails with ${JSON.stringify(error)}` })]);

const parseJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

const objectsOf = (stdout: string): ReadonlyArray<unknown> =>
  stdout
    .trimEnd()
    .split("\n")
    .map((line) => parseJson(line));

const errorLinesOf = (stdout: string): ReadonlyArray<string> => stdout.split("\n").slice(1, -2);

const firstLineOf = (stdout: string): string | undefined => stdout.split("\n")[0];
const summaryLine = "1 catcher fails on the unmutated source, so catchwire applied no mutant";

describe("catchwire run: the error of a catcher that fails on the unmutated source", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect("prints the harness's error lines under the baseline line", () =>
      Effect.gen(function* () {
        const error = "AssertionError: expected 2 to be 3\n\n- 3\n+ 2\n\n ❯ src/add.test.ts:6:17\n";
        const result = yield* runIn(failingWith(error));
        expect(result.code).toBe(1);
        expect(firstLineOf(result.stdout)).toMatch(
          /^checks\/value\.txt: ".*": fails on the unmutated source \(thrown\)$/u,
        );
        expect(result.stdout.split("\n").slice(1)).toStrictEqual([
          "  AssertionError: expected 2 to be 3",
          "",
          "  - 3",
          "  + 2",
          "",
          "   ❯ src/add.test.ts:6:17",
          summaryLine,
          "",
        ]);
      }),
    );

    it.effect("prints the same lines under `output` with --json", () =>
      Effect.gen(function* () {
        const error = "boom\r\n\r\n at src/add.test.ts:6:17";
        const result = yield* runIn(failingWith(error), ["--json"]);
        expect(objectsOf(result.stdout)).toMatchObject([
          { kind: "baseline", reason: "thrown", output: ["boom", "", " at src/add.test.ts:6:17"] },
          { kind: "summary", failing: 1 },
        ]);
      }),
    );

    it.effect("removes ANSI escape sequences and any other escape character", () =>
      Effect.gen(function* () {
        const result = yield* runIn(
          failingWith("\u001b[31mexpected\u001b[39m \u001b[1;32m3\u001b[0m stray\u001b here\u001b"),
        );
        expect(result.stdout).not.toContain("\u001b");
        expect(result.stdout).toContain("\n  expected 3 stray here\n");
      }),
    );

    it.effect(
      "removes colon-parameter colour codes, terminated hyperlinks and character set selections",
      () =>
        Effect.gen(function* () {
          const result = yield* runIn(
            failingWith(
              "\u001b[38:2::255:0:0mred\u001b[0m \u001b]8;;https://example.com\u0007visible\u001b]8;;\u0007 \u001b]8;;https://example.com\u001b\\also\u001b]8;;\u001b\\ \u001b(B\u001b[mset",
            ),
          );
          expect(result.stdout).not.toContain("\u001b");
          expect(result.stdout).not.toContain("\u0007");
          expect(result.stdout).toContain("\n  red visible also set\n");
        }),
    );

    it.effect("keeps the trailing space of a line", () =>
      Effect.gen(function* () {
        const result = yield* runIn(failingWith("a\n+ b \nc"), ["--json"]);
        const [baseline] = objectsOf(result.stdout);
        expect(baseline).toMatchObject({ output: ["a", "+ b ", "c"] });
      }),
    );

    it.effect("shows 40 lines of a longer error, the first 20, a mark and the last 19", () =>
      Effect.gen(function* () {
        const lines = Array.from({ length: 200 }, (_, index) => `line ${index + 1}`);
        const result = yield* runIn(failingWith(lines.join("\n")), ["--json"]);
        const [baseline] = objectsOf(result.stdout);
        expect(baseline).toMatchObject({
          output: [...lines.slice(0, 20), "[... 161 lines omitted ...]", ...lines.slice(-19)],
        });
        const text = yield* runIn(failingWith(lines.join("\n")));
        expect(text.stdout.split("\n")).toHaveLength(1 + 40 + 1 + 1);
        expect(text.stdout).toContain("\n  line 1\n");
        expect(text.stdout).toContain("\n  [... 161 lines omitted ...]\n");
      }),
    );

    it.effect("shows an error of exactly 40 lines whole", () =>
      Effect.gen(function* () {
        const lines = Array.from({ length: 40 }, (_, index) => `line ${index + 1}`);
        const result = yield* runIn(failingWith(lines.join("\n")));
        expect(result.stdout).not.toContain("omitted");
        expect(result.stdout).toContain("\n  line 40\n");
      }),
    );

    it.effect("prints nothing extra when the harness sends no error text", () =>
      Effect.gen(function* () {
        const result = yield* runIn(fakeRepo([fakeMutant("v", { title: "expect 2" })]), ["--json"]);
        expect(result.stdout.split("\n")[0]).not.toContain('"output"');
        const text = yield* runIn(failingWith("  \n"));
        expect(errorLinesOf(text.stdout)).toStrictEqual([]);
        expect(text.stdout.split("\n")).toHaveLength(3);
      }),
    );

    it.effect("ignores the error of a caught mutant", () =>
      Effect.gen(function* () {
        const result = yield* runIn(
          fakeRepo([
            fakeMutant("the value is one", { title: 'mutated fails with "secret error"' }),
          ]),
        );
        expect(result.code).toBe(0);
        expect(result.stdout).toContain('"the value is one": caught (thrown)\n');
        expect(result.stdout).not.toContain("secret error");
      }),
    );
  });
});
