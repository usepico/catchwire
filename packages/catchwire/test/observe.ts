import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";
import { pidsIn } from "./fake-harness.ts";

export const timeless = (stdout: string): string =>
  stdout.replace(/ tested in [\dm. ]+s/u, " tested in Xs");

export const snapshot = (root: string) =>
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

export const shell = (cwd: string, ...argv: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const [command = "", ...args] = argv;
    const handle = yield* spawner.spawn(ChildProcess.make(command, args, { cwd }));
    const stdout = yield* Stream.mkString(Stream.decodeText(handle.stdout));
    yield* handle.exitCode;
    return stdout;
  }).pipe(Effect.scoped);

export const commitAll = (root: string) =>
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

export const kill = (pids: ReadonlyArray<number>) => shell(".", "kill", "-9", ...pids.map(String));

export const waitForPids = (file: string, count: number) =>
  Effect.gen(function* () {
    for (let tries = 0; tries < 200; tries++) {
      const pids = yield* pidsIn(file);
      if (pids.length >= count) return pids;
      yield* Effect.sleep(Duration.millis(50));
    }
    return yield* Effect.die(`${file} never held ${count} pids`);
  });
