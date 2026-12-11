/**
 * Debug helper for a kept harness folder (KEEP_N8N_FOLDER=1): prints each execution and,
 * for the ids given, every node's output (truncated). Development only.
 *   node inspect-executions.mjs <n8n-user-folder> <n8n-runtime-dir> [executionId …]
 */
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

const [, , folder, runtimeDir, ...ids] = process.argv;
const { parse } = createRequire(`${runtimeDir}/node_modules/n8n/package.json`)('flatted');
const db = new DatabaseSync(`${folder}/.n8n/database.sqlite`, { readOnly: true });
const rows = db
  .prepare(
    'SELECT e.id, e.workflowId, e.status, e.mode, d.data FROM execution_entity e LEFT JOIN execution_data d ON d.executionId = e.id ORDER BY e.id',
  )
  .all();
for (const r of rows) {
  const data = r.data ? parse(r.data) : null;
  const err = data?.resultData?.error?.message;
  console.log(r.id, r.workflowId, r.mode, r.status, err ? `ERROR: ${err}` : '');
  if (!ids.includes(String(r.id)) || !data) continue;
  for (const [node, runs] of Object.entries(data.resultData.runData)) {
    for (const run of runs) {
      const out = run.error
        ? `ERROR ${run.error.message}`
        : JSON.stringify(run.data?.main?.map((b) => b?.map((i) => i.json)));
      console.log(`   ${node}: ${String(out).slice(0, 500)}`);
    }
  }
}
