import * as Result from "effect/Result";
import { type AST, ParseError, parseTOML } from "toml-eslint-parser";

export type KeyPath = ReadonlyArray<string | number>;

export type LineOf = (path: KeyPath) => number | undefined;

export interface TomlDocument {
  readonly value: unknown;
  readonly lineOf: LineOf;
}

type Table = Record<string, unknown>;

const newTable = (): Table => Object.create(null);

const isTable = (value: unknown): value is Table =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const child = (at: unknown, key: string | number, next: unknown): unknown => {
  if (Array.isArray(at) && typeof key === "number") return (at[key] ??= newTable());
  if (!isTable(at) || typeof key !== "string") return undefined;
  if (!Object.hasOwn(at, key)) at[key] = typeof next === "number" ? [] : newTable();
  return at[key];
};

const tableAt = (root: Table, path: KeyPath): Table => {
  const table = path.reduce<unknown>((at, key, index) => child(at, key, path[index + 1]), root);
  if (isTable(table)) return table;
  throw new Error(`toml-eslint-parser accepted a table at ${JSON.stringify(path)} over a value`);
};

const keyName = (key: AST.TOMLBare | AST.TOMLQuoted): string =>
  key.type === "TOMLBare" ? key.name : key.value;

const document = (program: AST.TOMLProgram): TomlDocument => {
  const lines = new Map<string, number>();
  const mark = (path: KeyPath, line: number) => {
    for (let length = 1; length <= path.length; length++) {
      const key = JSON.stringify(path.slice(0, length));
      if (!lines.has(key)) lines.set(key, line);
    }
  };

  const valueOf = (node: AST.TOMLContentNode, path: KeyPath): unknown => {
    switch (node.type) {
      case "TOMLValue":
        return node.value;
      case "TOMLArray":
        return node.elements.map((element, index) => {
          mark([...path, index], element.loc.start.line);
          return valueOf(element, [...path, index]);
        });
      case "TOMLInlineTable": {
        const table = newTable();
        for (const keyValue of node.body) assign(table, path, keyValue);
        return table;
      }
    }
  };

  const assign = (table: Table, base: KeyPath, { key, value, loc }: AST.TOMLKeyValue) => {
    const names = key.keys.map(keyName);
    const path = [...base, ...names];
    mark(path, loc.start.line);
    const [last = "", ...parents] = names.toReversed();
    tableAt(table, parents.toReversed())[last] = valueOf(value, path);
  };

  const root = newTable();
  for (const node of program.body[0].body)
    if (node.type === "TOMLKeyValue") assign(root, [], node);
    else {
      mark(node.resolvedKey, node.loc.start.line);
      const table = tableAt(root, node.resolvedKey);
      for (const keyValue of node.body) assign(table, node.resolvedKey, keyValue);
    }

  return {
    value: root,
    lineOf: (path) => {
      for (let length = path.length; length > 0; length--) {
        const line = lines.get(JSON.stringify(path.slice(0, length)));
        if (line !== undefined) return line;
      }
      return undefined;
    },
  };
};

export const parseToml = (text: string): Result.Result<TomlDocument, string> => {
  try {
    return Result.succeed(document(parseTOML(text)));
  } catch (error) {
    if (error instanceof ParseError)
      return Result.fail(
        `${error.message} at line ${error.lineNumber}, column ${error.column + 1}`,
      );
    throw error;
  }
};
