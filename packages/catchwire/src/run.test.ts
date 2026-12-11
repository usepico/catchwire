import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import {
  fakeConfig,
  fakeMutant,
  fakeRepo,
  jsonLines,
  leftovers,
  pidsIn,
  runIn,
  running,
  scratchDirectory,
} from "../test/fake-harness.ts";

const timeless = (stdout: string): string =>
  stdout.replace(/ tested in [\dm. ]+s/u, " tested in Xs");

const logged = (name: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    return path.join(yield* scratchDirectory, name);
  });

const live = it.live;

describe("catchwire run: verdicts", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect(
      "prints one verdict per mutant and a summary, and exits 1 unless all are caught",
      () =>
        Effect.gen(function* () {
          const result = yield* runIn(
            fakeRepo([
              fakeMutant("the value is one", { title: "expect 1" }),
              fakeMutant("the value ignores a leading space", { title: "expect 1", replace: " 1" }),
              fakeMutant("the value has a test", { title: "absent" }),
              fakeMutant("the value test runs", { title: "skipped" }),
              fakeMutant("the harness survives the value", { title: "crash" }),
              fakeMutant("the value keeps its test", { title: "vanish" }),
            ]),
          );
          expect({ ...result, stdout: timeless(result.stdout) }).toMatchObject({
            code: 1,
            stdout: [
              'mutants/fake.toml:2: "the value is one": caught (assertion)',
              'mutants/fake.toml:9: "the value ignores a leading space": survived (every test passed)',
              `mutants/fake.toml:16: "the value has a test": empty (no test matches the catcher's title)`,
              `mutants/fake.toml:23: "the value test runs": empty (the catcher's test is skipped)`,
              'mutants/fake.toml:30: "the harness survives the value": broken (the harness exited with code 1 before replying)',
              "  first line",
              "  boom",
              `mutants/fake.toml:37: "the value keeps its test": empty (no test matches the catcher's title)`,
              "6 mutants tested in Xs: 1 caught, 1 survived, 3 empty, 1 broken",
              "",
            ].join("\n"),
            stderr: "",
          });
          expect(yield* leftovers(result.tmp)).toStrictEqual([]);
        }),
    );

    it.effect("exits 0 when every mutant is caught", () =>
      Effect.gen(function* () {
        const result = yield* runIn(
          fakeRepo([fakeMutant("the value is one", { title: "expect 1" })]),
        );
        expect({ ...result, stdout: timeless(result.stdout) }).toMatchObject({
          code: 0,
          stdout:
            'mutants/fake.toml:2: "the value is one": caught (assertion)\n1 mutant tested in Xs: 1 caught\n',
          stderr: "",
        });
      }),
    );

    it.effect(
      "runs each catcher on the unmutated source, then once per mutant with its files",
      () =>
        Effect.gen(function* () {
          const requests = yield* logged("requests.jsonl");
          const { code } = yield* runIn(
            fakeRepo(
              [
                fakeMutant("the value is one", { title: "expect 1" }),
                fakeMutant("the value is not three", { title: "expect 1", replace: "3" }),
              ],
              fakeConfig([`--requests=${requests}`]),
            ),
            ["--jobs", "1"],
          );
          expect(code).toBe(0);
          const run = (changed: ReadonlyArray<string>) => ({
            test: "checks/value.txt",
            title: "expect 1",
            changed,
            timeoutMs: 120000,
          });
          expect(yield* jsonLines(requests)).toStrictEqual([
            { id: 1, run: run([]) },
            { id: 2, run: run(["checks/value.txt"]) },
            { id: 3, run: run(["checks/value.txt"]) },
          ]);
        }),
    );

    it.effect("stops before any mutant when a catcher fails on the unmutated source", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const requests = yield* logged("requests.jsonl");
        const result = yield* runIn(
          fakeRepo(
            [
              fakeMutant("the value is one", { title: "expect 1" }),
              fakeMutant("the value is two", { title: "expect 2" }),
              fakeMutant("the value is three", { title: "expect 3", replace: "3" }),
            ],
            fakeConfig([`--requests=${requests}`]),
          ),
        );
        expect(result).toMatchObject({
          code: 1,
          stdout: [
            'checks/value.txt: "expect 2": fails on the unmutated source (assertion)',
            'checks/value.txt: "expect 3": fails on the unmutated source (assertion)',
            "2 catchers fail on the unmutated source, so catchwire applied no mutant",
            "",
          ].join("\n"),
          stderr: "",
        });
        expect(yield* jsonLines(requests)).toMatchObject([
          { run: { changed: [] } },
          { run: { changed: [] } },
          { run: { changed: [] } },
        ]);
        expect(yield* fs.readFileString(`${result.root}/checks/value.txt`)).toBe("1\n");
      }),
    );

    it.effect(
      "marks the mutants of a catcher that runs no test or breaks without applying them",
      () =>
        Effect.gen(function* () {
          const requests = yield* logged("requests.jsonl");
          const result = yield* runIn({
            ...fakeRepo(
              [
                fakeMutant("the value has a test", { title: "absent" }),
                fakeMutant("the other harness starts", {
                  title: "other",
                  test: "checks/other.txt",
                }),
              ],
              fakeConfig(
                [`--requests=${requests}`],
                `
[harness.other]
tests = ["checks/other.txt"]
command = ["bun", "harness.cjs", "--exit-at-start"]
`,
              ).replace('tests = ["checks/*.txt"]', 'tests = ["checks/value.txt"]'),
            ),
            "checks/other.txt": "1\n",
          });
          expect({ ...result, stdout: timeless(result.stdout) }).toMatchObject({
            code: 1,
            stdout: [
              `mutants/fake.toml:2: "the value has a test": empty (no test matches the catcher's title)`,
              'mutants/fake.toml:9: "the other harness starts": broken (on the unmutated source, the harness exited with code 3 before its handshake)',
              "  cannot start: no runtime",
              "2 mutants tested in Xs: 1 empty, 1 broken",
              "",
            ].join("\n"),
          });
          expect(yield* jsonLines(requests)).toHaveLength(1);
        }),
    );
  });
});

describe("catchwire run: harness protocol", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect("stops a harness at its timeout, kills its processes, and starts a fresh one", () =>
      Effect.gen(function* () {
        const pids = yield* logged("pids");
        const result = yield* runIn(
          fakeRepo(
            [
              fakeMutant("the harness answers", { title: "hang" }),
              fakeMutant("the value is one", { title: "expect 1" }),
            ],
            fakeConfig([`--pid-file=${pids}`]).replace(
              'tests = ["checks/*.txt"]',
              'tests = ["checks/*.txt"]\ntimeout = 1',
            ),
          ),
        );
        expect({ ...result, stdout: timeless(result.stdout) }).toMatchObject({
          code: 1,
          stdout: [
            'mutants/fake.toml:2: "the harness answers": broken (the harness sent no reply within 1s, so catchwire stopped it)',
            'mutants/fake.toml:9: "the value is one": caught (assertion)',
            "2 mutants tested in Xs: 1 caught, 1 broken",
            "",
          ].join("\n"),
        });
        const started = yield* pidsIn(pids);
        expect(started).toHaveLength(3);
        expect(yield* running(started)).toStrictEqual([]);
      }),
    );

    it.effect("kills a process the harness started in a process group of its own", () =>
      Effect.gen(function* () {
        const pids = yield* logged("pids");
        const result = yield* runIn(
          fakeRepo(
            [fakeMutant("the harness answers", { title: "hang" })],
            fakeConfig(["--detach", "--deaf", `--pid-file=${pids}`]).replace(
              'tests = ["checks/*.txt"]',
              'tests = ["checks/*.txt"]\ntimeout = 1',
            ),
          ),
        );
        expect(timeless(result.stdout)).toBe(
          [
            'mutants/fake.toml:2: "the harness answers": broken (the harness sent no reply within 1s, so catchwire stopped it)',
            "1 mutant tested in Xs: 1 broken",
            "",
          ].join("\n"),
        );
        const started = yield* pidsIn(pids);
        expect(started).toHaveLength(2);
        expect(yield* running(started)).toStrictEqual([]);
      }),
    );

    it.effect("marks a mutant broken when the harness breaks the protocol", () =>
      Effect.gen(function* () {
        const result = yield* runIn(
          fakeRepo([
            fakeMutant("the harness replies in JSON", { title: "garble" }),
            fakeMutant("the harness echoes the id", { title: "wrong id" }),
          ]),
          ["--jobs", "1"],
        );
        expect(timeless(result.stdout)).toBe(
          [
            'mutants/fake.toml:2: "the harness replies in JSON": broken (the harness replied with a line that is not a reply: not json)',
            'mutants/fake.toml:9: "the harness echoes the id": broken (the harness replied to request 5, not to request 4)',
            "2 mutants tested in Xs: 2 broken",
            "",
          ].join("\n"),
        );
      }),
    );

    it.effect("breaks a harness that writes a line no request asked for", () =>
      Effect.gen(function* () {
        const between = yield* runIn(
          fakeRepo([
            fakeMutant("the harness answers once", { title: "extra line" }),
            fakeMutant("the value is one", { title: "expect 1" }),
          ]),
          ["--jobs", "1"],
        );
        expect({ ...between, stdout: timeless(between.stdout) }).toMatchObject({
          code: 1,
          stdout: [
            'mutants/fake.toml:2: "the harness answers once": caught (assertion)',
            'mutants/fake.toml:9: "the value is one": broken (the harness wrote a line that answers no request: not json)',
            "2 mutants tested in Xs: 1 caught, 1 broken",
            "",
          ].join("\n"),
        });
        const last = yield* runIn(
          fakeRepo([fakeMutant("the harness answers once", { title: "extra line" })]),
        );
        expect({ ...last, stdout: timeless(last.stdout) }).toMatchObject({
          code: 1,
          stdout: [
            'mutants/fake.toml:2: "the harness answers once": caught (assertion)',
            'harness "fake" wrote a line that answers no request: not json',
            "1 mutant tested in Xs: 1 caught",
            "",
          ].join("\n"),
        });
      }),
    );

    live("stops a harness that keeps writing after its stdin closes", () =>
      Effect.gen(function* () {
        const pids = yield* logged("pids");
        const started = yield* Clock.currentTimeMillis;
        const result = yield* runIn(
          fakeRepo(
            [fakeMutant("the value is one", { title: "expect 1" })],
            fakeConfig(["--chatty", `--pid-file=${pids}`]),
          ),
        );
        expect((yield* Clock.currentTimeMillis) - started).toBeLessThan(4000);
        expect(result.code).toBe(1);
        expect(timeless(result.stdout)).toMatch(
          /^mutants\/fake\.toml:2: "the value is one": caught \(assertion\)\nharness "fake" wrote \d+ lines that answer no request, the first: chatter\n1 mutant tested in Xs: 1 caught\n$/u,
        );
        expect(yield* running(yield* pidsIn(pids))).toStrictEqual([]);
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    );

    it.effect("sends a timeout given in fractions of a second in whole milliseconds", () =>
      Effect.gen(function* () {
        const requests = yield* logged("requests");
        const result = yield* runIn(
          fakeRepo(
            [fakeMutant("the value is one", { title: "expect 1" })],
            fakeConfig([`--requests=${requests}`]).replace(
              'tests = ["checks/*.txt"]',
              'tests = ["checks/*.txt"]\ntimeout = 1.005',
            ),
          ),
        );
        expect(result.code).toBe(0);
        expect(yield* jsonLines(requests)).toMatchObject([
          { run: { timeoutMs: 1005 } },
          { run: { timeoutMs: 1005 } },
        ]);
      }),
    );

    it.effect("marks a mutant broken when the harness sends no handshake or a garbled one", () =>
      Effect.gen(function* () {
        const mutants = [fakeMutant("the value is one", { title: "expect 1" })];
        const silent = yield* runIn(
          fakeRepo(
            mutants,
            fakeConfig(["--silent"]).replace(
              'tests = ["checks/*.txt"]',
              'tests = ["checks/*.txt"]\ntimeout = 0.5',
            ),
          ),
        );
        expect(timeless(silent.stdout)).toBe(
          'mutants/fake.toml:2: "the value is one": broken (on the unmutated source, the harness sent no handshake within 0.5s, so catchwire stopped it)\n1 mutant tested in Xs: 1 broken\n',
        );
        const garbled = yield* runIn(fakeRepo(mutants, fakeConfig(["--garbled-handshake"])));
        expect(timeless(garbled.stdout)).toBe(
          `mutants/fake.toml:2: "the value is one": broken (on the unmutated source, the harness's first line is not a catchwire handshake: hello)\n1 mutant tested in Xs: 1 broken\n`,
        );
      }),
    );

    it.effect(
      "stops the run with exit code 2 when the harness speaks another protocol version",
      () =>
        Effect.gen(function* () {
          const result = yield* runIn(
            fakeRepo(
              [fakeMutant("the value is one", { title: "expect 1" })],
              fakeConfig(["--version-2"]),
            ),
          );
          expect(result).toMatchObject({
            code: 2,
            stdout: "",
            stderr:
              'catchwire: harness "fake" speaks protocol version 2, and this catchwire speaks version 1\n',
          });
          expect(yield* leftovers(result.tmp)).toStrictEqual([]);
        }),
    );
  });
});
