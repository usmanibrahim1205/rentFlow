/**
 * Phase 10D — investigation of the Phase 10B observation "one of two concurrent
 * `n8n execute` CLI processes exited with code 1". Development tool only.
 *
 *   node integrations/n8n/local-verify/concurrency-probe.mjs <n8n-runtime-dir> <out.json> [rounds]
 *
 * Isolates n8n from RentFlow: a trivial workflow (Manual Trigger → No Op) is
 * imported into temporary n8n user folders, then executed with the n8n CLI:
 *   A. sequentially (baseline);
 *   B. two processes at once sharing ONE user folder (one SQLite database) — the
 *      Phase 10B situation;
 *   C. two processes at once, each with its OWN user folder;
 *   D. as B, but each process gets its own task-broker port (N8N_RUNNERS_BROKER_PORT),
 *      testing the cause found in C ("Task Broker's port 5679 is already in use").
 * Every exit code and the full process output are captured. No network
 * request leaves the machine (no RentFlow API, no provider).
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const [, , runtimeDir, outFile, roundsArg] = process.argv;
if (!runtimeDir || !outFile) {
  throw new Error('Usage: concurrency-probe.mjs <n8n-runtime-dir> <out.json> [rounds]');
}
const ROUNDS = Number(roundsArg ?? 6);
const N8N = path.join(runtimeDir, 'node_modules', 'n8n', 'bin', 'n8n');
const WORKFLOW_ID = 'probe10d00000001';
const workflow = {
  id: WORKFLOW_ID,
  name: 'RentFlow 10D concurrency probe',
  active: false,
  nodes: [
    {
      id: 'a1',
      name: 'Start',
      type: 'n8n-nodes-base.manualTrigger',
      typeVersion: 1,
      position: [0, 0],
      parameters: {},
    },
    {
      id: 'a2',
      name: 'Nothing',
      type: 'n8n-nodes-base.noOp',
      typeVersion: 1,
      position: [220, 0],
      parameters: {},
    },
  ],
  connections: { Start: { main: [[{ node: 'Nothing', type: 'main', index: 0 }]] } },
  settings: {},
};

const folders = [];
async function userFolder() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rentflow-n8n-probe-'));
  folders.push(dir);
  const file = path.join(dir, 'probe.json');
  writeFileSync(file, JSON.stringify(workflow));
  const key = randomBytes(24).toString('hex');
  const imported = await run(dir, key, ['import:workflow', `--input=${file}`]);
  if (imported.code !== 0) throw new Error(`import failed: ${imported.out}`);
  return { dir, key };
}

function run(dir, key, args, extraEnv = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [N8N, ...args], {
      env: {
        ...process.env,
        N8N_USER_FOLDER: dir,
        N8N_ENCRYPTION_KEY: key,
        N8N_DIAGNOSTICS_ENABLED: 'false',
        N8N_PERSONALIZATION_ENABLED: 'false',
        N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
        ...extraEnv,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('exit', (code) => resolve({ code, ms: Date.now() - started, out }));
  });
}

const execute = (f, extraEnv) => run(f.dir, f.key, ['execute', `--id=${WORKFLOW_ID}`], extraEnv);
const summary = (r) => ({
  code: r.code,
  ms: r.ms,
  // Keep the useful part of failures; successful output is long and repetitive.
  ...(r.code !== 0 && {
    output: r.out
      .split('\n')
      .filter((l) => l.trim())
      .slice(-25),
  }),
});

const report = {
  n8n: null,
  rounds: ROUNDS,
  platform: `${process.platform} ${os.release()}`,
  node: process.version,
};
report.n8n = (await run(os.tmpdir(), 'x'.repeat(48), ['--version'])).out.trim().split('\n').at(-1);

const shared = await userFolder();
report.A_sequential = [];
for (let i = 0; i < ROUNDS; i += 1) report.A_sequential.push(summary(await execute(shared)));

report.B_concurrent_shared_folder = [];
for (let i = 0; i < ROUNDS; i += 1) {
  const pair = await Promise.all([execute(shared), execute(shared)]);
  report.B_concurrent_shared_folder.push(pair.map(summary));
}

const one = await userFolder();
const two = await userFolder();
report.C_concurrent_separate_folders = [];
for (let i = 0; i < ROUNDS; i += 1) {
  const pair = await Promise.all([execute(one), execute(two)]);
  report.C_concurrent_separate_folders.push(pair.map(summary));
}

report.D_concurrent_shared_folder_distinct_broker_ports = [];
for (let i = 0; i < ROUNDS; i += 1) {
  const pair = await Promise.all([
    execute(shared, { N8N_RUNNERS_BROKER_PORT: String(5701 + i * 2) }),
    execute(shared, { N8N_RUNNERS_BROKER_PORT: String(5702 + i * 2) }),
  ]);
  report.D_concurrent_shared_folder_distinct_broker_ports.push(pair.map(summary));
}

const failures = (list) => list.flat().filter((r) => r.code !== 0).length;
report.totals = {
  A: `${failures(report.A_sequential)} failed of ${ROUNDS}`,
  B: `${failures(report.B_concurrent_shared_folder)} failed of ${ROUNDS * 2}`,
  C: `${failures(report.C_concurrent_separate_folders)} failed of ${ROUNDS * 2}`,
  D: `${failures(report.D_concurrent_shared_folder_distinct_broker_ports)} failed of ${ROUNDS * 2}`,
};
writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report.totals));
for (const dir of folders) await rm(dir, { recursive: true, force: true }).catch(() => {});
