// Serves dictionary images straight from the archive; nothing is extracted to disk.
// Archive handles are cached and bounded so file descriptors don't leak.

const path = require('path');
const zip = require('./zip.js');
const { logf } = require('./log.js');

/** MIME types for what dictionaries actually ship. */
const TYPES = {
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.avif': 'image/avif', '.bmp': 'image/bmp',
};

// Enough for a scroll through a few dictionaries without reopening archives.
const MAX_OPEN = 3;
const open = new Map();   // label -> archive handle, most recent last

/** The archive for a dictionary, opened at most once until the set changes. */
function archiveFor(label, dictionaries) {
  const hit = open.get(label);
  if (hit) return hit;
  const entry = dictionaries.installed().find((d) => d.label === label);
  if (!entry) return null;
  let archive;
  try {
    archive = zip.open(path.join(dictionaries.DICTS_DIR, entry.file));
  } catch (e) {
    logf(`[media] cannot open ${entry.file}: ${e.message}`);
    return null;
  }
  open.set(label, archive);
  while (open.size > MAX_OPEN) {
    const oldest = open.keys().next().value;
    try { open.get(oldest).close(); } catch { /* already closed */ }
    open.delete(oldest);
  }
  return archive;
}

/** Drop every open archive. Called whenever the installed set changes. */
function forget() {
  for (const archive of open.values()) {
    try { archive.close(); } catch { /* already closed */ }
  }
  open.clear();
}

// Answer one yomi-media://media/<dictionary>/<path> request. The path is only
// looked up in the archive's directory, never on the filesystem.
function serve(url, dictionaries) {
  // Split before decoding: a label containing a slash arrives as one %2F segment.
  const parts = new URL(url).pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const label = parts.shift();
  const name = parts.join('/');
  if (!label || !name) return new Response('bad media path', { status: 400 });

  const archive = archiveFor(label, dictionaries);
  if (!archive) return new Response('no such dictionary', { status: 404 });
  let bytes;
  try {
    bytes = archive.read(name);
  } catch {
    // Missing entry or unsupported compression.
    return new Response('no such image', { status: 404 });
  }
  return new Response(bytes, {
    status: 200,
    headers: {
      'content-type': TYPES[path.extname(name).toLowerCase()] || 'application/octet-stream',
      // The archive is the only copy; a rebuild does not change its images.
      'cache-control': 'max-age=3600',
    },
  });
}

module.exports = { serve, forget, SCHEME: 'yomi-media' };
