// The Zenodo archive of a release (scripts/zenodo-publish.mjs), against a fake
// Zenodo held in memory: no network, no token.
//
//   · CITATION.cff, the real file, gives the metadata Zenodo needs;
//   · the first release creates the record, the next ones add versions to it,
//     a version already archived is reported and not made twice, a draft left
//     by a run that stopped is reused, a new version drops the files it
//     inherited before the new ones go up;
//   · the HTTP calls: the routes, the token, the JSON and the file bodies;
//   · no token: nothing is done and the command exits 0.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { releaseDate, publishVersion, readCitation, zenodoClient, zenodoMetadata } from './zenodo-publish.mjs';

let checks = 0;
const check = (condition, message) => { assert.ok(condition, message); checks++; };

// ── CITATION.cff ────────────────────────────────────────────────────────────
const citation = readCitation(readFileSync(new URL('../CITATION.cff', import.meta.url), 'utf8'));
check(citation.title === 'Unditas', 'the title');
check(citation.authors.length >= 1 && citation.authors[0]['family-names'] === 'Ferrucci', 'the authors, as mappings');
check(/^https:\/\/orcid\.org\//.test(citation.authors[0].orcid), 'with their ORCID');
check(citation.license === 'MIT', 'the licence');
check(Array.isArray(citation.keywords) && citation.keywords.includes('time series'), 'the keywords, as a list');
check(/^Browser and desktop application/.test(citation.abstract) && !/\n/.test(citation.abstract), 'the folded abstract, on one line');
check(citation['repository-code'] === 'https://github.com/ferrucci-franco/timeseries-explorer', 'the repository');

const metadata = zenodoMetadata(citation, { version: '1.0.0', date: '2026-12-01', tag: 'v1.0.0' });
check(metadata.upload_type === 'software' && metadata.version === '1.0.0' && metadata.publication_date === '2026-12-01', 'software, its version and date');
check(metadata.creators[0].name === 'Ferrucci, Franco', 'a creator is "Family, Given"');
check(metadata.creators[0].orcid === '0000-0003-4065-5944', 'with the bare ORCID Zenodo takes');
check(/French Polynesia/.test(metadata.creators[0].affiliation), 'and the affiliation');
check(metadata.license === 'mit', 'Zenodo\'s id of the licence');
check(metadata.related_identifiers[0].identifier === 'https://github.com/ferrucci-franco/timeseries-explorer/releases/tag/v1.0.0', 'the release it archives');
check(/<p>Browser and desktop application/.test(metadata.description) && /unditas\.com/.test(metadata.description), 'a description from the abstract, with the web version');

// ── A fake Zenodo ──────────────────────────────────────────────────────────
function fakeZenodo() {
    let next = 100;
    const depositions = [];
    const calls = [];
    const draftOf = (extra = {}) => {
        const id = next++;
        const deposition = { id, submitted: false, state: 'unsubmitted', metadata: {}, files: [], links: { bucket: `https://bucket/${id}` }, ...extra };
        depositions.unshift(deposition);
        return deposition;
    };
    const find = id => depositions.find(d => d.id === Number(id));
    const client = {
        list: async () => { calls.push('list'); return depositions.map(d => structuredClone(d)); },
        get: async (id) => { calls.push(`get ${id}`); return structuredClone(find(id)); },
        getUrl: async (url) => { calls.push(`getUrl ${url}`); return structuredClone(find(url.split('/').pop())); },
        create: async () => { calls.push('create'); return structuredClone(draftOf({ concept: next })); },
        newVersion: async (id) => {
            calls.push(`newVersion ${id}`);
            const base = find(id);
            const draft = draftOf({ concept: base.concept, metadata: { ...base.metadata }, files: base.files.map(f => ({ ...f })) });
            return { links: { latest_draft: `https://zenodo/api/deposit/depositions/${draft.id}` } };
        },
        deleteFile: async (id, fileId) => { calls.push(`delete ${id} ${fileId}`); const d = find(id); d.files = d.files.filter(f => f.id !== fileId); },
        upload: async (bucket, name, bytes) => {
            calls.push(`upload ${bucket} ${name}`);
            const d = find(bucket.split('/').pop());
            d.files.push({ id: `f${next++}`, filename: name, size: bytes.length });
        },
        update: async (id, meta) => { calls.push(`update ${id}`); find(id).metadata = structuredClone(meta); },
        publish: async (id) => {
            calls.push(`publish ${id}`);
            const d = find(id);
            Object.assign(d, { submitted: true, state: 'done', doi: `10.5281/zenodo.${id}`, conceptdoi: `10.5281/zenodo.${d.concept}`, links: { ...d.links, html: `https://zenodo/records/${id}` } });
            return structuredClone(d);
        },
    };
    return { client, depositions, calls };
}

const files = [{ name: 'timeseries-explorer-1.0.0.zip', bytes: new Uint8Array([1, 2, 3]) }];
const meta = version => zenodoMetadata(citation, { version, date: '2026-12-01', tag: `v${version}` });

// The first release: a new record.
{
    const zenodo = fakeZenodo();
    const first = await publishVersion({ client: zenodo.client, metadata: meta('1.0.0'), files });
    check(first.status === 'published' && zenodo.calls.includes('create'), 'the first release creates the record');
    check(zenodo.depositions[0].files.length === 1 && zenodo.depositions[0].metadata.version === '1.0.0', 'with its file and its metadata');
    const conceptDoi = first.conceptdoi;

    // The second: a new version of the same record, without the old file.
    const second = await publishVersion({
        client: zenodo.client,
        metadata: meta('1.1.0'),
        files: [{ name: 'timeseries-explorer-1.1.0.zip', bytes: new Uint8Array([4]) }, { name: 'manual.pdf', bytes: new Uint8Array([5]) }],
    });
    check(second.status === 'published' && zenodo.calls.some(c => c.startsWith('newVersion')), 'a later release is a new version');
    check(second.conceptdoi === conceptDoi && second.doi !== first.doi, 'under the same concept DOI, with a DOI of its own');
    check(zenodo.calls.some(c => c.startsWith('delete ')), 'the inherited file is removed');
    check(JSON.stringify(zenodo.depositions[0].files.map(f => f.filename)) === JSON.stringify(['timeseries-explorer-1.1.0.zip', 'manual.pdf']), 'and only the new files are on it');

    // The same version again: reported, not duplicated.
    const before = zenodo.depositions.length;
    const again = await publishVersion({ client: zenodo.client, metadata: meta('1.1.0'), files });
    check(again.status === 'exists' && again.doi === second.doi && zenodo.depositions.length === before, 'a version already archived is not made twice');
}

// A run that stopped before publishing left a draft: it is reused.
{
    const zenodo = fakeZenodo();
    await publishVersion({ client: zenodo.client, metadata: meta('1.0.0'), files });
    const base = zenodo.depositions[0];
    await zenodo.client.newVersion(base.id);
    const leftover = zenodo.depositions[0];
    zenodo.calls.length = 0;
    const result = await publishVersion({ client: zenodo.client, metadata: meta('1.1.0'), files });
    check(result.status === 'published' && !zenodo.calls.some(c => c.startsWith('newVersion')) && zenodo.calls.includes(`publish ${leftover.id}`), 'a draft left by a stopped run is the one published');
}

// A record named by id is the one a version is added to.
{
    const zenodo = fakeZenodo();
    await publishVersion({ client: zenodo.client, metadata: meta('1.0.0'), files });
    const id = zenodo.depositions[0].id;
    zenodo.calls.length = 0;
    await publishVersion({ client: zenodo.client, metadata: { ...meta('1.1.0'), title: 'Renamed' }, files, recordId: id });
    check(zenodo.calls.includes(`get ${id}`) && zenodo.calls.includes(`newVersion ${id}`), 'ZENODO_RECORD_ID names the record, whatever its title');
}

// ── The HTTP calls ─────────────────────────────────────────────────────────
{
    const seen = [];
    const fetchImpl = async (url, init) => {
        seen.push({ url, init });
        return new Response(JSON.stringify({ id: 7, links: { bucket: 'https://zenodo.org/api/files/abc' } }), { status: 201 });
    };
    const client = zenodoClient({ baseUrl: 'https://sandbox.zenodo.org/', token: 'T', fetchImpl });
    await client.create();
    await client.upload('https://zenodo.org/api/files/abc', 'a b.zip', new Uint8Array([1]));
    await client.update(7, { title: 'x' });
    await client.publish(7);
    check(seen[0].url === 'https://sandbox.zenodo.org/api/deposit/depositions' && seen[0].init.method === 'POST', 'a deposition is created on the instance asked for');
    check(seen.every(call => call.init.headers.Authorization === 'Bearer T'), 'every call carries the token');
    check(seen.every(call => /^[\w-]+\/\d/.test(call.init.headers['User-Agent'] || '') && !/^node\b/i.test(call.init.headers['User-Agent'])), 'every call names its client: Zenodo\'s filter refuses a bare "node"');
    const filtered = zenodoClient({ token: 'T', fetchImpl: async () => new Response('\n <html><head><title>403 Forbidden</title></head>\n <body><p>Restricted due to unusual traffic.</p></body></html>', { status: 403 }) });
    let page = '';
    try { await filtered.list(); } catch (err) { page = err.message; }
    check(page.endsWith('→ 403: 403 Forbidden Restricted due to unusual traffic.'), 'a page of the filter is told in one line');
    check(releaseDate({ version: '1.0.0', 'date-released': '2026-12-24' }, '1.0.0', new Date('2026-12-26T00:00:00Z')) === '2026-12-24', 'archived days later, the date is the release\'s');
    check(releaseDate({ version: '1.1.0', 'date-released': '2027-02-01' }, '1.0.0', new Date('2026-12-26T00:00:00Z')) === '2026-12-26', 'another version: today');
    check(seen[1].url === 'https://zenodo.org/api/files/abc/a%20b.zip' && seen[1].init.method === 'PUT' && seen[1].init.headers['Content-Type'] === 'application/octet-stream', 'a file goes to the bucket, by name');
    check(JSON.parse(seen[2].init.body).metadata.title === 'x', 'the metadata as JSON');
    check(seen[3].url.endsWith('/api/deposit/depositions/7/actions/publish'), 'then the publish action');

    const failing = zenodoClient({ token: 'T', fetchImpl: async () => new Response(JSON.stringify({ message: 'Bad token' }), { status: 403 }) });
    await assert.rejects(failing.list(), /403: Bad token/);
    checks++;

    // The list of the owner's uploads: Zenodo answers 400 to a page of more
    // than 100, so it is asked page by page until a page comes back short.
    const asked = [];
    const paged = zenodoClient({
        token: 'T',
        fetchImpl: async (url) => {
            const query = new URL(url).searchParams;
            asked.push({ size: Number(query.get('size')), page: Number(query.get('page')) });
            const count = Number(query.get('page')) === 1 ? Number(query.get('size')) : 3;
            return new Response(JSON.stringify(Array.from({ length: count }, (_, i) => ({ id: `${query.get('page')}-${i}` }))), { status: 200 });
        },
    });
    const listed = await paged.list();
    check(asked.every(call => call.size <= 100), 'no page of more than 100 is asked for');
    check(asked.length === 2 && asked[0].page === 1 && asked[1].page === 2 && listed.length === asked[0].size + 3, 'the pages are read until one comes back short');

    // A validation error names its field: "A validation error occurred." alone says nothing.
    const invalid = zenodoClient({
        token: 'T',
        fetchImpl: async () => new Response(JSON.stringify({
            status: 400, message: 'A validation error occurred.',
            errors: [{ field: 'size', messages: ['Page size cannot be greater than 100.'] }],
        }), { status: 400 }),
    });
    await assert.rejects(invalid.create(), /400: A validation error occurred\. \(size: Page size cannot be greater than 100\.\)/);
    checks++;
}

// ── No token: nothing done ─────────────────────────────────────────────────
{
    const script = fileURLToPath(new URL('./zenodo-publish.mjs', import.meta.url));
    const env = { ...process.env };
    delete env.ZENODO_TOKEN;
    delete env.GITHUB_OUTPUT;
    const run = spawnSync(process.execPath, [script, '--tag', 'v1.0.0', script], { env, encoding: 'utf8' });
    check(run.status === 0 && /ZENODO_TOKEN is not set/.test(run.stdout), 'without a token the release is not archived, and nothing fails');
    const bad = spawnSync(process.execPath, [script, '--tag', 'latest'], { env, encoding: 'utf8' });
    check(bad.status === 1 && /release tag/.test(bad.stderr), 'a tag that is not a version is refused');
}

console.log(`zenodo publish: ${checks} checks passed`);
