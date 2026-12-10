import type { Problem } from "./problem.ts";
import { configFile } from "./repo-config.ts";

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;

export const summaryLine = (
  problems: ReadonlyArray<Problem>,
  checked: { readonly mutants: number; readonly catalogs: number },
): string => {
  if (problems.length === 0)
    return `${count(checked.mutants, "mutant")} in ${count(checked.catalogs, "catalog")} ${checked.mutants === 1 ? "checks" : "check"} out`;
  const files = new Set(problems.map(({ file }) => file));
  const catalogs = [...files].filter((file) => file !== configFile).length;
  const places = [
    ...(files.has(configFile) ? [configFile] : []),
    ...(catalogs === 0 ? [] : [count(catalogs, "catalog")]),
  ];
  return `${count(problems.length, "problem")} in ${places.join(" and ")}`;
};
