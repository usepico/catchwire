export interface Problem {
  readonly file: string;
  readonly mutant?: string;
  readonly message: string;
}

export const quoted = (text: string): string => JSON.stringify(text);

export const problemLine = ({ file, mutant, message }: Problem): string =>
  mutant === undefined ? `${file}: ${message}` : `${file}: ${quoted(mutant)}: ${message}`;
