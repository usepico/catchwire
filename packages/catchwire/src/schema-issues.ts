import * as SchemaIssue from "effect/SchemaIssue";
import { type Finding, quoted } from "./problem.ts";
import type { KeyPath } from "./toml-document.ts";

const keyOf = (path: KeyPath): string =>
  path
    .map((key, index) => (typeof key === "number" ? `[${key}]` : index === 0 ? key : `.${key}`))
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

const keySegment = (segment: PropertyKey | { readonly key: PropertyKey }): string | number => {
  const key = typeof segment === "object" ? segment.key : segment;
  return typeof key === "number" ? key : String(key);
};

export const issueFindings = (issue: SchemaIssue.Issue): ReadonlyArray<Finding> =>
  format(issue).issues.map(({ message, path = [] }) => {
    const key = path.map(keySegment);
    const shown = quoted(keyOf(key));
    if (isKeyIssue(message)) return { key, message: `${message} ${shown}` };
    return { key, message: key.length === 0 ? message : `${shown}: ${message}` };
  });
