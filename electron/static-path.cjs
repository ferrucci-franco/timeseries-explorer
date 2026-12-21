'use strict';

const fsp = require('node:fs/promises');
const path = require('node:path');

// Inside the root, separator included: with a root of /app/dist, the sibling
// /app/dist-secret only starts with the same characters.
function isInside(root, target) {
  return target === root || target.startsWith(root + path.sep);
}

// Inside an ASAR archive (the packaged app's dist) there are no links on disk
// to follow, and the archive's own fs patch is the one thing to rely on there.
function isInAsar(filePath) {
  return /\.asar(?:[\\/]|$)/i.test(filePath);
}

/**
 * The file a request for `pathname` may be served from, under `staticRoot`.
 * The path is held inside the root as written, then — outside an ASAR — as
 * the file system resolves it, so a link in the folder cannot serve a file
 * from elsewhere on the disk. Returns { status: 200, path } or the status to
 * answer with: 400 for a path that does not decode, 403 outside the root,
 * 404 for nothing there.
 */
async function resolveStaticPath(staticRoot, pathname, { realpath = fsp.realpath } = {}) {
  let decoded;
  try {
    decoded = decodeURIComponent(String(pathname || '/'));
  } catch {
    return { status: 400 };
  }
  if (decoded.includes('\0')) return { status: 400 };
  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const root = path.resolve(staticRoot);
  const target = path.resolve(root, relative);
  if (!isInside(root, target)) return { status: 403 };
  if (isInAsar(root)) return { status: 200, path: target };

  let realRoot;
  let realTarget;
  try {
    realRoot = await realpath(root);
    realTarget = await realpath(target);
  } catch {
    return { status: 404 };
  }
  if (!isInside(realRoot, realTarget)) return { status: 403 };
  return { status: 200, path: realTarget };
}

module.exports = { isInAsar, isInside, resolveStaticPath };
