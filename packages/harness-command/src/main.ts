#!/usr/bin/env bun
import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Effect from "effect/Effect";
import { harnessCommand } from "./harness-command.ts";

BunRuntime.runMain(harnessCommand.pipe(Effect.provide(BunServices.layer)), {
  disableErrorReporting: true,
});
