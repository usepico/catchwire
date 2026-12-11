import * as PathFilter from "effect/PathFilter";
import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";
import { quoted } from "./problem.ts";

const segments = (path: string): ReadonlyArray<string> | undefined => {
  const kept: string[] = [];
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment !== "..") kept.push(segment);
    else if (kept.pop() === undefined) return undefined;
  }
  return kept;
};

const absolute = (path: string): string | undefined =>
  path.startsWith("/")
    ? `${quoted(path)} is an absolute path; write it relative to the repo root`
    : undefined;

const pathProblem = (path: string): string | undefined =>
  absolute(path) ??
  (segments(path) === undefined ? `${quoted(path)} is outside the repository` : undefined);

const globProblem = (pattern: string): string | undefined => {
  const problem = absolute(pattern);
  if (problem !== undefined) return problem;
  try {
    PathFilter.fromInput([pattern]);
    return undefined;
  } catch {
    return `${quoted(pattern)} has a ".." segment or an escaped "/"; write it relative to the repo root`;
  }
};

export const RepoGlob = Schema.NonEmptyString.check(Schema.makeFilter(globProblem));

export const RepoPath = Schema.NonEmptyString.check(Schema.makeFilter(pathProblem)).pipe(
  Schema.decodeTo(Schema.String.pipe(Schema.brand("RepoPath")), {
    decode: SchemaGetter.transform((path: string) => (segments(path) ?? []).join("/") || "."),
    encode: SchemaGetter.passthrough(),
  }),
);

export type RepoPath = typeof RepoPath.Type;
