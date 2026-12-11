import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";
import { catchwireIn, exampleRepo, outputOf, startCatchwire } from "../test/example-repo.ts";
import {
  fakeConfig,
  fakeMutant,
  fakeRepo,
  jsonLines,
  leftovers,
  pidsIn,
  running,
  scratchDirectory,
} from "../test/fake-harness.ts";

const timeless = (stdout: string): string =>
  stdout.replace(/ tested in [\dm. ]+s/u, " tested in Xs");

const snapshot = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const files = new Map<string, string>();
    for (const file of (yield* fs.readDirectory(root, { recursive: true })).toSorted((a, b) =>
      a.localeCompare(b),
    )) {
      const full = path.join(root, file);
      if ((yield* fs.stat(full)).type === "File") files.set(file, yield* fs.readFileString(full));
    }
    return files;
  });

const shell = (cwd: string, ...argv: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const [command = "", ...args] = argv;
    const handle = yield* spawner.spawn(ChildProcess.make(command, args, { cwd }));
    const stdout = yield* Stream.mkString(Stream.decodeText(handle.stdout));
    yield* handle.exitCode;
    return stdout;
  }).pipe(Effect.scoped);

const kill = (pids: ReadonlyArray<number>) => shell(".", "kill", "-9", ...pids.map(String));

const waitForPids = (file: string, count: number) =>
  Effect.gen(function* () {
    for (let tries = 0; tries < 200; tries++) {
      const pids = yield* pidsIn(file);
      if (pids.length >= count) return pids;
      yield* Effect.sleep(Duration.millis(50));
    }
    return yield* Effect.die(`${file} never held ${count} pids`);
  });

const hangingRepo = (pids: string, extra = "") =>
  fakeRepo(
    [fakeMutant("the harness answers", { title: "hang" })],
    fakeConfig([`--pid-file=${pids}`], extra),
  );

const live = it.live;

describe("catchwire run: the working tree", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect(
      "runs the mutants in a copy, leaves the tree byte-identical, and removes the copy",
      () =>
        Effect.gen(function* () {
          const root = yield* exampleRepo(
            fakeRepo([fakeMutant("the value is one", { title: "expect 1" })]),
          );
          const tmp = yield* scratchDirectory;
          const before = yield* snapshot(root);
          const result = yield* catchwireIn({ cwd: root, env: { TMPDIR: tmp } }, ["run"]);
          expect(result.code).toBe(0);
          expect(yield* snapshot(root)).toStrictEqual(before);
          expect(yield* leftovers(tmp)).toStrictEqual([]);
        }),
    );

    it.effect("leaves the working tree unmutated while the harness runs a mutant", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const seen = `${yield* scratchDirectory}/seen`;
        const root = yield* exampleRepo(
          fakeRepo([fakeMutant("the value is one", { title: "expect 1" })]),
        );
        yield* fs.writeFileString(
          `${root}/catchwire.toml`,
          fakeConfig([`--watch=${root}/checks/value.txt`, `--seen=${seen}`]),
        );
        const result = yield* catchwireIn({ cwd: root, env: { TMPDIR: yield* scratchDirectory } }, [
          "run",
        ]);
        expect(result).toMatchObject({ code: 0, stderr: "" });
        expect(yield* jsonLines(seen)).toStrictEqual(["1\n", "1\n"]);
      }),
    );

    it.effect("refuses a [copy] open command that prints no path or the working tree's own", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        for (const open of ["true", "pwd"]) {
          const seen = `${yield* scratchDirectory}/seen`;
          const root = yield* exampleRepo(
            fakeRepo([fakeMutant("the value is one", { title: "expect 1" })]),
          );
          yield* fs.writeFileString(
            `${root}/catchwire.toml`,
            fakeConfig(
              [`--watch=${root}/checks/value.txt`, `--seen=${seen}`],
              `\n[copy]\nopen = ["${open}"]\nclose = ["true"]\n`,
            ),
          );
          const tmp = yield* scratchDirectory;
          const result = yield* catchwireIn({ cwd: root, env: { TMPDIR: tmp } }, ["run"]);
          expect(result).toMatchObject({
            code: 2,
            stdout: "",
            stderr:
              open === "true"
                ? "catchwire: the [copy] open command true printed no path\n"
                : "catchwire: the [copy] open command pwd printed the path of the working tree, not of a copy\n",
          });
          expect(yield* jsonLines(seen)).toStrictEqual([]);
          expect(yield* leftovers(tmp)).toStrictEqual([]);
        }
      }),
    );

    live("on SIGINT mid-mutant, stops the harness, removes the copy, and exits 130", () =>
      Effect.gen(function* () {
        const pids = `${yield* scratchDirectory}/pids`;
        const root = yield* exampleRepo(hangingRepo(pids));
        const tmp = yield* scratchDirectory;
        const before = yield* snapshot(root);
        const handle = yield* startCatchwire({ cwd: root, env: { TMPDIR: tmp } }, ["run"]);
        const started = yield* waitForPids(pids, 2);
        expect(yield* leftovers(tmp)).toHaveLength(2);
        yield* handle.kill({ killSignal: "SIGINT" });
        expect((yield* outputOf(handle)).code).toBe(130);
        expect(yield* leftovers(tmp)).toStrictEqual([]);
        expect(yield* running(started)).toStrictEqual([]);
        expect(yield* snapshot(root)).toStrictEqual(before);
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    );

    live("on SIGINT while a harness has not shaken hands yet, stops that harness too", () =>
      Effect.gen(function* () {
        const pids = `${yield* scratchDirectory}/pids`;
        const tmp = yield* scratchDirectory;
        const root = yield* exampleRepo(
          fakeRepo(
            [fakeMutant("the value is one", { title: "expect 1" })],
            fakeConfig(["--silent", "--deaf", `--pid-file=${pids}`]),
          ),
        );
        const handle = yield* startCatchwire({ cwd: root, env: { TMPDIR: tmp } }, ["run"]);
        const started = yield* waitForPids(pids, 1);
        yield* handle.kill({ killSignal: "SIGINT" });
        expect((yield* outputOf(handle)).code).toBe(130);
        expect(yield* running(started)).toStrictEqual([]);
        expect(yield* leftovers(tmp)).toStrictEqual([]);
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    );

    live("leaves alone the copy of a run that is still going", () =>
      Effect.gen(function* () {
        const pids = `${yield* scratchDirectory}/pids`;
        const tmp = yield* scratchDirectory;
        const handle = yield* startCatchwire(
          { cwd: yield* exampleRepo(hangingRepo(pids)), env: { TMPDIR: tmp } },
          ["run"],
        );
        yield* waitForPids(pids, 2);
        const going = yield* leftovers(tmp);
        expect(going).toHaveLength(2);
        const other = yield* exampleRepo(
          fakeRepo([fakeMutant("the value is one", { title: "expect 1" })]),
        );
        const next = yield* catchwireIn({ cwd: other, env: { TMPDIR: tmp } }, ["run"]);
        expect(next).toMatchObject({ code: 0, stderr: "" });
        expect(yield* leftovers(tmp)).toStrictEqual(going);
        yield* handle.kill({ killSignal: "SIGINT" });
        expect((yield* outputOf(handle)).code).toBe(130);
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    );

    live("removes the copy a killed run left behind on the next run", () =>
      Effect.gen(function* () {
        const pids = `${yield* scratchDirectory}/pids`;
        const root = yield* exampleRepo(hangingRepo(pids));
        const tmp = yield* scratchDirectory;
        const handle = yield* startCatchwire({ cwd: root, env: { TMPDIR: tmp } }, ["run"]);
        const started = yield* waitForPids(pids, 2);
        yield* handle.kill({ killSignal: "SIGKILL" });
        const left = yield* leftovers(tmp);
        expect(left).toHaveLength(2);
        yield* kill(yield* running(started));
        const fs = yield* FileSystem.FileSystem;
        yield* fs.writeFileString(
          `${root}/mutants/fake.toml`,
          fakeMutant("the value is one", { title: "expect 1" }),
        );
        const next = yield* catchwireIn({ cwd: root, env: { TMPDIR: tmp } }, ["run"]);
        expect(next).toMatchObject({ code: 0, stderr: "" });
        expect(yield* leftovers(tmp)).toStrictEqual([]);
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    );

    live("opens and closes the copy with the [copy] commands, stale copies included", () =>
      Effect.gen(function* () {
        const copies = yield* scratchDirectory;
        const pids = `${yield* scratchDirectory}/pids`;
        const copy = `
[copy]
open = ["sh", "-c", "cp -R . \\"$0/{name}\\" && echo \\"$0/{name}\\"", "${copies}"]
close = ["rm", "-rf", "${copies}/{name}"]
`;
        const root = yield* exampleRepo(hangingRepo(pids, copy));
        const tmp = yield* scratchDirectory;
        const fs = yield* FileSystem.FileSystem;
        const handle = yield* startCatchwire({ cwd: root, env: { TMPDIR: tmp } }, ["run"]);
        const started = yield* waitForPids(pids, 2);
        expect(yield* fs.readDirectory(copies)).toStrictEqual([`catchwire-${handle.pid}-1`]);
        expect(yield* leftovers(tmp)).toStrictEqual([
          `catchwire-copies/catchwire-${handle.pid}-1.json`,
        ]);
        yield* handle.kill({ killSignal: "SIGKILL" });
        yield* kill(yield* running(started));
        yield* fs.writeFileString(
          `${root}/mutants/fake.toml`,
          fakeMutant("the value is one", { title: "expect 1" }),
        );
        const next = yield* catchwireIn({ cwd: root, env: { TMPDIR: tmp } }, ["run"]);
        expect(next).toMatchObject({ code: 0, stderr: "" });
        expect(yield* fs.readDirectory(copies)).toStrictEqual([]);
        expect(yield* leftovers(tmp)).toStrictEqual([]);
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    );

    it.effect(
      "keeps the ledger entry of a copy it could not close, and closes it on the next run",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const copies = yield* scratchDirectory;
          const calls = `${yield* scratchDirectory}/calls`;
          const copy = `
[copy]
open = ["sh", "-c", "cp -R . \\"$0/{name}\\" && echo \\"$0/{name}\\"", "${copies}"]
close = ["sh", "-c", "echo >> \\"$0\\"; if [ $(wc -l < \\"$0\\") -le 2 ]; then echo busy >&2; exit 1; fi; rm -rf \\"$1\\"", "${calls}", "${copies}/{name}"]
`;
          const root = yield* exampleRepo(
            fakeRepo([fakeMutant("the value is one", { title: "expect 1" })], fakeConfig([], copy)),
          );
          const tmp = yield* scratchDirectory;
          const failed =
            /^catchwire: could not close the copy catchwire-\d+-1 with sh -c .*: busy\n$/u;
          const own = yield* catchwireIn({ cwd: root, env: { TMPDIR: tmp } }, ["run"]);
          expect(own.code).toBe(2);
          expect(own.stderr).toMatch(failed);
          expect(yield* fs.readDirectory(copies)).toHaveLength(1);
          expect(yield* leftovers(tmp)).toHaveLength(1);
          const stale = yield* catchwireIn({ cwd: root, env: { TMPDIR: tmp } }, ["run"]);
          expect(stale.code).toBe(0);
          expect(stale.stderr).toMatch(failed);
          expect(yield* fs.readDirectory(copies)).toHaveLength(1);
          expect(yield* leftovers(tmp)).toHaveLength(1);
          const next = yield* catchwireIn({ cwd: root, env: { TMPDIR: tmp } }, ["run"]);
          expect(next).toMatchObject({ code: 0, stderr: "" });
          expect(yield* fs.readDirectory(copies)).toStrictEqual([]);
          expect(yield* leftovers(tmp)).toStrictEqual([]);
        }),
    );

    live("closes a copy a killed run left behind once, when two runs start together", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const pids = `${yield* scratchDirectory}/pids`;
        const closes = `${yield* scratchDirectory}/closes`;
        const copies = yield* scratchDirectory;
        const copy = `
[copy]
open = ["sh", "-c", "cp -R . \\"$0/{name}\\" && echo \\"$0/{name}\\"", "${copies}"]
close = ["sh", "-c", "echo \\"$1\\" >> \\"$0\\"; sleep 1; rm -rf \\"$1\\"", "${closes}", "${copies}/{name}"]
`;
        const tmp = yield* scratchDirectory;
        const handle = yield* startCatchwire(
          { cwd: yield* exampleRepo(hangingRepo(pids, copy)), env: { TMPDIR: tmp } },
          ["run"],
        );
        const started = yield* waitForPids(pids, 2);
        yield* handle.kill({ killSignal: "SIGKILL" });
        yield* kill(yield* running(started));
        const repo = fakeRepo([fakeMutant("the value is one", { title: "expect 1" })]);
        const runs = yield* Effect.forEach(
          [repo, repo],
          (tree) =>
            Effect.flatMap(exampleRepo(tree), (root) =>
              catchwireIn({ cwd: root, env: { TMPDIR: tmp } }, ["run"]),
            ),
          { concurrency: 2 },
        );
        expect(runs).toMatchObject([
          { code: 0, stderr: "" },
          { code: 0, stderr: "" },
        ]);
        expect((yield* fs.readFileString(closes)).trim().split("\n")).toHaveLength(1);
        expect(yield* fs.readDirectory(copies)).toStrictEqual([]);
        expect(yield* leftovers(tmp)).toStrictEqual([]);
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    );

    it.effect("runs uncommitted changes and says so in the summary", () =>
      Effect.gen(function* () {
        const root = yield* exampleRepo(
          fakeRepo([
            fakeMutant("the value is three", { title: "expect 3", find: "3", replace: "4" }),
          ]),
        );
        yield* shell(root, "git", "init", "--quiet");
        yield* shell(root, "git", "add", "--all");
        yield* shell(
          root,
          "git",
          "-c",
          "user.name=a",
          "-c",
          "user.email=a@b",
          "commit",
          "-qm",
          "c",
        );
        const fs = yield* FileSystem.FileSystem;
        yield* fs.writeFileString(`${root}/checks/value.txt`, "3\n");
        const result = yield* catchwireIn({ cwd: root, env: { TMPDIR: yield* scratchDirectory } }, [
          "run",
        ]);
        expect({ ...result, stdout: timeless(result.stdout) }).toMatchObject({
          code: 0,
          stdout:
            'mutants/fake.toml:2: "the value is three": caught (assertion)\n1 mutant tested in Xs: 1 caught; the working tree has uncommitted changes, and the run included them\n',
        });
      }),
    );
  });
});
