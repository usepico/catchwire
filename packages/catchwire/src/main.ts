#!/usr/bin/env bun
import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Effect from "effect/Effect";
import { catchwire } from "./catchwire.ts";
import { teardown } from "./exit-code.ts";

BunRuntime.runMain(catchwire.pipe(Effect.provide(BunServices.layer)), {
  disableErrorReporting: true,
  teardown,
});
