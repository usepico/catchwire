import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { cached, cacheRepo, summary, touched } from "../test/cache-repo.ts";
import { commitTree } from "../test/git-repo.ts";
import { addCaught, lines, mulCaught, selectedSummary, subCaught } from "../test/select-repo.ts";

const timeoutForRepeatedRuns = 30_000;

const fields = `[[mutant]]
id = "mul uses the helper"
file = "lib/mul.ts"
find = "a * b"
replace = "a - b"
catcher = { test = "checks/mul.txt", title = "asserts", harness = "fake" }

[[mutant.also]]
file = "src/helper.ts"
find = "1"
replace = "2"

[[mutant]]
id = "the pinned line is checked"
file = "diagnostics.txt"
find = "none"
replace = "checks/pin.txt:1"
catcher = { test = "checks/pin.txt", lines = ["first"], harness = "fake" }
`;

const helped = (outcome: string) => `mutants/fields.toml:2: "mul uses the helper": ${outcome}`;
const pinned = (outcome: string) =>
  `mutants/fields.toml:14: "the pinned line is checked": ${outcome}`;

const helpedCaught = helped("caught (assertion)");
const pinnedCaught = pinned("caught (diagnostic)");

const fieldRepo = () =>
  cacheRepo(
    {
      "mutants/fields.toml": fields,
      "checks/mul2.txt": "lib/mul.ts contains a * b\n",
      "checks/pin.txt": "first\nsecond\n",
      "diagnostics.txt": "none\n",
      "src/other.ts": "export const other = 1;\n",
    },
    { ...touched, "diagnostics.txt": "none\n# changed\n" },
    '\n[harness.other]\ntests = ["nothing/*.txt"]\ncommand = ["bun", "harness.cjs"]\n',
  );

const others = [cached(addCaught), cached(subCaught), cached(mulCaught)];

const changes: ReadonlyArray<{
  readonly field: string;
  readonly from: string;
  readonly to: string;
  readonly code: number;
  readonly outcome: ReadonlyArray<string>;
  readonly counts: string;
}> = [
  {
    field: "the catcher's test",
    from: 'test = "checks/mul.txt"',
    to: 'test = "checks/mul2.txt"',
    code: 0,
    outcome: [helpedCaught, cached(pinnedCaught)],
    counts: "5 caught",
  },
  {
    field: "the catcher's title",
    from: 'title = "asserts"',
    to: 'title = "passes"',
    code: 1,
    outcome: [helped("survived (every test passed)"), cached(pinnedCaught)],
    counts: "4 caught, 1 survived",
  },
  {
    field: "the catcher's harness",
    from: 'title = "asserts", harness = "fake"',
    to: 'title = "asserts", harness = "other"',
    code: 0,
    outcome: [helpedCaught, cached(pinnedCaught)],
    counts: "5 caught",
  },
  {
    field: "the catcher's lines",
    from: 'lines = ["first"]',
    to: 'lines = ["second"]',
    code: 1,
    outcome: [
      cached(helpedCaught),
      pinned(
        'survived (no diagnostic on the pinned line "second"; the first in checks/pin.txt is at checks/pin.txt:1: error FAKE1: declared)',
      ),
    ],
    counts: "4 caught, 1 survived",
  },
  {
    field: "the file of an also edit",
    from: 'file = "src/helper.ts"',
    to: 'file = "src/other.ts"',
    code: 0,
    outcome: [helpedCaught, cached(pinnedCaught)],
    counts: "5 caught",
  },
  {
    field: "the find of an also edit",
    from: 'find = "1"',
    to: 'find = "= 1"',
    code: 0,
    outcome: [helpedCaught, cached(pinnedCaught)],
    counts: "5 caught",
  },
  {
    field: "the replace of an also edit",
    from: 'replace = "2"',
    to: 'replace = "3"',
    code: 0,
    outcome: [helpedCaught, cached(pinnedCaught)],
    counts: "5 caught",
  },
];

describe("the cache key covers every field of a mutant's entry", () => {
  it.layer(BunServices.layer)((it) => {
    for (const { field, from, to, code, outcome, counts } of changes)
      it.effect(
        `runs a mutant again when ${field} changes`,
        () =>
          Effect.gen(function* () {
            const repo = yield* fieldRepo();
            expect(yield* repo.changed()).toStrictEqual({
              code: 0,
              stdout: lines(
                selectedSummary(5),
                helpedCaught,
                pinnedCaught,
                addCaught,
                subCaught,
                mulCaught,
                summary(5, 0, "5 caught"),
              ),
              stderr: "",
            });
            yield* commitTree(repo.root, { "mutants/fields.toml": fields.replace(from, to) });
            expect(yield* repo.changed()).toStrictEqual({
              code,
              stdout: lines(selectedSummary(4, 1), ...outcome, ...others, summary(1, 4, counts)),
              stderr: "",
            });
            expect(yield* repo.status).toBe("");
          }),
        timeoutForRepeatedRuns,
      );
  });
});
