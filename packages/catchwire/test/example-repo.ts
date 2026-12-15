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

export const writeTree = (root: string, tree: Tree) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    for (const [file, content] of Object.entries(tree)) {
      yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true });
      yield* typeof content === "string"
        ? fs.writeFileString(path.join(root, file), content)
        : content instanceof Uint8Array
          ? fs.writeFile(path.join(root, file), content)
          : fs.symlink(content.symlink, path.join(root, file));
    }
  });

export const exampleRepo = (tree: Tree) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "catchwire-example-" });
    yield* writeTree(root, tree);
    return root;
  });

const main = `${import.meta.dirname}/../src/main.ts`;

const text = <E>(stream: Stream.Stream<Uint8Array, E>) =>
  Stream.mkString(Stream.decodeText(stream));

export interface Launch {
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly entry?: string;
}

export const startCatchwire = (
  { cwd, env = {}, entry = main }: Launch,
  args: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    return yield* spawner.spawn(
      ChildProcess.make("bun", [entry, ...args], {
        cwd,
        env,
        extendEnv: true,
        forceKillAfter: "1 second",
      }),
    );
  });

export const outputOf = (handle: ChildProcessSpawner.ChildProcessHandle) =>
  Effect.gen(function* () {
    const [stdout, stderr] = yield* Effect.all([text(handle.stdout), text(handle.stderr)], {
      concurrency: 2,
    });
    return { code: Number(yield* handle.exitCode), stdout, stderr };
  });

export const catchwireIn = (launch: Launch, args: ReadonlyArray<string>) =>
  Effect.flatMap(startCatchwire(launch, args), outputOf).pipe(Effect.scoped);

export const catchwire = (cwd: string, ...args: ReadonlyArray<string>) =>
  catchwireIn({ cwd }, args);

export const checked = (tree: Tree) =>
  Effect.flatMap(exampleRepo(tree), (root) => catchwire(root, "check"));
