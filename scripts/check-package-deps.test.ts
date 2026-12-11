import * as BunServices from "@effect/platform-bun/BunServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";

const script = `${import.meta.dirname}/check-package-deps.ts`;

const packagesChecked = (
  packages: Readonly<Record<string, string>>,
  sources: Readonly<Record<string, string>> = {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "catchwire-package-deps-" });
    for (const [directory, json] of Object.entries(packages)) {
      yield* fs.makeDirectory(`${root}/packages/${directory}/src`, { recursive: true });
      yield* fs.writeFileString(`${root}/packages/${directory}/package.json`, json);
    }
    for (const [file, text] of Object.entries(sources))
      yield* fs.writeFileString(`${root}/packages/${file}`, text);
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(ChildProcess.make("bun", [script], { cwd: root }));
    const stderr = yield* Stream.mkString(Stream.decodeText(handle.stderr));
    return { code: Number(yield* handle.exitCode), stderr };
  }).pipe(Effect.scoped);

const workspace = (core: Readonly<Record<string, string>>) => ({
  protocol: '{"name": "@usepico/catchwire-protocol"}',
  "harness-command":
    '{"name": "@usepico/catchwire-command", "dependencies": {"@usepico/catchwire-protocol": "workspace:*"}}',
  catchwire: JSON.stringify({ name: "@usepico/catchwire", dependencies: core }),
});

describe("check-package-deps", () => {
  it.layer(BunServices.layer)((it) => {
    it.effect("passes packages that depend on the protocol package and on outside packages", () =>
      Effect.gen(function* () {
        expect(
          yield* packagesChecked(
            workspace({ "@usepico/catchwire-protocol": "workspace:*", effect: "catalog:" }),
            {
              "catchwire/src/run.ts": [
                'import { RunReply } from "@usepico/catchwire-protocol";',
                'import * as Effect from "effect/Effect";',
                'import { plan } from "./plan.ts";',
                'export { plan } from "../src/plan.ts";',
              ].join("\n"),
            },
          ),
        ).toStrictEqual({ code: 0, stderr: "" });
      }),
    );

    it.effect("fails the core when it depends on a harness package, and names both", () =>
      Effect.gen(function* () {
        const result = yield* packagesChecked(
          workspace({ "@usepico/catchwire-command": "workspace:*" }),
        );
        expect(result.code).toBe(1);
        expect(result.stderr).toContain(
          "packages/catchwire/package.json depends on @usepico/catchwire-command;",
        );
      }),
    );

    it.effect(
      "fails the core when it imports a harness by a relative path or by a name it does not depend on",
      () =>
        Effect.gen(function* () {
          const result = yield* packagesChecked(
            workspace({ "@usepico/catchwire-protocol": "workspace:*" }),
            {
              "catchwire/src/relative.ts":
                'import "../src/../../harness-command/src/vitest-preset.ts";',
              "catchwire/src/named.ts":
                'const serve = await import("@usepico/catchwire-command/src/serve.ts");',
            },
          );
          expect(result.code).toBe(1);
          expect(result.stderr).toContain(
            "packages/catchwire/src/relative.ts imports ../src/../../harness-command/src/vitest-preset.ts, which is outside packages/catchwire;",
          );
          expect(result.stderr).toContain(
            "packages/catchwire/src/named.ts imports @usepico/catchwire-command, which packages/catchwire/package.json does not depend on;",
          );
        }),
    );
  });
});
