import type { KeyPath } from "./toml-document.ts";

export interface Problem {
  readonly file: string;
  readonly line?: number | undefined;
  readonly mutant?: string;
  readonly message: string;
}

export interface Finding {
  readonly key: KeyPath;
  readonly message: string;
}

export const quoted = (text: string): string => JSON.stringify(text);

export const shownPath = (path: string): string => {
  const json = quoted(path);
  return json.slice(1, -1) === path ? path : json;
};

export const place = (file: string, line: number | undefined): string =>
  line === undefined ? shownPath(file) : `${shownPath(file)}:${line}`;

export const problemLine = ({ file, line, mutant, message }: Problem): string =>
  mutant === undefined
    ? `${place(file, line)}: ${message}`
    : `${place(file, line)}: ${quoted(mutant)}: ${message}`;
