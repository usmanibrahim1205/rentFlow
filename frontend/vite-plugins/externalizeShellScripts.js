import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Moves the inline <script> blocks of the prerendered SPA shell into files.
 *
 * TanStack Start writes small inline scripts into the shell (router bootstrap data and
 * scroll restoration). The Express backend serves the app with Helmet's default
 * Content-Security-Policy (`script-src 'self'`), which blocks inline scripts, so each
 * one is written to the client assets directory and referenced in its place. Classic
 * external scripts run in document order exactly like the inline ones did.
 *
 * Runs after Start has built the client and prerendered the shell (`buildApp`, post).
 */
export default function externalizeShellScripts({ shell = 'index.html' } = {}) {
  return {
    name: 'rentflow:externalize-shell-scripts',
    apply: 'build',
    enforce: 'post',
    buildApp: {
      order: 'post',
      async handler(builder) {
        const client = builder.environments.client;
        const outDir = path.resolve(client.config.root, client.config.build.outDir);
        const file = path.join(outDir, shell);
        let html;
        try {
          html = await readFile(file, 'utf8');
        } catch {
          return; // no shell was prerendered (e.g. a partial build)
        }

        const written = [];
        const result = await replaceAsync(
          html,
          /<script(\s[^>]*)?>([\s\S]*?)<\/script>/g,
          async (tag, attrs = '', body) => {
            if (/\ssrc=/.test(attrs) || !body.trim()) return tag;
            const hash = createHash('sha256').update(body).digest('hex').slice(0, 10);
            const name = `${client.config.build.assetsDir}/shell-${hash}.js`;
            await writeFile(path.join(outDir, name), body);
            written.push(name);
            return `<script${attrs} src="/${name}"></script>`;
          },
        );

        if (written.length) {
          await writeFile(file, result);
          client.logger.info(`[rentflow] moved ${written.length} inline shell script(s) to files`);
        }
      },
    },
  };
}

async function replaceAsync(text, pattern, replacer) {
  const parts = [];
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    parts.push(text.slice(last, match.index), await replacer(...match));
    last = match.index + match[0].length;
  }
  parts.push(text.slice(last));
  return parts.join('');
}
