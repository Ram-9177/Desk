// Runs Prettier only on the files changed against a base commit, so existing code is formatted as it gets edited
// instead of in one repo-wide reformat.
//   node tools/format-changed.mjs           check (exit 1 if a changed file is not formatted)
//   node tools/format-changed.mjs --write   format them
// Base: BASE_REF if set (CI passes the PR base or the previous push), otherwise origin/main.
// Locally, uncommitted and untracked files count as changed too.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).split('\n').filter(Boolean);
const base = process.env.BASE_REF || 'origin/main';

// a base git does not know (a new branch's first push: 0000…, or a shallow clone) → every tracked file is checked
const known = (() => {
  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', `${base}^{commit}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
const files = [
  ...new Set([
    ...(known ? git('diff', '--name-only', '--diff-filter=ACMR', `${base}...HEAD`) : git('ls-files')),
    ...git('diff', '--name-only', '--diff-filter=ACMR', 'HEAD'),
    ...git('ls-files', '--others', '--exclude-standard'),
  ]),
]
  .filter(f => fs.existsSync(f) && !fs.lstatSync(f).isSymbolicLink()) // a symbolic link is checked where it points
  .sort();

if (!known) console.log(`${base} is not a commit here: checking every file.`);
if (!files.length) {
  console.log(`No files changed against ${base}.`);
  process.exit(0);
}
console.log(`Prettier on ${files.length} file(s) changed against ${base}:`);
try {
  execFileSync('npx', ['prettier', process.argv.includes('--write') ? '--write' : '--check', '--ignore-unknown', ...files], { stdio: 'inherit' });
} catch {
  process.exit(1);
}
