import * as SchemaIssue from "effect/SchemaIssue";
import { quoted } from "./problem.ts";

const keyOf = (path: ReadonlyArray<PropertyKey>): string =>
  path
    .map((key, index) =>
      typeof key === "number" ? `[${key}]` : index === 0 ? String(key) : `.${String(key)}`,
    )
    .join("");

const keyIssues = { UnexpectedKey: "unknown key", MissingKey: "missing key" } as const;

const format = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (issue) =>
    issue._tag === "UnexpectedKey" || issue._tag === "MissingKey"
      ? keyIssues[issue._tag]
      : SchemaIssue.defaultLeafHook(issue),
});

const isKeyIssue = (message: string): boolean =>
  Object.values(keyIssues).some((known) => known === message);

export const issueMessages = (issue: SchemaIssue.Issue): ReadonlyArray<string> =>
  format(issue).issues.map(({ message, path = [] }) => {
    const key = quoted(
      keyOf(path.map((segment) => (typeof segment === "object" ? segment.key : segment))),
    );
    if (isKeyIssue(message)) return `${message} ${key}`;
    return path.length === 0 ? message : `${key}: ${message}`;
  });
