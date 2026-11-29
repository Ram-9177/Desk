// Runs Prettier only on the files changed against a base commit, so existing code is formatted as it gets edited
// instead of in one repo-wide reformat.
//   node tools/format-changed.mjs           check (exit 1 if a changed file is not formatted)
//   node tools/format-changed.mjs --write   format them
// Base: BASE_REF if set (CI passes the PR base or the previous push), otherwise origin/main.
// Locally, uncommitted and untracked files count as changed too.
import { execFileSync } from "node:child_process";
import fs from "node:fs";

const git = (...a) =>
  execFileSync("git", a, { encoding: "utf8" }).split("\n").filter(Boolean);
const base = process.env.BASE_REF || "origin/main";

const files = [
  ...new Set([
    ...git("diff", "--name-only", "--diff-filter=ACMR", `${base}...HEAD`),
    ...git("diff", "--name-only", "--diff-filter=ACMR", "HEAD"),
    ...git("ls-files", "--others", "--exclude-standard"),
  ]),
]
  .filter((f) => fs.existsSync(f))
  .sort();

if (!files.length) {
  console.log(`No files changed against ${base}.`);
  process.exit(0);
}
console.log(`Prettier on ${files.length} file(s) changed against ${base}:`);
try {
  execFileSync(
    "npx",
    [
      "prettier",
      process.argv.includes("--write") ? "--write" : "--check",
      "--ignore-unknown",
      ...files,
    ],
    { stdio: "inherit" },
  );
} catch {
  process.exit(1);
}
