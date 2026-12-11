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

class StepFailed extends Schema.TaggedError<StepFailed, { readonly brand: unique symbol }>()(
  "StepFailed",
  {},
) {}

const step = (args: ReadonlyArray<string>, cwd?: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const code = yield* spawner.exitCode(
      ChildProcess.make("bun", args, { cwd, stdout: "inherit", stderr: "inherit" }),
    );
    if (code === 0) return;
    yield* Console.error(`pack: bun ${args.join(" ")} exited with code ${code}`);
    return yield* new StepFailed();
  });

const pack = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const source = yield* Effect.flatMap(
    fs.readFileString("packages/catchwire/package.json"),
    Schema.decodeUnknownEffect(SourceManifest),
  );
  yield* fs.remove("dist", { recursive: true, force: true });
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
  BunRuntime.runMain(pack.pipe(Effect.provide(BunServices.layer)), {
    disableErrorReporting: true,
  });
