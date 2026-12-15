import * as Effect from "effect/Effect";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";
import { catchwireIn, exampleRepo, type Tree, writeTree } from "./example-repo.ts";
import { scratchDirectory } from "./fake-harness.ts";

const identity = [
  "-c",
  "user.name=Example",
  "-c",
  "user.email=example@example.com",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "init.defaultBranch=main",
];

export const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(ChildProcess.make("git", [...identity, ...args], { cwd }));
    const [stdout, stderr] = yield* Effect.all(
      [
        Stream.mkString(Stream.decodeText(handle.stdout)),
        Stream.mkString(Stream.decodeText(handle.stderr)),
      ],
      { concurrency: 2 },
    );
    const code = Number(yield* handle.exitCode);
    if (code !== 0) return yield* Effect.die(`git ${args.join(" ")} exited ${code}: ${stderr}`);
    return stdout;
  }).pipe(Effect.scoped);

export const branchedRepo = (base: Tree) =>
  Effect.gen(function* () {
    const root = yield* exampleRepo(base);
    yield* git(root, "init", "-q");
    yield* git(root, "add", "-A");
    yield* git(root, "commit", "-qm", "base");
    yield* git(root, "checkout", "-qb", "feature");
    return root;
  });

export const commitTree = (root: string, tree: Tree) =>
  Effect.gen(function* () {
    yield* writeTree(root, tree);
    yield* git(root, "add", "-A");
    yield* git(root, "commit", "-qm", "change");
  });

export const changedIn = (root: string, base = "main", flags: ReadonlyArray<string> = []) =>
  Effect.gen(function* () {
    const tmp = yield* scratchDirectory;
    return yield* catchwireIn({ cwd: root, env: { TMPDIR: tmp, XDG_CACHE_HOME: tmp } }, [
      "changed",
      ...flags,
      base,
    ]);
  });
