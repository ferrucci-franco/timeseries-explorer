// Every browser check belongs to exactly one of the groups CI runs.
//
//   node scripts/test-e2e-groups.mjs
//
// The browser checks run in CI as parallel jobs, one per group of
// scripts/e2e-groups.mjs. A check that is in no group would never run there,
// and nothing would say so: this fails for an `e2e:*` script of package.json
// that is in no group or in two, for a group entry that is no script, and
// when the workflow's matrix does not run every group.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { E2E_GROUPS, E2E_GROUP_SECONDS, E2E_SECONDS } from './e2e-groups.mjs';

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
// `e2e:group` is the runner itself.
const scripts = Object.keys(pkg.scripts).filter(name => name.startsWith('e2e:') && name !== 'e2e:group');
const grouped = E2E_GROUPS.flat();

const missing = scripts.filter(name => !grouped.includes(name));
assert.deepEqual(missing, [], `in no group of scripts/e2e-groups.mjs, so CI would never run ${missing.length === 1 ? 'it' : 'them'}: ${missing.join(', ')}`);
const twice = [...new Set(grouped.filter((name, index) => grouped.indexOf(name) !== index))];
assert.deepEqual(twice, [], `in more than one group: ${twice.join(', ')}`);
const unknown = grouped.filter(name => !scripts.includes(name));
assert.deepEqual(unknown, [], `listed in a group but not a script of package.json: ${unknown.join(', ')}`);
assert.ok(E2E_GROUPS.every(group => group.length > 0), 'no group is empty');

// `npm run e2e` still runs them all, and the workflow runs every group.
assert.equal(pkg.scripts.e2e, 'node scripts/run-e2e-group.mjs all', '`npm run e2e` runs every group');
assert.equal(pkg.scripts['e2e:group'], 'node scripts/run-e2e-group.mjs');
const workflow = await readFile(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
const matrix = /^\s*group:\s*\[([^\]]*)\]/m.exec(workflow);
assert.ok(matrix, 'ci.yml has a `group: [...]` matrix for the browser checks');
assert.deepEqual(matrix[1].split(',').map(item => Number(item.trim())), E2E_GROUPS.map((_, index) => index + 1), 'ci.yml runs every group of scripts/e2e-groups.mjs, and no other');
assert.match(workflow, /npm run e2e:group -- \$\{\{ matrix\.group \}\}/, 'each job of the matrix runs its group');
assert.ok(workflow.includes(`Browser checks (\${{ matrix.group }}/${E2E_GROUPS.length})`), 'the job names say which group of how many');
assert.match(workflow, /fail-fast: false/, 'one group failing does not cancel the others');

// The groups are balanced on measured durations: none much longer than another.
for (const name of grouped) assert.ok(E2E_SECONDS[name] > 0, `${name} is listed with the seconds it takes`);
const longest = Math.max(...E2E_GROUP_SECONDS);
const shortest = Math.min(...E2E_GROUP_SECONDS);
assert.ok(longest <= 1.25 * shortest, `the groups are balanced: ${E2E_GROUP_SECONDS.join(' s, ')} s — move a check from the longest to the shortest`);

console.log(`e2e groups: ${scripts.length} browser checks, each in exactly one of ${E2E_GROUPS.length} groups (${E2E_GROUP_SECONDS.map(seconds => `${Math.round(seconds / 60)} min`).join(', ')})`);
