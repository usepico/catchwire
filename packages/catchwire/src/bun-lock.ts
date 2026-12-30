import * as Json5 from "effect/encoding/Json5";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { sha256 } from "./tree-digest.ts";
import { utf8Text } from "./utf8-text.ts";

const knownVersions: ReadonlyArray<unknown> = [1, 2];

const Entries = Schema.Record(Schema.String, Schema.Unknown);
const isEntries = Schema.is(Entries);

const packageName = /^(?:@[^/@]+\/)?[^/@]+$/;
const quotedKeys = /"(?:[^"\\]|\\.)*"(\s*:)?/g;

const keyCount = (value: unknown): number =>
  Array.isArray(value)
    ? value.reduce((sum: number, item) => sum + keyCount(item), 0)
    : isEntries(value)
      ? Object.values(value).reduce(
          (sum: number, item) => sum + keyCount(item),
          Object.keys(value).length,
        )
      : 0;

const isWorkspaceEntry = (name: string, entry: unknown) =>
  packageName.test(name) &&
  Array.isArray(entry) &&
  entry.length === 1 &&
  typeof entry[0] === "string" &&
  entry[0].startsWith(`${name}@workspace:`);

const withoutWorkspaces = (lock: Record<string, unknown>): string | undefined => {
  const { packages } = lock;
  if (packages !== undefined && !isEntries(packages)) return undefined;
  if (!isEntries(lock.workspaces)) return undefined;
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(lock).flatMap(([field, value]) =>
        field === "workspaces"
          ? []
          : field === "packages" && isEntries(value)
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
  const parsed = Json5.parse(text);
  if (Result.isFailure(parsed) || !isEntries(parsed.success)) return undefined;
  if (!knownVersions.includes(parsed.success.lockfileVersion)) return undefined;
  const written = [...text.matchAll(quotedKeys)].filter((match) => match[1] !== undefined).length;
  if (written !== keyCount(parsed.success)) return undefined;
  return withoutWorkspaces(parsed.success);
};

export const bunLockDigest = (bytes: Uint8Array): string => {
  const text = utf8Text(bytes);
  const own = text === undefined ? undefined : reduced(text);
  return own === undefined ? sha256(bytes) : `without workspaces ${sha256(own)}`;
};
