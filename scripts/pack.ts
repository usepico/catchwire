import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const bins = {
  catchwire: "packages/catchwire/src/main.ts",
  "catchwire-command": "packages/harness-command/src/main.ts",
};

const staging = "dist/package";

const sourceManifest = "packages/catchwire/package.json";

const Fields = {
  name: Schema.String,
  version: Schema.String,
  description: Schema.String,
  license: Schema.String,
  type: Schema.String,
};

const SourceManifest = Schema.fromJsonString(Schema.Struct(Fields));

const PackedManifest = Schema.fromJsonString(
  Schema.Struct({ ...Fields, bin: Schema.Record(Schema.String, Schema.String) }),
);

class PackFailed extends Schema.TaggedError<PackFailed, { readonly brand: unique symbol }>()(
  "PackFailed",
  { message: Schema.String },
) {}

const step = (args: ReadonlyArray<string>, cwd?: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const code = yield* spawner.exitCode(
      ChildProcess.make("bun", args, { cwd, stdout: "inherit", stderr: "inherit" }),
    );
    if (code !== 0)
      return yield* new PackFailed({ message: `bun ${args.join(" ")} exited with code ${code}` });
  });

const pack = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const source = yield* Effect.flatMap(
    fs.readFileString(sourceManifest),
    Schema.decodeUnknownEffect(SourceManifest),
  ).pipe(
    Effect.mapError((error) => new PackFailed({ message: `${sourceManifest}: ${error.message}` })),
  );
  yield* fs.remove(staging, { recursive: true, force: true });
  yield* fs.makeDirectory(`${staging}/bin`, { recursive: true });
  for (const [bin, entry] of Object.entries(bins))
    yield* step(["build", entry, "--target", "bun", "--outfile", `${staging}/bin/${bin}.js`]);
  const manifest = {
    name: source.name,
    version: source.version,
    description: source.description,
    license: source.license,
    type: source.type,
    bin: Object.fromEntries(Object.keys(bins).map((bin) => [bin, `bin/${bin}.js`])),
  };
  yield* fs.writeFileString(
    `${staging}/package.json`,
    yield* Schema.encodeEffect(PackedManifest)(manifest),
  );
  for (const file of ["README.md", "LICENSE"]) yield* fs.copyFile(file, `${staging}/${file}`);
  yield* step(["pm", "pack", "--destination", ".."], staging);
});

if (import.meta.main)
  BunRuntime.runMain(
    pack.pipe(
      Effect.tapError((error) => Console.error(`pack: ${error.message}`)),
      Effect.provide(BunServices.layer),
    ),
    { disableErrorReporting: true },
  );
