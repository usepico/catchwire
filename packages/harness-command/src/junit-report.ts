export interface Failure {
  readonly type: string;
  readonly message: string;
  readonly text: string;
}

export const errorOf = ({ text, message }: Failure): { readonly error?: string } => {
  const error = text.trim() === "" ? message.trim() : text.trim();
  return error === "" ? {} : { error };
};

export interface TestCase {
  readonly classname: string;
  readonly name: string;
  readonly seconds: number;
  readonly skipped: boolean;
  readonly failure: Failure | undefined;
}

interface Tag {
  readonly name: string;
  readonly attributes: ReadonlyMap<string, string>;
  readonly kind: "open" | "close" | "empty";
  readonly text: string;
}

const entities: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

const decoded = (text: string): string =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/giu, (entity, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X"))
      return String.fromCodePoint(Number.parseInt(body.slice(2), 16));
    if (body.startsWith("#")) return String.fromCodePoint(Number.parseInt(body.slice(1), 10));
    return entities[body] ?? entity;
  });

const attribute = /\s*([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/uy;

const tagAt = (xml: string, start: number): { readonly tag?: Tag; readonly end: number } => {
  for (const [open, close] of [
    ["<?", "?>"],
    ["<!--", "-->"],
    ["<![CDATA[", "]]>"],
    ["<!", ">"],
  ] as const)
    if (xml.startsWith(open, start)) {
      const end = xml.indexOf(close, start + open.length);
      return { end: end === -1 ? xml.length : end + close.length };
    }
  const closing = xml[start + 1] === "/";
  const name = /[^\s/>]+/uy;
  name.lastIndex = start + (closing ? 2 : 1);
  const tagName = name.exec(xml)?.[0] ?? "";
  const attributes = new Map<string, string>();
  let position = start + (closing ? 2 : 1) + tagName.length;
  attribute.lastIndex = position;
  for (let match = attribute.exec(xml); match !== null; match = attribute.exec(xml)) {
    attributes.set(match[1] ?? "", decoded(match[2] ?? match[3] ?? ""));
    position = attribute.lastIndex;
  }
  const end = xml.indexOf(">", position);
  if (end === -1) return { end: xml.length };
  const empty = xml[end - 1] === "/";
  const next = xml.indexOf("<", end + 1);
  return {
    tag: {
      name: tagName,
      attributes,
      kind: closing ? "close" : empty ? "empty" : "open",
      text: decoded(xml.slice(end + 1, next === -1 ? xml.length : next)),
    },
    end: end + 1,
  };
};

const tags = function* (xml: string): Generator<Tag> {
  for (let at = xml.indexOf("<"); at !== -1;) {
    const { tag, end } = tagAt(xml, at);
    if (tag !== undefined) yield tag;
    at = xml.indexOf("<", end);
  }
};

export const testCases = (xml: string): ReadonlyArray<TestCase> => {
  const cases: TestCase[] = [];
  let current: { -readonly [K in keyof TestCase]: TestCase[K] } | undefined;
  for (const tag of tags(xml)) {
    if (tag.name === "testcase" && tag.kind !== "close") {
      current = {
        classname: tag.attributes.get("classname") ?? "",
        name: tag.attributes.get("name") ?? "",
        seconds: Number(tag.attributes.get("time") ?? "0"),
        skipped: false,
        failure: undefined,
      };
      cases.push(current);
      if (tag.kind === "empty") current = undefined;
    } else if (tag.name === "testcase") current = undefined;
    else if (current !== undefined && tag.kind !== "close") {
      if (tag.name === "skipped") current.skipped = true;
      if ((tag.name === "failure" || tag.name === "error") && current.failure === undefined)
        current.failure = {
          type: tag.attributes.get("type") ?? "",
          message: tag.attributes.get("message") ?? "",
          text: tag.kind === "open" ? tag.text : "",
        };
    }
  }
  return cases;
};
