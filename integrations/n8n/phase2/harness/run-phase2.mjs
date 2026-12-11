/**
 * Automation Phase 2 — REAL n8n execution tests (isolated; simulated providers only).
 *
 *   node integrations/n8n/phase2/harness/run-phase2.mjs <n8n-runtime-dir> <out.json> [scenario …]
 *
 * <n8n-runtime-dir>: a folder OUTSIDE the repository where `npm install n8n@2.49.6
 * --ignore-scripts` (then `npm rebuild sqlite3`) was run. See docs/AUTOMATION-N8N-PHASE2.md.
 *
 * Every scenario drives the real n8n engine (webhooks, schedules, sub-workflows, Crypto, Data
 * Table and HTTP Request nodes) against the real RentFlow API on a throw-away database, and
 * records what RentFlow, the simulator and n8n's execution log observed. Nothing reaches a real
 * provider; no real customer data exists in this database.
 */
import { writeFileSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { startEnvironment, sleep, until } from './environment.mjs';
import { scenarios } from './scenarios.mjs';

const [, , runtimeDir, outFile, ...only] = process.argv;
if (!runtimeDir || !outFile)
  throw new Error('Usage: run-phase2.mjs <n8n-runtime-dir> <out.json> [scenario…]');

const report = {
  startedAt: new Date().toISOString(),
  n8nVersion: JSON.parse(readFileSync(`${runtimeDir}/node_modules/n8n/package.json`, 'utf8'))
    .version,
  node: process.version,
  database: 'n8n: SQLite (isolated temp folder); RentFlow: in-memory MongoDB replica set',
  scenarios: [],
};
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
let ctx;
try {
  log('starting isolated environment…');
  ctx = await startEnvironment({ runtimeDir, log });
  log('environment ready');
  const shared = {};
  for (const scenario of scenarios) {
    if (only.length && !only.includes(scenario.name)) continue;
    const started = Date.now();
    const entry = {
      name: scenario.name,
      title: scenario.title,
      verifies: scenario.verifies,
      checks: [],
      ok: true,
    };
    const check = (label, pass, detail) => {
      entry.checks.push({ label, pass: Boolean(pass), ...(detail !== undefined && { detail }) });
      if (!pass) entry.ok = false;
    };
    const execBefore = ctx.executions().length;
    log(`▶ ${scenario.name}`);
    try {
      entry.observed = await scenario.run({ ...ctx, check, log, sleep, until, shared });
    } catch (error) {
      entry.ok = false;
      entry.error = String(error?.stack ?? error).slice(0, 1500);
    }
    const execs = ctx.executions().slice(execBefore);
    entry.n8nExecutions = summariseExecutions(execs, ctx.ids);
    entry.durationMs = Date.now() - started;
    report.scenarios.push(entry);
    log(
      `${entry.ok ? '✔' : '✘'} ${scenario.name} (${entry.checks.filter((c) => c.pass).length}/${entry.checks.length})${entry.error ? ` ERROR ${entry.error.split('\n')[0]}` : ''}`,
    );
    for (const c of entry.checks.filter((x) => !x.pass))
      log(`   ✘ ${c.label} ${JSON.stringify(c.detail ?? '')}`);
    writeFileSync(outFile, JSON.stringify(report, null, 2));
  }
} catch (error) {
  report.fatal = String(error?.stack ?? error);
  log('FATAL', report.fatal);
} finally {
  report.finishedAt = new Date().toISOString();
  report.summary = {
    scenarios: report.scenarios.length,
    passed: report.scenarios.filter((s) => s.ok).length,
    checks: report.scenarios.reduce((n, s) => n + s.checks.length, 0),
    checksPassed: report.scenarios.reduce((n, s) => n + s.checks.filter((c) => c.pass).length, 0),
  };
  writeFileSync(outFile, JSON.stringify(report, null, 2));
  if (ctx) {
    await ctx.stop().catch(() => {});
    if (!process.env.KEEP_N8N_FOLDER) ctx.cleanupN8nFolder();
    else log(`n8n folder kept: ${ctx.userFolder}`);
  }
  log(`summary: ${JSON.stringify(report.summary)}`);
  process.exit(report.fatal || report.summary.passed !== report.summary.scenarios ? 1 : 0);
}

function summariseExecutions(rows, ids) {
  const name = Object.fromEntries(Object.entries(ids).map(([k, v]) => [v, k]));
  const by = {};
  for (const r of rows) {
    const key = `${name[r.workflowId] ?? r.workflowId}:${r.mode}:${r.status}`;
    by[key] = (by[key] ?? 0) + 1;
  }
  return { count: rows.length, byWorkflowModeStatus: by };
}
