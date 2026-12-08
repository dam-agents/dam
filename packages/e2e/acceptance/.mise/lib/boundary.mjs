import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const sharedAllowed = new Set([
  "@playwright/test",
  "@trpc/client",
  "@trpc/server",
  "api-server-api",
  "@types/node",
  "dev-config",
  "typescript",
]);

export const allowed = new Set([
  ...sharedAllowed,
  "@cucumber/gherkin",
  "@cucumber/messages",
  "e2e-shared",
  "playwright-bdd",
]);

const literal = String.raw`\s*(["'\x60])([^"'\x60]*)\1`;

const forms = [
  ["from", new RegExp(String.raw`\bfrom${literal}`, "g")],
  ["side-effect import", new RegExp(String.raw`\bimport${literal}`, "g")],
  ["dynamic import", new RegExp(String.raw`\bimport\s*\(${literal}\s*\)`, "g")],
  ["require", new RegExp(String.raw`\brequire\s*\(${literal}\s*\)`, "g")],
  [
    "import.meta.resolve",
    new RegExp(String.raw`\bimport\.meta\.resolve\s*\(${literal}`, "g"),
  ],
  [
    "reference path",
    new RegExp(String.raw`///\s*<reference\s+path\s*=${literal}`, "g"),
  ],
];

const unverifiable = [
  ["dynamic import of a computed specifier", /\bimport\s*\(\s*(?!["'`][^"'`$]*["'`]\s*\))/g],
  ["require of a computed specifier", /\brequire\s*\(\s*(?!["'][^"']*["']\s*\))/g],
  ["template specifier with an expression", /\b(?:from|import)\s*\(?\s*`[^`]*\$\{/g],
];

export function packageName(specifier) {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

export function violations(file, source, packageDir, names = allowed) {
  const found = [];
  for (const [kind, pattern] of forms)
    for (const match of source.matchAll(pattern)) {
      const specifier = match[2];
      if (specifier.startsWith(".") || specifier.startsWith("/")) {
        const target = resolve(dirname(file), specifier);
        const inside = relative(packageDir, target);
        if (inside === "" || inside.startsWith("..") || inside.startsWith(sep))
          found.push(`${kind} "${specifier}" leaves the package`);
      } else if (specifier.startsWith("node:")) {
        continue;
      } else if (!names.has(packageName(specifier))) {
        found.push(`${kind} "${specifier}" is not an allowed dependency`);
      }
    }
  for (const [kind, pattern] of unverifiable)
    if (pattern.test(source)) found.push(`${kind} cannot be checked`);
  return found;
}

const ignoredDirs = new Set([
  "node_modules",
  "dist",
  ".mise",
  ".features-gen",
  ".auth",
  "playwright-report",
  "test-results",
]);

export function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      return ignoredDirs.has(entry.name) ? [] : sourceFiles(path);
    return /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(entry.name) ? [path] : [];
  });
}

export function checkManifestAndFiles(
  packageDir,
  label,
  manifest,
  files,
  names,
  { relativeRoot = packageDir } = {},
) {
  const declared = Object.keys({
    ...manifest.dependencies,
    ...manifest.devDependencies,
    ...manifest.peerDependencies,
    ...manifest.optionalDependencies,
  });
  const problems = declared
    .filter((name) => !names.has(name))
    .map((name) => `${label}/package.json: ${name} is not an allowed dependency`);
  for (const [file, source] of files)
    for (const problem of violations(file, source, relativeRoot, names))
      problems.push(`${label}/${relative(packageDir, file)}: ${problem}`);
  return { declared: declared.length, files: files.length, problems };
}

function checkPackage(packageDir, label, names, options) {
  const manifest = JSON.parse(
    readFileSync(join(packageDir, "package.json"), "utf8"),
  );
  const files = sourceFiles(packageDir).map((file) => [
    file,
    readFileSync(file, "utf8"),
  ]);
  return checkManifestAndFiles(packageDir, label, manifest, files, names, options);
}

function main() {
  const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const sharedDir = resolve(packageDir, "../shared");
  const acceptance = checkPackage(packageDir, "e2e-acceptance", allowed);
  const shared = checkPackage(sharedDir, "e2e-shared", sharedAllowed, {
    relativeRoot: join(sharedDir, "src"),
  });
  const problems = [...acceptance.problems, ...shared.problems];
  if (problems.length > 0) {
    console.error(
      `e2e-acceptance and e2e-shared may reach only their own files, node built-ins and their allowed dependencies:\n${problems.join("\n")}`,
    );
    process.exit(1);
  }
  console.log(
    `e2e-acceptance: ${acceptance.declared} allowed dependencies, ${acceptance.files} files; e2e-shared: ${shared.declared} allowed dependencies, ${shared.files} files import nothing outside their packages`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
