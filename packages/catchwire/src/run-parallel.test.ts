import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { catchwireIn, exampleRepo, outputOf, startCatchwire } from "../test/example-repo.ts";
import {
  copyDirectoryIn,
  fakeConfig,
  fakeMutant,
  fakeRepo,
  jsonLines,
  leftovers,
  running,
  scratchDirectory,
} from "../test/fake-harness.ts";
import { commitAll, kill, shell, snapshot, timeless, waitForPids } from "../test/observe.ts";

const lines = (...all: ReadonlyArray<string>): string => [...all, ""].join("\n");

const logFile = (name: string) =>
  Effect.map(scratchDirectory, (directory) => `${directory}/${name}`);

const logLines = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => ""));
    return text.split("\n").filter((line) => line !== "");
  });

// Earlier mutants take longer, so with several workers the later ones finish first.
const mixedMutants = [
  fakeMutant("the value is one, slowly", { title: "after 600ms: expect 1" }),
  fakeMutant("the value ignores a leading space", {
    title: "after 400ms: expect 1",
    replace: " 1",
  }),
  fakeMutant("the value has a test", { title: "absent" }),
  fakeMutant("the harness survives the value", { title: "crash" }),
  fakeMutant("the value is one, quickly", { title: "after 100ms: expect 1" }),
  fakeMutant("the value is one", { title: "expect 1" }),
];

const mixedOutput = lines(
  'mutants/fake.toml:2: "the value is one, slowly": caught (assertion)',
  'mutants/fake.toml:9: "the value ignores a leading space": survived (every test passed)',
  `mutants/fake.toml:16: "the value has a test": empty (no test matches the catcher's title)`,
  'mutants/fake.toml:23: "the harness survives the value": broken (the harness exited with code 1 before replying)',
  "  first line",
  "  boom",
  'mutants/fake.toml:30: "the value is one, quickly": caught (assertion)',
  'mutants/fake.toml:37: "the value is one": caught (assertion)',
  "6 mutants tested in Xs: 3 caught, 1 survived, 1 empty, 1 broken",
);

const runWith = (tree: Parameters<typeof exampleRepo>[0], args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const root = yield* exampleRepo(tree);
    const tmp = yield* scratchDirectory;
    const result = yield* catchwireIn({ cwd: root, env: { TMPDIR: tmp } }, ["run", ...args]);
    return { ...result, stdout: timeless(result.stdout), root, tmp };
  });

const live = it.live;

const timeoutForRepeatedRuns = 20_000;

describe("catchwire run --jobs", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect(
      "prints the verdicts of --jobs 4 in catalog order, exactly as --jobs 1 prints them",
      () =>
        Effect.gen(function* () {
          const outputs = [];
          for (const jobs of ["1", "4"]) {
            const cwds = yield* logFile("cwds");
            const result = yield* runWith(fakeRepo(mixedMutants, fakeConfig([`--cwds=${cwds}`])), [
              "--jobs",
              jobs,
            ]);
            expect(result).toMatchObject({ code: 1, stdout: mixedOutput, stderr: "" });
            const copies = new Set(yield* logLines(cwds));
            expect(copies.size).toBe(Number(jobs));
            for (const copy of copies)
              expect(copy.startsWith(copyDirectoryIn(result.tmp))).toBe(true);
            expect(yield* leftovers(result.tmp)).toStrictEqual([]);
            outputs.push(result.stdout);
          }
          expect(outputs[1]).toBe(outputs[0]);
        }),
      timeoutForRepeatedRuns,
    );

    it.effect("opens no more workers than there are mutants", () =>
      Effect.gen(function* () {
        const copies = yield* scratchDirectory;
        const opened = yield* logFile("opened");
        const copy = `
[copy]
open = ["sh", "-c", "echo {name} >> \\"$1\\"; cp -R . \\"$0/{name}\\" && echo \\"$0/{name}\\"", "${copies}", "${opened}"]
close = ["rm", "-rf", "${copies}/{name}"]
`;
        const result = yield* runWith(
          fakeRepo(
            [
              fakeMutant("the value is one, slowly", { title: "after 300ms: expect 1" }),
              fakeMutant("the value is one", { title: "after 300ms: expect 1", replace: "3" }),
            ],
            fakeConfig([], copy),
          ),
          ["--jobs", "4"],
        );
        expect(result.code).toBe(0);
        const names = yield* logLines(opened);
        expect(names.map((name) => name.replace(/^catchwire-\d+-/u, "")).toSorted()).toStrictEqual([
          "1",
          "2",
        ]);
      }),
    );

    it.effect(
      "opens the copies after the first at once",
      () =>
        Effect.gen(function* () {
          const copies = yield* scratchDirectory;
          const meetings = yield* scratchDirectory;
          const meet = `case {name} in *-1) ;; *) touch "$1/{name}"; i=0; while [ $(ls "$1" | wc -l) -lt 2 ]; do i=$((i+1)); [ $i -gt 100 ] && exit 1; sleep 0.05; done ;; esac`;
          const copy = `
[copy]
open = ["sh", "-c", '${meet}; cp -R . "$0/{name}" && echo "$0/{name}"', "${copies}", "${meetings}"]
close = ["rm", "-rf", "${copies}/{name}"]
`;
          const result = yield* runWith(
            fakeRepo(
              [
                fakeMutant("the value is one", { title: "expect 1" }),
                fakeMutant("the value is one, again", { title: "expect 1", replace: "3" }),
                fakeMutant("the value is one, once more", { title: "expect 1", replace: "4" }),
              ],
              fakeConfig([], copy),
            ),
            ["--jobs", "3"],
          );
          expect(result).toMatchObject({ code: 0, stderr: "" });
        }),
      15_000,
    );

    it.effect("defaults to half the CPUs, and at least one worker", () =>
      Effect.gen(function* () {
        const cwds = yield* logFile("cwds");
        const half = Math.max(1, Math.floor(navigator.hardwareConcurrency / 2));
        const mutants = Array.from({ length: half + 1 }, (_, index) =>
          fakeMutant(`the value is one, take ${index}`, {
            title: "after 300ms: expect 1",
            replace: String(index + 2),
          }),
        );
        const result = yield* runWith(fakeRepo(mutants, fakeConfig([`--cwds=${cwds}`])), []);
        expect(result.code).toBe(0);
        expect(new Set(yield* logLines(cwds)).size).toBe(half);
      }),
    );

    it.effect(
      "runs the baselines and the mutants on every worker at once",
      () =>
        Effect.gen(function* () {
          const meetings = yield* scratchDirectory;
          const result = yield* runWith(
            {
              ...fakeRepo(
                [
                  fakeMutant("the value is one", { title: "meet 2: expect 1" }),
                  fakeMutant("the other value is one", {
                    title: "meet 2: expect 1",
                    test: "checks/other.txt",
                  }),
                ],
                fakeConfig([`--meet=${meetings}`]),
              ),
              "checks/other.txt": "1\n",
            },
            ["--jobs", "2"],
          );
          expect(result).toMatchObject({
            code: 0,
            stdout: lines(
              'mutants/fake.toml:2: "the value is one": caught (assertion)',
              'mutants/fake.toml:9: "the other value is one": caught (assertion)',
              "2 mutants tested in Xs: 2 caught",
            ),
            stderr: "",
          });
        }),
      15_000,
    );

    it.effect(
      "exits 2 on a --jobs that is not a positive integer, with nothing on stdout",
      () =>
        Effect.gen(function* () {
          const root = yield* exampleRepo(
            fakeRepo([fakeMutant("the value is one", { title: "expect 1" })]),
          );
          for (const jobs of ["0", "-1", "1.5", "many"])
            for (const command of [["run"], ["run", "--json"], ["changed", "HEAD", "--json"]]) {
              const result = yield* catchwireIn({ cwd: root }, [...command, "--jobs", jobs]);
              expect(result).toMatchObject({ code: 2, stdout: "" });
              expect(result.stderr).toContain(`Invalid value for flag --jobs: "${jobs}"`);
            }
        }),
      15_000,
    );

    it.effect(
      "stops before any test when a [copy] open command gives two workers the same copy",
      () =>
        Effect.gen(function* () {
          const fixed = `${yield* scratchDirectory}/fixed`;
          const pids = yield* logFile("pids");
          const open = `[ -d "$0" ] || cp -R . "$0"; echo "$0"`;
          const result = yield* runWith(
            fakeRepo(
              [
                fakeMutant("the value is one", { title: "expect 1" }),
                fakeMutant("the value is one, again", { title: "expect 1", replace: "3" }),
              ],
              fakeConfig(
                [`--pid-file=${pids}`],
                `
[copy]
open = ["sh", "-c", '${open}', "${fixed}"]
close = ["rm", "-rf", "${fixed}"]
`,
              ),
            ),
            ["--jobs", "2"],
          );
          expect(result).toMatchObject({
            code: 2,
            stdout: "",
            stderr: `catchwire: the [copy] open command sh -c ${open} ${fixed} printed "${fixed}", which is the copy of worker 1\n`,
          });
          expect(yield* logLines(pids)).toStrictEqual([]);
          expect(yield* leftovers(result.tmp)).toStrictEqual([]);
        }),
    );

    it.effect("stops before any mutant when a catcher fails on the unmutated source", () =>
      Effect.gen(function* () {
        const outputs = [];
        for (const jobs of ["1", "4"]) {
          const requests = yield* logFile("requests.jsonl");
          const result = yield* runWith(
            fakeRepo(
              [
                fakeMutant("the value is one", { title: "after 300ms: expect 1" }),
                fakeMutant("the value is two", { title: "expect 2" }),
                fakeMutant("the value is three", { title: "after 100ms: expect 3", replace: "3" }),
                fakeMutant("the value is four", { title: "expect 4", replace: "4" }),
              ],
              fakeConfig([`--requests=${requests}`]),
            ),
            ["--jobs", jobs],
          );
          expect(result).toMatchObject({
            code: 1,
            stdout: lines(
              'checks/value.txt: "expect 2": fails on the unmutated source (assertion)',
              'checks/value.txt: "after 100ms: expect 3": fails on the unmutated source (assertion)',
              'checks/value.txt: "expect 4": fails on the unmutated source (assertion)',
              "3 catchers fail on the unmutated source, so catchwire applied no mutant",
            ),
            stderr: "",
          });
          const sent = yield* jsonLines(requests);
          expect(sent).toHaveLength(4);
          expect(sent).toMatchObject(Array.from({ length: 4 }, () => ({ run: { changed: [] } })));
          outputs.push(result.stdout);
        }
        expect(outputs[1]).toBe(outputs[0]);
      }),
    );

    it.effect("runs the same mutants of a shard with --jobs 2 as with --jobs 1", () =>
      Effect.gen(function* () {
        const repo = fakeRepo(
          Array.from({ length: 6 }, (_, index) =>
            fakeMutant(`catcher ${index} catches`, {
              title: `after ${(6 - index) * 50}ms: expect 1`,
              replace: index % 2 === 0 ? "2" : " 1",
            }),
          ),
        );
        const serial = yield* runWith(repo, ["--shard", "2/3", "--jobs", "1"]);
        const parallel = yield* runWith(repo, ["--shard", "2/3", "--jobs", "2"]);
        expect(serial).toMatchObject({
          code: 1,
          stdout: lines(
            'mutants/fake.toml:9: "catcher 1 catches": survived (every test passed)',
            'mutants/fake.toml:30: "catcher 4 catches": caught (assertion)',
            "2 mutants tested in Xs: 1 caught, 1 survived",
          ),
        });
        expect(parallel).toMatchObject({ code: 1, stdout: serial.stdout });
      }),
    );

    live(
      "on SIGINT with every worker busy, stops each harness, removes each copy, and exits 130",
      () =>
        Effect.gen(function* () {
          const pids = yield* logFile("pids");
          const root = yield* exampleRepo(
            fakeRepo(
              Array.from({ length: 4 }, (_, index) =>
                fakeMutant(`the harness answers ${index}`, {
                  title: "hang",
                  replace: `${index + 2}`,
                }),
              ),
              fakeConfig([`--pid-file=${pids}`]),
            ),
          );
          yield* commitAll(root);
          yield* shell(root, "sh", "-c", "echo new > untracked.txt");
          const tmp = yield* scratchDirectory;
          const before = yield* snapshot(root);
          const status = yield* shell(root, "git", "status", "--porcelain");
          const handle = yield* startCatchwire({ cwd: root, env: { TMPDIR: tmp } }, [
            "run",
            "--jobs",
            "4",
          ]);
          const started = yield* waitForPids(pids, 8);
          expect(yield* leftovers(tmp)).toHaveLength(8);
          yield* handle.kill({ killSignal: "SIGINT" });
          expect((yield* outputOf(handle)).code).toBe(130);
          expect(yield* leftovers(tmp)).toStrictEqual([]);
          expect(yield* running(started)).toStrictEqual([]);
          expect(yield* snapshot(root)).toStrictEqual(before);
          expect(yield* shell(root, "git", "status", "--porcelain")).toBe(status);
        }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    );

    live(
      "closes every copy of a killed --jobs 4 run before the next run opens its own",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const copies = yield* scratchDirectory;
          const log = yield* logFile("copies");
          const custom = `
[copy]
open = ["sh", "-c", "echo open {name} >> \\"$1\\"; cp -R . \\"$0/{name}\\" && echo \\"$0/{name}\\"", "${copies}", "${log}"]
close = ["sh", "-c", "echo close {name} >> \\"$1\\"; rm -rf \\"$0/{name}\\"", "${copies}", "${log}"]
`;
          for (const copy of ["", custom]) {
            const pids = yield* logFile("pids");
            const root = yield* exampleRepo(
              fakeRepo(
                Array.from({ length: 4 }, (_, index) =>
                  fakeMutant(`the harness answers ${index}`, {
                    title: "hang",
                    replace: `${index + 2}`,
                  }),
                ),
                fakeConfig([`--pid-file=${pids}`], copy),
              ),
            );
            const tmp = yield* scratchDirectory;
            const handle = yield* startCatchwire({ cwd: root, env: { TMPDIR: tmp } }, [
              "run",
              "--jobs",
              "4",
            ]);
            const started = yield* waitForPids(pids, 8);
            yield* handle.kill({ killSignal: "SIGKILL" });
            yield* kill(yield* running(started));
            expect(yield* leftovers(tmp)).toHaveLength(copy === "" ? 8 : 4);
            yield* fs.writeFileString(
              `${root}/mutants/fake.toml`,
              fakeMutant("the value is one", { title: "expect 1" }),
            );
            const next = yield* catchwireIn({ cwd: root, env: { TMPDIR: tmp } }, [
              "run",
              "--jobs",
              "4",
            ]);
            expect(next).toMatchObject({ code: 0, stderr: "" });
            expect(yield* leftovers(tmp)).toStrictEqual([]);
            if (copy === "") continue;
            expect(yield* fs.readDirectory(copies)).toStrictEqual([]);
            const steps = yield* logLines(log);
            const killed = steps.slice(0, 4);
            const opened = steps[8] ?? "";
            expect(killed.every((step) => step.startsWith("open "))).toBe(true);
            expect(steps.slice(4, 8).toSorted()).toStrictEqual(
              killed.map((step) => step.replace("open", "close")).toSorted(),
            );
            expect(opened.startsWith("open ") && !killed.includes(opened)).toBe(true);
            expect(steps.slice(9)).toStrictEqual([opened.replace("open", "close")]);
          }
        }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
      timeoutForRepeatedRuns,
    );
  });
});
