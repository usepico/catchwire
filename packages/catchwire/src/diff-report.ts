import * as Schema from "effect/Schema";
import type { MutantDiff, Part } from "./diff-rules.ts";
import { place, quoted } from "./problem.ts";
import type { Planned } from "./selection.ts";

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;

const at = { catalog: Schema.String, line: Schema.optionalKey(Schema.Int) };
const Parts = Schema.Array(Schema.Literals(["edits", "catcher"]));

const DiffDocument = Schema.Struct({
  base: Schema.String,
  head: Schema.String,
  added: Schema.Array(Schema.Struct({ ...at, id: Schema.String, file: Schema.String })),
  removed: Schema.Array(Schema.Struct({ ...at, id: Schema.String, file: Schema.String })),
  renamed: Schema.Array(
    Schema.Struct({
      ...at,
      from: Schema.String,
      to: Schema.String,
      file: Schema.String,
      parts: Schema.optionalKey(Parts),
    }),
  ),
  changed: Schema.Array(
    Schema.Struct({ ...at, id: Schema.String, file: Schema.String, parts: Parts }),
  ),
  unchanged: Schema.Int,
});

export const encodeDiff = Schema.encodeEffect(Schema.fromJsonString(DiffDocument));

const located = ({ catalog, line }: Planned) => ({
  catalog,
  ...(line === undefined ? {} : { line }),
});

export const diffDocument = (
  sides: { readonly base: string; readonly head: string },
  diff: MutantDiff,
): typeof DiffDocument.Type => {
  const entry = (planned: Planned) => ({
    ...located(planned),
    id: planned.mutant.id,
    file: planned.mutant.edits[0].file,
  });
  return {
    ...sides,
    added: diff.added.map(entry),
    removed: diff.removed.map(entry),
    renamed: diff.renamed.map(({ from, to, parts }) => ({
      ...located(to),
      from: from.mutant.id,
      to: to.mutant.id,
      file: to.mutant.edits[0].file,
      ...(parts.length === 0 ? {} : { parts }),
    })),
    changed: diff.changed.map(({ head, parts }) => ({ ...entry(head), parts })),
    unchanged: diff.unchanged,
  };
};

const line = ({ catalog, line, mutant }: Planned, message: string): string =>
  `${place(catalog, line)}: ${quoted(mutant.id)}: ${message}`;

const changedText = (parts: ReadonlyArray<Part>): string => `changed (${parts.join(" and ")})`;

export const diffLines = (diff: MutantDiff): ReadonlyArray<string> => [
  ...diff.added.map((planned) => line(planned, "added")),
  ...diff.removed.map((planned) => line(planned, "removed")),
  ...diff.renamed.map(({ from, to, parts }) =>
    line(
      to,
      `renamed from ${quoted(from.mutant.id)}${parts.length === 0 ? "" : `, ${changedText(parts)}`}`,
    ),
  ),
  ...diff.changed.map(({ head, parts }) => line(head, changedText(parts))),
];

export const diffSummary = (
  sides: { readonly base: string; readonly head: string | undefined },
  diff: MutantDiff,
  dirty: boolean,
): string =>
  `${count(diff.added.length, "mutant")} added, ${diff.removed.length} removed, ${diff.renamed.length} renamed, ${diff.changed.length} changed, ${diff.unchanged} unchanged ${sides.head === undefined ? "" : `in ${sides.head} `}since ${sides.base}${dirty ? "; the working tree has uncommitted changes, and the comparison included them" : ""}`;
