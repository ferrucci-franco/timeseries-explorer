// Every browser check belongs to exactly one of the groups CI runs.
//
//   node scripts/test-e2e-groups.mjs
//
// The browser checks run in CI as parallel jobs, one per group of
// scripts/e2e-groups.mjs. A check that is in no group would never run there,
// and nothing would say so: this fails for an `e2e:*` script of package.json
// that is not listed or listed twice, for a listed name that is no script, for
// a check without its seconds, and when the workflow's matrix does not run
// every group.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { E2E_ENTRIES, E2E_GROUP_COUNT, E2E_GROUPS, E2E_GROUP_SECONDS, E2E_SECONDS, dealE2eGroups } from './e2e-groups.mjs';

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
// `e2e:group` is the runner itself.
const scripts = Object.keys(pkg.scripts).filter(name => name.startsWith('e2e:') && name !== 'e2e:group');
const grouped = E2E_GROUPS.flat();

const missing = scripts.filter(name => !grouped.includes(name));
assert.deepEqual(missing, [], `in no group of scripts/e2e-groups.mjs, so CI would never run ${missing.length === 1 ? 'it' : 'them'}: ${missing.join(', ')}`);
const listed = E2E_ENTRIES.map(([name]) => name);
const twice = [...new Set(listed.filter((name, index) => listed.indexOf(name) !== index))];
assert.deepEqual(twice, [], `listed twice in scripts/e2e-groups.mjs: ${twice.join(', ')}`);
assert.equal(grouped.length, listed.length, 'every listed check is dealt to exactly one group');
const unknown = grouped.filter(name => !scripts.includes(name));
assert.deepEqual(unknown, [], `listed in a group but not a script of package.json: ${unknown.join(', ')}`);
assert.equal(E2E_GROUPS.length, E2E_GROUP_COUNT, `the checks are dealt to ${E2E_GROUP_COUNT} groups`);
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

// The two checks main's branch protection requires, by name. Each stands for
// every job of a matrix, runs even when one failed (a skipped required check
// counts as passed), and passes on success alone.
for (const [id, name, needs] of [['tests-passed', 'Tests and build', 'test'], ['e2e-passed', 'Browser checks', 'e2e']]) {
    const job = workflow.split(/^(?=  [\w-]+:\s*$)/m).find(part => part.startsWith(`  ${id}:`));
    assert.ok(job, `ci.yml has the job ${id}`);
    assert.match(job, new RegExp(`^    name: ${name}$`, 'm'), `${id} has the name the protection of main requires`);
    assert.match(job, new RegExp(`^    needs: ${needs}$`, 'm'), `${name} waits for every job of ${needs}`);
    assert.match(job, /^    if: always\(\)$/m, `${name} is never skipped`);
    assert.ok(job.includes(`RESULT: \${{ needs.${needs}.result }}`) && job.includes('test "$RESULT" = success'), `${name} passes on success alone`);
}

// The groups are balanced on measured durations: none much longer than another,
// unless one check alone is longer than the others' groups.
for (const [name, seconds] of E2E_ENTRIES) assert.ok(Number.isFinite(seconds) && seconds > 0, `${name} is listed with the seconds it takes`);
const longest = Math.max(...E2E_GROUP_SECONDS);
const shortest = Math.min(...E2E_GROUP_SECONDS);
const longestCheck = Math.max(...Object.values(E2E_SECONDS));
assert.ok(longest <= Math.max(1.25 * shortest, longestCheck), `the groups are balanced: ${E2E_GROUP_SECONDS.join(' s, ')} s`);

// The dealing: longest first, each to the least loaded group, the same on every
// machine whatever the order of the list.
{
    const deal = dealE2eGroups([['a', 5], ['b', 4], ['c', 3], ['d', 3], ['e', 1]], 2);
    assert.deepEqual(deal.map(group => group.map(([name]) => name)), [['a', 'd'], ['b', 'c', 'e']]);
    const shuffled = dealE2eGroups([...E2E_ENTRIES].reverse(), E2E_GROUP_COUNT).map(group => group.map(([name]) => name));
    assert.deepEqual(shuffled, E2E_GROUPS, 'the groups do not depend on the order the checks are listed in');
}

console.log(`e2e groups: ${scripts.length} browser checks, each in exactly one of ${E2E_GROUPS.length} groups (${E2E_GROUP_SECONDS.map(seconds => `${Math.round(seconds / 60)} min`).join(', ')})`);
