export type FileState = { readonly text: string } | "missing" | "not a file";

export type Files = ReadonlyMap<string, FileState>;
