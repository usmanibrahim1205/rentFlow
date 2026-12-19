import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Storage boundary for product images.
 *
 * Any implementation must provide:
 *   save(buffer, extension) -> Promise<key>   store bytes, return a generated key
 *   remove(key)             -> Promise<void>  delete (missing files are ignored)
 *   urlFor(key)             -> string         public URL/path for the key
 *
 * MongoDB stores only keys and metadata. To move to object storage (S3, R2,
 * GCS, a CDN…) in production, implement these three functions and pass the new
 * adapter to createApp(); nothing else in the application changes.
 *
 * This adapter writes to a local directory served by Express at `publicPath`.
 */

// Keys are always server-generated: a UUID plus an allowlisted extension.
const KEY_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/;

export function isValidImageKey(key) {
  return typeof key === 'string' && KEY_PATTERN.test(key);
}

/** Same key shape with a different extension allowlist (e.g. private PDF receipts). */
const keyPatternFor = (extensions) =>
  new RegExp(
    `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(${extensions.join('|')})$`,
  );

export function createLocalImageStorage({
  directory,
  publicPath = '/uploads/equipment',
  extensions = null,
}) {
  const root = path.resolve(directory);
  const isValidKey = extensions
    ? (key) => typeof key === 'string' && keyPatternFor(extensions).test(key)
    : isValidImageKey;

  // Resolves a key inside the root directory, refusing anything that is not a
  // generated key (so no "../" traversal or unexpected names can reach the disk).
  function fileFor(key) {
    if (!isValidKey(key)) throw new Error('Invalid image key');
    const file = path.join(root, key);
    if (path.dirname(file) !== root) throw new Error('Invalid image key');
    return file;
  }

  return {
    directory: root,
    publicPath,

    async save(buffer, extension) {
      const key = `${randomUUID()}.${extension}`;
      await mkdir(root, { recursive: true });
      await writeFile(fileFor(key), buffer, { flag: 'wx' }); // never overwrite
      return key;
    },

    async remove(key) {
      await rm(fileFor(key), { force: true });
    },

    urlFor(key) {
      return `${publicPath}/${key}`;
    },

    /** Absolute file path (local adapter only) — used to stream private files. */
    pathFor(key) {
      return fileFor(key);
    },
  };
}
