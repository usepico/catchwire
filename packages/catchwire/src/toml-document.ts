import * as Toml from "effect/encoding/Toml";
import * as Result from "effect/Result";
import { type AST, ParseError, parseTOML } from "toml-eslint-parser";

export type KeyPath = ReadonlyArray<string | number>;

export type LineOf = (path: KeyPath) => number | undefined;

export interface TomlDocument {
  readonly value: unknown;
  readonly lineOf: LineOf;
}

const keyName = (key: AST.TOMLBare | AST.TOMLQuoted): string =>
  key.type === "TOMLBare" ? key.name : key.value;

const keyLines = (program: AST.TOMLProgram): ReadonlyMap<string, number> => {
  const lines = new Map<string, number>();
  const mark = (path: KeyPath, line: number) => {
    for (let length = 1; length <= path.length; length++) {
      const key = JSON.stringify(path.slice(0, length));
      if (!lines.has(key)) lines.set(key, line);
    }
  };
  const markValue = (node: AST.TOMLContentNode, path: KeyPath) => {
    if (node.type === "TOMLArray")
      node.elements.forEach((element, index) => {
        mark([...path, index], element.loc.start.line);
        markValue(element, [...path, index]);
      });
    if (node.type === "TOMLInlineTable") for (const keyValue of node.body) markKey(path, keyValue);
  };
  const markKey = (base: KeyPath, { key, value, loc }: AST.TOMLKeyValue) => {
    const path = [...base, ...key.keys.map(keyName)];
    mark(path, loc.start.line);
    markValue(value, path);
  };
  for (const node of program.body[0].body)
    if (node.type === "TOMLKeyValue") markKey([], node);
    else {
      mark(node.resolvedKey, node.loc.start.line);
      for (const keyValue of node.body) markKey(node.resolvedKey, keyValue);
    }
  return lines;
};

const parseLines = (text: string): ReadonlyMap<string, number> => {
  try {
    return keyLines(parseTOML(text));
  } catch (error) {
    if (error instanceof ParseError) return new Map();
    throw error;
  }
};

const linesOf = (text: string): LineOf => {
  let lines: ReadonlyMap<string, number> | undefined;
  return (path) => {
    lines ??= parseLines(text);
    for (let length = path.length; length > 0; length--) {
      const line = lines.get(JSON.stringify(path.slice(0, length)));
      if (line !== undefined) return line;
    }
    return undefined;
  };
};

export const parseToml = (text: string): Result.Result<TomlDocument, string> =>
  Result.mapBoth(Toml.parse(text), {
    onSuccess: (value) => ({ value, lineOf: linesOf(text) }),
    onFailure: (error) => error.message,
  });
