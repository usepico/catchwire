import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { catchwireIn, exampleRepo, type Tree } from "./example-repo.ts";

// A harness that speaks the protocol and decides each status from the catcher's title:
// "expect <text>" passes while the catcher's test file holds <text> and fails otherwise;
// "<file> contains <text>" passes while <file> contains <text> and fails otherwise; "asserts"
// passes while every line of the catcher's test that reads "<file> contains <text>" holds;
// "absent" and "skipped" report not-found and skipped; "crash", "hang", "garble" and
// "wrong id" misbehave only while a mutant is applied, and pass on the unmutated source;
// "vanish" reports not-found while a mutant is applied; "extra line" fails and then writes a
// line no request asked for. --chatty writes a line every 30 ms once its stdin closes.
// --detach starts the process of "hang" in a process group of its own. --stubborn ignores SIGTERM.
// --watch=<file> and --seen=<log> append the content of <file> to <log> at each request.
// --cwds=<log> appends the harness's working directory to <log> when it starts.
// A title "after <ms>ms: <title>" waits <ms> milliseconds, then answers as <title> does.
// With --meet=<dir>, a title "meet <n>: <title>" leaves a mark in <dir> and waits until <n> requests
// of its kind, baseline or mutant, have left one, then answers as <title> does; after 5 seconds it
// exits with code 1. Only <n> requests in flight at once get past it.
// A request without a title stands for a type checker: each "<file>:<line>" line of diagnostics.txt
// is a diagnostic, reported with a reason of "diagnostic"; with none, the request passes.
export const fakeHarness = `
const { appendFileSync, readdirSync, readFileSync, writeFileSync } = require("node:fs");
const { spawn } = require("node:child_process");
const flags = process.argv.slice(2);
const flagValue = (name) => flags.find((flag) => flag.startsWith(name + "="))?.slice(name.length + 1);
const pidFile = flagValue("--pid-file");
const requestFile = flagValue("--requests");
const watched = flagValue("--watch");
const seen = flagValue("--seen");
const cwds = flagValue("--cwds");
const meetings = flagValue("--meet");
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const meet = (count, kind, id) => {
  writeFileSync(meetings + "/" + kind + "-" + process.pid + "-" + id, "");
  const marks = () => readdirSync(meetings).filter((mark) => mark.startsWith(kind + "-")).length;
  for (let waited = 0; marks() < count; waited += 20) {
    if (waited > 5000) {
      process.stderr.write("met nobody\\n");
      process.exit(1);
    }
    sleep(20);
  }
};
if (cwds) appendFileSync(cwds, process.cwd() + "\\n");
const record = (pid) => pidFile && appendFileSync(pidFile, pid + "\\n");
record(process.pid);
if (flags.includes("--exit-at-start")) {
  process.stderr.write("cannot start: no runtime\\n");
  process.exit(3);
}
// A silent, deaf or stubborn harness exits on its own, so a run that fails to stop it leaves no
// process for long.
if (["--silent", "--deaf", "--stubborn"].some((flag) => flags.includes(flag)))
  setTimeout(() => process.exit(0), 20000);
if (flags.includes("--stubborn")) process.on("SIGTERM", () => {});
if (flags.includes("--garbled-handshake")) console.log("hello");
else if (!flags.includes("--silent")) console.log(JSON.stringify({ catchwire: flags.includes("--version-2") ? 2 : 1 }));
const handle = (line) => {
  if (requestFile) appendFileSync(requestFile, line + "\\n");
  if (watched && seen) appendFileSync(seen, JSON.stringify(readFileSync(watched, "utf8")) + "\\n");
  const { id, run } = JSON.parse(line);
  const mutated = run.changed.length > 0;
  const reply = (status, extra = {}) => console.log(JSON.stringify({ id, status, ms: 1, note: "ignored", ...extra }));
  const delayed = /^after (\\d+)ms: (.*)$/s.exec(run.title ?? "");
  if (delayed) sleep(Number(delayed[1]));
  const meeting = /^meet (\\d+): (.*)$/s.exec(delayed ? delayed[2] : (run.title ?? ""));
  if (meeting) meet(Number(meeting[1]), mutated ? "mutant" : "baseline", id);
  const title = meeting ? meeting[2] : delayed ? delayed[2] : run.title;
  if (title === undefined) {
    const diagnostics = readFileSync("diagnostics.txt", "utf8")
      .split("\\n")
      .map((line) => /^(.+):(\\d+)$/.exec(line))
      .filter((match) => match !== null)
      .map(([, file, line]) => ({ file, line: Number(line), column: 1, message: "error FAKE1: declared" }));
    return diagnostics.length === 0
      ? reply("passed")
      : reply("failed", { reason: "diagnostic", diagnostics });
  }
  if (mutated && title === "crash") {
    process.stderr.write("first line\\nboom\\n");
    process.exit(1);
  }
  if (mutated && title === "hang")
    return record(spawn("sleep", ["30"], { stdio: "ignore", detached: flags.includes("--detach") }).pid);
  if (mutated && title === "garble") return console.log("not json");
  if (mutated && title === "wrong id") return reply("passed", { id: id + 1 });
  if (mutated && title === "vanish") return reply("not-found");
  if (mutated && title === "extra line") {
    reply("failed", { reason: "assertion" });
    return console.log("not json");
  }
  if (title === "absent") return reply("not-found");
  if (title === "skipped") return reply("skipped");
  const failing = /^(mutated )?fails with (.*)$/s.exec(title);
  if (failing && (mutated || !failing[1])) return reply("failed", { reason: "thrown", error: JSON.parse(failing[2]) });
  const contains = /^(\\S+) contains (.+)$/s.exec(title);
  if (contains) {
    const holds = readFileSync(contains[1], "utf8").includes(contains[2]);
    return holds ? reply("passed") : reply("failed", { reason: "assertion" });
  }
  if (title === "asserts") {
    const holds = readFileSync(run.test, "utf8")
      .split("\\n")
      .map((line) => /^(\\S+) contains (.+)$/.exec(line))
      .every((assertion) => !assertion || readFileSync(assertion[1], "utf8").includes(assertion[2]));
    return holds ? reply("passed") : reply("failed", { reason: "assertion" });
  }
  if (title.startsWith("expect ")) {
    const holds = readFileSync(run.test, "utf8").trim() === title.slice("expect ".length);
    return holds ? reply("passed") : reply("failed", { reason: "assertion" });
  }
  reply("passed");
};
let buffered = "";
process.stdin.on("data", (chunk) => {
  buffered += chunk;
  for (let at = buffered.indexOf("\\n"); at !== -1; at = buffered.indexOf("\\n")) {
    handle(buffered.slice(0, at));
    buffered = buffered.slice(at + 1);
  }
});
if (flags.includes("--chatty"))
  process.stdin.on("end", () => {
    setInterval(() => console.log("chatter"), 30);
    setTimeout(() => process.exit(0), 20000);
  });
else if (!flags.includes("--deaf")) process.stdin.on("end", () => process.exit(0));
`;

const tomlString = (text: string): string => JSON.stringify(text);

export const fakeConfig = (flags: ReadonlyArray<string> = [], extra = ""): string =>
  `catalogs = ["mutants/*.toml"]

[harness.fake]
tests = ["checks/*.txt"]
command = [${["bun", "harness.cjs", ...flags].map(tomlString).join(", ")}]
${extra}`;

export const fakeMutant = (
  id: string,
  {
    title,
    find = "1",
    replace = "2",
    test = "checks/value.txt",
  }: { title: string; find?: string; replace?: string; test?: string },
): string => `[[mutant]]
id = ${tomlString(id)}
file = ${tomlString(test)}
find = ${tomlString(find)}
replace = ${tomlString(replace)}
catcher = { test = ${tomlString(test)}, title = ${tomlString(title)} }
`;

export const fakeRepo = (mutants: ReadonlyArray<string>, config = fakeConfig()): Tree => ({
  "catchwire.toml": config,
  "harness.cjs": fakeHarness,
  "checks/value.txt": "1\n",
  "mutants/fake.toml": mutants.join("\n"),
});

export const scratchDirectory = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "catchwire-tmp-" }));
});

// Each run gets its own TMPDIR, so a test sees only the copies and the ledger of its own runs.
export const runIn = (tree: Tree, args: ReadonlyArray<string> = []) =>
  Effect.gen(function* () {
    const root = yield* exampleRepo(tree);
    const tmp = yield* scratchDirectory;
    const result = yield* catchwireIn({ cwd: root, env: { TMPDIR: tmp } }, ["run", ...args]);
    return { ...result, root, tmp };
  });

export const copyDirectoryIn = (tmp: string) => `${tmp}/catchwire-${process.getuid?.()}`;

export const leftovers = (tmp: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const own = copyDirectoryIn(tmp);
    const others = (yield* fs.readDirectory(tmp)).filter((name) => name !== path.basename(own));
    const inside = yield* fs.readDirectory(own).pipe(Effect.orElseSucceed(() => []));
    return [...others, ...inside].toSorted((a, b) => a.localeCompare(b));
  });

export const running = (pids: ReadonlyArray<number>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const alive: number[] = [];
    for (const pid of pids) {
      const handle = yield* spawner.spawn(ChildProcess.make("ps", ["-p", String(pid)]));
      yield* Stream.runDrain(handle.stdout);
      if (Number(yield* handle.exitCode) === 0) alive.push(pid);
    }
    return alive;
  }).pipe(Effect.scoped);

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

export const jsonLines = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => ""));
    return yield* Effect.forEach(
      text.split("\n").filter((line) => line !== ""),
      (line) => decodeJson(line),
    );
  });

export const pidsIn = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => ""));
    return text
      .split("\n")
      .filter((line) => line !== "")
      .map(Number);
  });
