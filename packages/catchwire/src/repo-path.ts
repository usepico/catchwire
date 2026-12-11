import * as PathFilter from "effect/PathFilter";
import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";
import { quoted } from "./problem.ts";

export const normalizedPath = (path: string): string => {
  const rooted = path.startsWith("/");
  const kept: string[] = [];
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") continue;
    const last = kept.at(-1);
    if (segment === ".." && last !== undefined && last !== "..") kept.pop();
    else if (segment !== ".." || !rooted) kept.push(segment);
  }
  const joined = kept.join("/");
  return rooted ? `/${joined}` : joined || ".";
};

export const isOutsideRoot = (path: string): boolean =>
  path === ".." || path.startsWith("../") || path.startsWith("/");

const absolute = (path: string): string | undefined =>
  path.startsWith("/")
    ? `${quoted(path)} is an absolute path; write it relative to the repo root`
    : undefined;

const pathProblem = (path: string): string | undefined =>
  absolute(path) ??
  (isOutsideRoot(normalizedPath(path)) ? `${quoted(path)} is outside the repository` : undefined);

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
    decode: SchemaGetter.transform(normalizedPath),
    encode: SchemaGetter.passthrough(),
  }),
);

export type RepoPath = typeof RepoPath.Type;
