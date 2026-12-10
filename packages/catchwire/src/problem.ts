export interface Problem {
  readonly file: string;
  readonly mutant?: string;
  readonly message: string;
}

export const quoted = (text: string): string => JSON.stringify(text);

export const shownPath = (path: string): string => {
  const json = quoted(path);
  return json.slice(1, -1) === path ? path : json;
};

export const problemLine = ({ file, mutant, message }: Problem): string =>
  mutant === undefined
    ? `${shownPath(file)}: ${message}`
    : `${shownPath(file)}: ${quoted(mutant)}: ${message}`;
