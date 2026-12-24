#!/usr/bin/env node
// Archive a release of Unditas on Zenodo, through its REST API.
//
//   ZENODO_TOKEN=… node scripts/zenodo-publish.mjs --tag v1.0.0 dist/source.zip [dist/manual.pdf …]
//
// Each release becomes a version of ONE Zenodo record: the first run creates
// the record, every later run adds a new version to it. Zenodo then gives
// every version its own DOI and the record a "concept" DOI that always
// resolves to the latest version. This replaces Zenodo's GitHub integration,
// which does the same through a webhook; it needs only a personal token.
//
// Environment:
//   ZENODO_TOKEN      a personal access token (scopes deposit:write and
//                     deposit:actions). Absent: nothing is done, exit 0 — a
//                     release is never blocked by a missing archive.
//   ZENODO_URL        https://zenodo.org (default) or https://sandbox.zenodo.org
//                     to try it on Zenodo's test instance first.
//   ZENODO_RECORD_ID  optional: the id of any published version of the record
//                     to add to. Without it the record is found among the
//                     token owner's own uploads by its title.
//   GITHUB_OUTPUT     when set (GitHub Actions), `doi`, `conceptdoi`, `url`
//                     and `status` are written to it.
//
// The metadata come from CITATION.cff (title, authors, ORCID, affiliation,
// abstract, licence, keywords, repository) and its release date (today, for a
// version that is not the file's); the version from the tag. Running it twice
// for the same version does nothing the second time: a published version with
// that number is reported, not duplicated.

import { appendFileSync, readFileSync, statSync } from 'node:fs';
import { basename } from 'node:path';

// ── CITATION.cff ───────────────────────────────────────────────────────────
// The few fields Zenodo needs, read from the file's own simple shape: scalars,
// a folded `>-` block, a list of scalars and a list of mappings. Not a YAML
// parser, and not meant for any other file; scripts/test-zenodo-publish.mjs
// reads the real CITATION.cff with it.
export function readCitation(text) {
    const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
    const unquote = (value) => {
        const v = value.trim();
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1);
        return v;
    };
    const out = {};
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const top = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
        if (!top) continue;
        const [, key, rest] = top;
        if (rest === '>-' || rest === '>' || rest === '|' || rest === '|-') {
            const block = [];
            while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || lines[i + 1] === '')) block.push(lines[++i].trim());
            out[key] = rest.startsWith('>') ? block.join(' ').replace(/\s+/g, ' ').trim() : block.join('\n');
        } else if (rest === '') {
            const items = [];
            let current = null;
            while (i + 1 < lines.length && /^\s+/.test(lines[i + 1])) {
                const next = lines[++i];
                const item = /^\s+-\s*(.*)$/.exec(next);
                if (item) {
                    const pair = /^([\w-]+):\s*(.*)$/.exec(item[1]);
                    if (pair) {
                        current = { [pair[1]]: unquote(pair[2]) };
                        items.push(current);
                    } else {
                        current = null;
                        items.push(unquote(item[1]));
                    }
                    continue;
                }
                const pair = /^\s+([\w-]+):\s*(.*)$/.exec(next);
                if (pair && current) current[pair[1]] = unquote(pair[2]);
            }
            out[key] = items;
        } else {
            out[key] = unquote(rest);
        }
    }
    return out;
}

const ZENODO_LICENSES = { MIT: 'mit', 'Apache-2.0': 'apache-2.0', 'GPL-3.0': 'gpl-3.0', 'BSD-3-Clause': 'bsd-3-clause' };

/** The day a version was released: CITATION.cff's own, today for another version. */
export function releaseDate(citation, version, today = new Date()) {
    if (citation.version === version && /^\d{4}-\d{2}-\d{2}$/.test(citation['date-released'] || '')) return citation['date-released'];
    return today.toISOString().slice(0, 10);
}

/** The deposition metadata of one version. */
export function zenodoMetadata(citation, { version, date, tag }) {
    const repo = citation['repository-code'];
    const creators = (citation.authors || []).map((author) => {
        const creator = { name: [author['family-names'], author['given-names']].filter(Boolean).join(', ') };
        if (author.affiliation) creator.affiliation = author.affiliation;
        const orcid = /(\d{4}-\d{4}-\d{4}-\d{3}[\dX])/.exec(author.orcid || '');
        if (orcid) creator.orcid = orcid[1];
        return creator;
    });
    const escape = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const notes = repo && tag ? `${repo}/releases/tag/${tag}` : '';
    const description = [
        `<p>${escape(citation.abstract || citation.title)}</p>`,
        citation.url ? `<p>Web version: <a href="${escape(citation.url)}">${escape(citation.url)}</a></p>` : '',
        notes ? `<p>Release notes: <a href="${escape(notes)}">${escape(notes)}</a></p>` : '',
    ].filter(Boolean).join('\n');
    const metadata = {
        upload_type: 'software',
        title: citation.title,
        version,
        publication_date: date,
        creators,
        description,
        access_right: 'open',
        license: ZENODO_LICENSES[citation.license] || String(citation.license || '').toLowerCase(),
        keywords: Array.isArray(citation.keywords) ? citation.keywords : [],
    };
    if (notes) {
        metadata.related_identifiers = [
            { identifier: notes, relation: 'isSupplementTo', resource_type: 'software', scheme: 'url' },
        ];
    }
    return metadata;
}

// ── Zenodo ────────────────────────────────────────────────────────────────
// Zenodo's traffic filter answers 403, before it looks at the token, to a client
// that only says "node" — what Node's fetch sends by itself.
const USER_AGENT = 'zenodo-publish-script/1.0';
const LIST_PAGE_SIZE = 100;
const LIST_MAX_PAGES = 20;
/** An answer that is not JSON — an HTML page of the filter — as one line. */
const plainText = body => String(body || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
export function zenodoClient({ baseUrl, token, fetchImpl = globalThis.fetch }) {
    const api = String(baseUrl || 'https://zenodo.org').replace(/\/+$/, '');
    const request = async (method, url, { json, body, headers = {} } = {}) => {
        const target = /^https?:/.test(url) ? url : `${api}${url}`;
        const init = { method, headers: { Authorization: `Bearer ${token}`, 'User-Agent': USER_AGENT, ...headers } };
        if (json !== undefined) {
            init.body = JSON.stringify(json);
            init.headers['Content-Type'] = 'application/json';
        } else if (body !== undefined) {
            init.body = body;
            init.headers['Content-Type'] = 'application/octet-stream';
        }
        const response = await fetchImpl(target, init);
        const text = await response.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { data = text; }
        if (!response.ok) {
            // Zenodo's message alone is "A validation error occurred."; which
            // field and why are in `errors`.
            const fields = Array.isArray(data?.errors)
                ? data.errors.map(e => `${e.field || '?'}: ${[].concat(e.messages || e.message || []).join(' ')}`).join('; ')
                : '';
            const message = typeof data === 'object' && data ? (data.message || JSON.stringify(data)) : plainText(data);
            const detail = fields ? `${message} (${fields})` : message;
            throw new Error(`Zenodo ${method} ${target.replace(api, '')} → ${response.status}: ${detail}`.slice(0, 600));
        }
        return data;
    };
    return {
        // Zenodo refuses a page of more than 100 (25 without a token) with a
        // 400, so the owner's uploads are read page by page.
        list: async () => {
            const all = [];
            for (let page = 1; page <= LIST_MAX_PAGES; page++) {
                const batch = (await request('GET', `/api/deposit/depositions?size=${LIST_PAGE_SIZE}&page=${page}&sort=mostrecent`)) || [];
                all.push(...batch);
                if (batch.length < LIST_PAGE_SIZE) break;
            }
            return all;
        },
        get: id => request('GET', `/api/deposit/depositions/${id}`),
        getUrl: url => request('GET', url),
        create: () => request('POST', '/api/deposit/depositions', { json: {} }),
        newVersion: id => request('POST', `/api/deposit/depositions/${id}/actions/newversion`),
        deleteFile: (id, fileId) => request('DELETE', `/api/deposit/depositions/${id}/files/${fileId}`),
        upload: (bucket, name, bytes) => request('PUT', `${bucket}/${encodeURIComponent(name)}`, { body: bytes }),
        update: (id, metadata) => request('PUT', `/api/deposit/depositions/${id}`, { json: { metadata } }),
        publish: id => request('POST', `/api/deposit/depositions/${id}/actions/publish`),
    };
}

const published = d => d?.submitted === true || d?.state === 'done';

/**
 * Publish one version. Returns { status: 'published'|'exists', doi, conceptdoi, url }.
 *
 * @param {object} options
 * @param {ReturnType<typeof zenodoClient>} options.client
 * @param {object} options.metadata from zenodoMetadata
 * @param {{ name: string, bytes: Uint8Array }[]} options.files
 * @param {string|number} [options.recordId] a published version of the record
 * @param {(line: string) => void} [options.log]
 */
export async function publishVersion({ client, metadata, files, recordId, log = () => {} }) {
    if (!files.length) throw new Error('Nothing to upload.');
    const mine = (await client.list()) || [];
    const sameTitle = mine.filter(d => d?.metadata?.title === metadata.title || d?.title === metadata.title);

    // This version is already archived: say so, do not make a second one.
    const done = sameTitle.find(d => published(d) && d.metadata?.version === metadata.version);
    if (done) {
        log(`Version ${metadata.version} is already on Zenodo: ${done.doi}`);
        return { status: 'exists', doi: done.doi, conceptdoi: done.conceptdoi, url: done.links?.html || '' };
    }

    // The draft to fill: one left by an earlier run that stopped before
    // publishing, a new version of the record, or the record's first version.
    let draft = sameTitle.find(d => !published(d));
    const base = recordId
        ? await client.get(recordId)
        : sameTitle.find(published);
    if (draft) {
        log(`Reusing the unpublished draft ${draft.id}.`);
    } else if (base) {
        log(`Adding a new version to the record of ${base.doi || base.id}.`);
        const response = await client.newVersion(base.id);
        draft = await client.getUrl(response.links.latest_draft);
    } else {
        log('No record yet: creating its first version.');
        draft = await client.create();
    }

    // A new version starts with the files of the one before: they go first.
    for (const file of draft.files || []) await client.deleteFile(draft.id, file.id);
    for (const file of files) {
        log(`Uploading ${file.name} (${file.bytes.length} bytes).`);
        await client.upload(draft.links.bucket, file.name, file.bytes);
    }
    await client.update(draft.id, metadata);
    const result = await client.publish(draft.id);
    log(`Published: ${result.doi} (all versions: ${result.conceptdoi}).`);
    return { status: 'published', doi: result.doi, conceptdoi: result.conceptdoi, url: result.links?.html || '' };
}

// ── Command line ──────────────────────────────────────────────────────────
async function main(argv) {
    const args = argv.slice(2);
    const tagIndex = args.indexOf('--tag');
    const tag = tagIndex >= 0 ? args[tagIndex + 1] : '';
    const paths = args.filter((arg, i) => arg !== '--tag' && i !== tagIndex + 1);
    if (!/^v\d+\.\d+\.\d+$/.test(tag || '')) throw new Error(`A release tag such as v1.0.0 is required (got "${tag || ''}").`);
    const output = (key, value) => {
        if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
    };
    const token = process.env.ZENODO_TOKEN || '';
    if (!token) {
        console.log('ZENODO_TOKEN is not set: the release is not archived on Zenodo.');
        output('status', 'skipped');
        return;
    }
    const citation = readCitation(readFileSync(new URL('../CITATION.cff', import.meta.url), 'utf8'));
    const metadata = zenodoMetadata(citation, {
        version: tag.slice(1),
        date: releaseDate(citation, tag.slice(1)),
        tag,
    });
    const files = paths.map((path) => {
        if (!statSync(path).isFile()) throw new Error(`Not a file: ${path}`);
        return { name: basename(path), bytes: readFileSync(path) };
    });
    const client = zenodoClient({ baseUrl: process.env.ZENODO_URL, token });
    const result = await publishVersion({
        client, metadata, files, recordId: process.env.ZENODO_RECORD_ID || undefined, log: line => console.log(line),
    });
    output('status', result.status);
    output('doi', result.doi || '');
    output('conceptdoi', result.conceptdoi || '');
    output('url', result.url || '');
}

if (import.meta.url === `file://${process.argv[1]}`) {
    main(process.argv).catch((err) => {
        console.error(err?.message || err);
        process.exit(1);
    });
}
