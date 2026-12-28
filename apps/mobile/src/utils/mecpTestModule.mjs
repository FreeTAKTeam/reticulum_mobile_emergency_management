import { readFile } from "node:fs/promises";
import ts from "typescript";

// Node cannot import the MECP codec's TypeScript files, so tests load them as data: modules.
async function moduleUrl(relativeUrl, dependencies = {}) {
  const source = await readFile(new URL(relativeUrl, import.meta.url), "utf8");
  let output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  for (const [specifier, url] of Object.entries(dependencies)) {
    output = output.replaceAll(`"${specifier}"`, `"${url}"`);
  }
  return `data:text/javascript;base64,${Buffer.from(output).toString("base64")}`;
}

export const mecpModuleUrl = await moduleUrl("./mecp.ts", {
  "@mecp/mecp": import.meta.resolve("@mecp/mecp"),
  "./mecpCodes": await moduleUrl("./mecpCodes.ts"),
});
