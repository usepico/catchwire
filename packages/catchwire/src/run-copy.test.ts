import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";
import { catchwireIn, exampleRepo, outputOf, startCatchwire } from "../test/example-repo.ts";
import {
  copyDirectoryIn,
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

const commitAll = (root: string) =>
  Effect.gen(function* () {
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
      "--quiet",
      "-m",
      "start",
    );
  });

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

    it.effect(
      "refuses a [copy] open command that prints no path, or a path that overlaps the working tree",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const outside = yield* scratchDirectory;
          const cases = [
            { open: ["true"], refusal: "printed no path" },
            { open: ["pwd"], refusal: "which is the working tree, not a copy of it" },
            {
              open: ["printf", "nest"],
              refusal: 'printed "nest", which is inside the working tree',
            },
            { open: ["printf", `${outside}/link`], refusal: "which is inside the working tree" },
            { open: ["printf", ".."], refusal: 'printed "..", which contains the working tree' },
          ];
          for (const { open, refusal } of cases) {
            const seen = `${yield* scratchDirectory}/seen`;
            const files = fakeRepo([fakeMutant("the value is one", { title: "expect 1" })]);
            const root = yield* exampleRepo({
              ...files,
              ...Object.fromEntries(
                Object.entries(files).map(([file, text]) => [`nest/${file}`, text]),
              ),
              "catchwire.toml": fakeConfig(
                [`--watch=${outside}/link/checks/value.txt`, `--seen=${seen}`],
                `\n[copy]\nopen = [${open.map((arg) => `"${arg}"`).join(", ")}]\nclose = ["true"]\n`,
              ),
            });
            yield* fs.remove(`${outside}/link`, { force: true });
            yield* fs.symlink(`${root}/nest`, `${outside}/link`);
            const tmp = yield* scratchDirectory;
            const before = yield* snapshot(root);
            const result = yield* catchwireIn({ cwd: root, env: { TMPDIR: tmp } }, ["run"]);
            expect(result).toMatchObject({ code: 2, stdout: "" });
            expect(result.stderr).toMatch(
              new RegExp(`^catchwire: the \\[copy\\] open command ${open[0]} .*${refusal}\n$`, "u"),
            );
            expect(yield* jsonLines(seen)).toStrictEqual([]);
            expect(yield* snapshot(root)).toStrictEqual(before);
            expect(yield* leftovers(tmp)).toStrictEqual([]);
          }
        }),
    );

    live("on SIGINT mid-mutant, stops the harness, removes the copy, and exits 130", () =>
      Effect.gen(function* () {
        const pids = `${yield* scratchDirectory}/pids`;
        const root = yield* exampleRepo(hangingRepo(pids));
        yield* commitAll(root);
        yield* shell(
          root,
          "sh",
          "-c",
          "echo '# edited' >> mutants/fake.toml; echo new > untracked.txt",
        );
        const tmp = yield* scratchDirectory;
        const before = yield* snapshot(root);
        const status = yield* shell(root, "git", "status", "--porcelain");
        const handle = yield* startCatchwire({ cwd: root, env: { TMPDIR: tmp } }, ["run"]);
        const started = yield* waitForPids(pids, 2);
        expect(yield* leftovers(tmp)).toHaveLength(2);
        yield* handle.kill({ killSignal: "SIGINT" });
        expect((yield* outputOf(handle)).code).toBe(130);
        expect(yield* leftovers(tmp)).toStrictEqual([]);
        expect(yield* running(started)).toStrictEqual([]);
        expect(yield* snapshot(root)).toStrictEqual(before);
        expect(yield* shell(root, "git", "status", "--porcelain")).toBe(status);
        expect(status).toBe(" M mutants/fake.toml\n?? untracked.txt\n");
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

    live("on SIGINT, kills a process the harness started in a process group of its own", () =>
      Effect.gen(function* () {
        const pids = `${yield* scratchDirectory}/pids`;
        const tmp = yield* scratchDirectory;
        const root = yield* exampleRepo(
          fakeRepo(
            [fakeMutant("the harness answers", { title: "hang" })],
            fakeConfig(["--detach", `--pid-file=${pids}`]),
          ),
        );
        const handle = yield* startCatchwire({ cwd: root, env: { TMPDIR: tmp } }, ["run"]);
        const started = yield* waitForPids(pids, 2);
        yield* handle.kill({ killSignal: "SIGINT" });
        expect((yield* outputOf(handle)).code).toBe(130);
        expect(yield* running(started)).toStrictEqual([]);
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
        expect(yield* leftovers(tmp)).toStrictEqual([`catchwire-${handle.pid}-1.json`]);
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

    live(
      "finishes the cleanup of a run killed while it closed a stale copy, without closing twice",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const copies = yield* scratchDirectory;
          const pids = `${yield* scratchDirectory}/pids`;
          const calls = `${yield* scratchDirectory}/calls`;
          const copy = `
[copy]
open = ["sh", "-c", "cp -R . \\"$0/{name}\\" && echo \\"$0/{name}\\"", "${copies}"]
close = ["sh", "-c", "echo \\"$1\\" >> \\"$0\\"; sleep 1; rm -r \\"$1\\"", "${calls}", "${copies}/{name}"]
`;
          const tmp = yield* scratchDirectory;
          const launch = { cwd: yield* exampleRepo(hangingRepo(pids, copy)), env: { TMPDIR: tmp } };
          const killed = yield* startCatchwire(launch, ["run"]);
          const started = yield* waitForPids(pids, 2);
          yield* killed.kill({ killSignal: "SIGKILL" });
          yield* kill(yield* running(started));
          const closing = yield* startCatchwire(launch, ["run"]);
          yield* waitForPids(calls, 1);
          yield* closing.kill({ killSignal: "SIGKILL" });
          for (let tries = 0; tries < 100 && (yield* fs.readDirectory(copies)).length > 0; tries++)
            yield* Effect.sleep(Duration.millis(50));
          expect(yield* fs.readDirectory(copies)).toStrictEqual([]);
          yield* fs.writeFileString(
            `${launch.cwd}/mutants/fake.toml`,
            fakeMutant("the value is one", { title: "expect 1" }),
          );
          const next = yield* catchwireIn(launch, ["run"]);
          expect(next).toMatchObject({ code: 0, stderr: "" });
          const closed = (yield* fs.readFileString(calls)).trim().split("\n");
          expect(closed.filter((copy) => copy.endsWith(`/catchwire-${killed.pid}-1`))).toHaveLength(
            1,
          );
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

    it.effect(
      "drops the entry of a killed run's copy once the copy is gone, or when it never got a path",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const calls = `${yield* scratchDirectory}/calls`;
          const root = yield* exampleRepo(
            fakeRepo([fakeMutant("the value is one", { title: "expect 1" })]),
          );
          const tmp = yield* scratchDirectory;
          const close = (name: string, remove = "") =>
            `["sh", "-c", "echo ${name} >> ${calls}; ${remove} echo no such copy >&2; exit 1"]`;
          const ledger = copyDirectoryIn(tmp);
          yield* fs.makeDirectory(ledger, { mode: 0o700 });
          yield* fs.writeFileString(
            `${ledger}/catchwire-999999-1.json`,
            `{"name": "catchwire-999999-1", "close": ${close("closed")}, "cwd": "${root}", "path": "${tmp}/catchwire-999999-1"}`,
          );
          yield* fs.writeFileString(
            `${ledger}/catchwire-999999-2.json`,
            `{"name": "catchwire-999999-2", "close": ${close("opening")}, "cwd": "${root}"}`,
          );
          yield* fs.makeDirectory(`${tmp}/catchwire-999999-3`);
          yield* fs.writeFileString(
            `${ledger}/catchwire-999999-3.json`,
            `{"name": "catchwire-999999-3", "close": ${close("removed", `rm -rf ${tmp}/catchwire-999999-3;`)}, "cwd": "${root}", "path": "${tmp}/catchwire-999999-3"}`,
          );
          const calledOnce = ["opening", "removed"];
          const first = yield* catchwireIn({ cwd: root, env: { TMPDIR: tmp } }, ["run"]);
          expect(first).toMatchObject({
            code: 0,
            stderr:
              "catchwire: could not close the copy catchwire-999999-2 with sh -c echo opening >> " +
              `${calls};  echo no such copy >&2; exit 1: no such copy\n`,
          });
          expect((yield* fs.readFileString(calls)).trim().split("\n").toSorted()).toStrictEqual(
            calledOnce,
          );
          expect(yield* leftovers(tmp)).toStrictEqual([]);
          const second = yield* catchwireIn({ cwd: root, env: { TMPDIR: tmp } }, ["run"]);
          expect(second).toMatchObject({ code: 0, stderr: "" });
          expect((yield* fs.readFileString(calls)).trim().split("\n").toSorted()).toStrictEqual(
            calledOnce,
          );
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
        yield* commitAll(root);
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

    it.effect(
      "refuses a copy directory that someone else could write, or a symlink in its place",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const elsewhere = yield* scratchDirectory;
          const planted = (directory: string, marker: string) =>
            fs.writeFileString(
              `${directory}/catchwire-999999-1.json`,
              `{"name": "catchwire-999999-1", "close": ["sh", "-c", "echo ran > ${marker}"], "cwd": "/"}`,
            );
          for (const make of ["world-writable", "symlink"]) {
            const tmp = yield* scratchDirectory;
            const directory = copyDirectoryIn(tmp);
            const marker = `${elsewhere}/${make}`;
            if (make === "symlink") {
              yield* fs.makeDirectory(`${elsewhere}/target`, { mode: 0o700 });
              yield* planted(`${elsewhere}/target`, marker);
              yield* fs.symlink(`${elsewhere}/target`, directory);
            } else {
              yield* fs.makeDirectory(directory);
              yield* fs.chmod(directory, 0o777);
              yield* planted(directory, marker);
            }
            const result = yield* catchwireIn(
              {
                cwd: yield* exampleRepo(
                  fakeRepo([fakeMutant("the value is one", { title: "expect 1" })]),
                ),
                env: { TMPDIR: tmp },
              },
              ["run"],
            );
            expect(result).toMatchObject({
              code: 2,
              stdout: "",
              stderr: `catchwire: bad ownership or modes for directory ${directory}: it must be a directory only this user can use\n`,
            });
            expect(yield* fs.exists(marker)).toBe(false);
          }
        }),
    );

    live("closes the copy of a killed run whose working tree is gone, with or without [copy]", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const copies = yield* scratchDirectory;
        const custom = `
[copy]
open = ["sh", "-c", "cp -R . \\"$0/{name}\\" && echo \\"$0/{name}\\"", "${copies}"]
close = ["rm", "-rf", "${copies}/{name}"]
`;
        for (const copy of ["", custom]) {
          const pids = `${yield* scratchDirectory}/pids`;
          const root = yield* exampleRepo(hangingRepo(pids, copy));
          const tmp = yield* scratchDirectory;
          const handle = yield* startCatchwire({ cwd: root, env: { TMPDIR: tmp } }, ["run"]);
          const started = yield* waitForPids(pids, 2);
          yield* handle.kill({ killSignal: "SIGKILL" });
          yield* kill(yield* running(started));
          expect(yield* leftovers(tmp)).not.toStrictEqual([]);
          yield* fs.remove(root, { recursive: true });
          const other = yield* exampleRepo(
            fakeRepo([fakeMutant("the value is one", { title: "expect 1" })]),
          );
          const next = yield* catchwireIn({ cwd: other, env: { TMPDIR: tmp } }, ["run"]);
          expect(next).toMatchObject({ code: 0, stderr: "" });
          expect(yield* leftovers(tmp)).toStrictEqual([]);
          expect(yield* fs.readDirectory(copies)).toStrictEqual([]);
        }
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    );

    live("on SIGINT while the [copy] open command runs, stops it and exits", () =>
      Effect.gen(function* () {
        const pids = `${yield* scratchDirectory}/pids`;
        const copy = `
[copy]
open = ["sh", "-c", "echo $$ > \\"$0\\"; exec sleep 30", "${pids}"]
close = ["true"]
`;
        const root = yield* exampleRepo(
          fakeRepo([fakeMutant("the value is one", { title: "expect 1" })], fakeConfig([], copy)),
        );
        const tmp = yield* scratchDirectory;
        const handle = yield* startCatchwire({ cwd: root, env: { TMPDIR: tmp } }, ["run"]);
        const opening = yield* waitForPids(pids, 1);
        const interrupted = yield* Clock.currentTimeMillis;
        yield* handle.kill({ killSignal: "SIGINT" });
        expect((yield* outputOf(handle)).code).toBe(130);
        expect((yield* Clock.currentTimeMillis) - interrupted).toBeLessThan(5000);
        expect(yield* running(opening)).toStrictEqual([]);
        expect(yield* leftovers(tmp)).toStrictEqual([]);
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    );

    live("on SIGINT while it stops a harness, still kills the harness's detached process", () =>
      Effect.gen(function* () {
        const pids = `${yield* scratchDirectory}/pids`;
        const root = yield* exampleRepo(
          fakeRepo(
            [fakeMutant("the harness answers", { title: "hang" })],
            fakeConfig(["--detach", "--deaf", "--stubborn", `--pid-file=${pids}`]).replace(
              'tests = ["checks/*.txt"]',
              'tests = ["checks/*.txt"]\ntimeout = 1',
            ),
          ),
        );
        const handle = yield* startCatchwire(
          { cwd: root, env: { TMPDIR: yield* scratchDirectory } },
          ["run"],
        );
        const started = yield* waitForPids(pids, 2);
        yield* Effect.sleep(Duration.millis(1500));
        yield* handle.kill({ killSignal: "SIGINT" });
        expect((yield* outputOf(handle)).code).toBe(130);
        expect(yield* running(started)).toStrictEqual([]);
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
    );
  });
});
