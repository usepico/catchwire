import { sha256 } from "./tree-digest.ts";
import { utf8Text } from "./utf8-text.ts";

const knownVersions: ReadonlyArray<unknown> = [1, 2];

const packageName = /^(?:@[^/@]+\/)?[^/@]+$/;
const strings = String.raw`"(?:[^"\\]|\\[^]?)*(?:"|$)`;
const trailingComma = new RegExp(`${strings}|(?<![[{,][ \\t\\r\\n]*),(?=[ \\t\\r\\n]*[}\\]])`, "g");
const whitespace = new RegExp(`${strings}|[ \\t\\r\\n]+`, "g");

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isWorkspaceEntry = (name: string, entry: unknown) =>
  packageName.test(name) &&
  Array.isArray(entry) &&
  entry.length === 1 &&
  typeof entry[0] === "string" &&
  entry[0].startsWith(`${name}@workspace:`);

const losslessParse = (text: string): unknown => {
  const strict = text.replace(trailingComma, (match) => (match === "," ? "" : match));
  const value: unknown = JSON.parse(strict);
  const compact = strict.replace(whitespace, (match) => (match[0] === '"' ? match : ""));
  return JSON.stringify(value) === compact ? value : undefined;
};

const withoutWorkspaces = (lock: Record<string, unknown>): string | undefined => {
  const { packages, workspaces } = lock;
  if (!isRecord(workspaces) || !Object.values(workspaces).every(isRecord)) return undefined;
  if (packages !== undefined && !isRecord(packages)) return undefined;
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(lock).flatMap(([field, value]) =>
        field === "workspaces"
          ? []
          : field === "packages" && isRecord(value)
            ? [
                [
                  field,
                  Object.fromEntries(
                    Object.entries(value).filter(([name, entry]) => !isWorkspaceEntry(name, entry)),
                  ),
                ],
              ]
            : [[field, value]],
      ),
    ),
  );
};

const reduced = (text: string): string | undefined => {
  let lock: unknown;
  try {
    lock = losslessParse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(lock) || !knownVersions.includes(lock.lockfileVersion)) return undefined;
  return withoutWorkspaces(lock);
};

export const bunLockDigest = (bytes: Uint8Array): string => {
  const text = utf8Text(bytes);
  const own = text === undefined ? undefined : reduced(text);
  return own === undefined ? sha256(bytes) : `without workspaces ${sha256(own)}`;
};
