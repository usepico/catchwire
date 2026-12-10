import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";

export type Tree = Readonly<Record<string, string | Uint8Array | { readonly symlink: string }>>;

export const config = `catalogs = ["mutants/*.toml"]

[harness.vitest]
tests = ["**/*.test.ts"]
command = ["bunx", "catchwire-vitest"]
`;

export const addMutant = `[[mutant]]
id = "add returns the sum"
file = "src/add.ts"
find = "a + b"
replace = "a - b"
catcher = { test = "src/add.test.ts", title = "adds" }
`;

export const addRepo: Tree = {
  "catchwire.toml": config,
  "src/add.ts": "export const add = (a: number, b: number) => a + b;\n",
  "src/add.test.ts": 'test("adds", () => expect(add(1, 2)).toBe(3));\n',
  "mutants/add.toml": addMutant,
};

export const exampleRepo = (tree: Tree) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "catchwire-example-" });
    for (const [file, content] of Object.entries(tree)) {
      yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true });
      yield* typeof content === "string"
        ? fs.writeFileString(path.join(root, file), content)
        : content instanceof Uint8Array
          ? fs.writeFile(path.join(root, file), content)
          : fs.symlink(content.symlink, path.join(root, file));
    }
    return root;
  });

const main = `${import.meta.dirname}/../src/main.ts`;

const text = <E>(stream: Stream.Stream<Uint8Array, E>) =>
  Stream.mkString(Stream.decodeText(stream));

export const catchwire = (cwd: string, ...args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(ChildProcess.make("bun", [main, ...args], { cwd }));
    const [stdout, stderr] = yield* Effect.all([text(handle.stdout), text(handle.stderr)], {
      concurrency: 2,
    });
    return { code: Number(yield* handle.exitCode), stdout, stderr };
  }).pipe(Effect.scoped);

export const checked = (tree: Tree) =>
  Effect.flatMap(exampleRepo(tree), (root) => catchwire(root, "check"));
