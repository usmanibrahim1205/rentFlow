import os from 'node:os';
import path from 'node:path';

// Phase 10D demonstration walkthrough (own port).
export const DEMO_PORT = 5330;
export const DEMO_URL = `http://localhost:${DEMO_PORT}`;
// The seed's generated password for this throwaway run (removed when the server stops).
export const DEMO_SECRET_FILE = path.join(os.tmpdir(), 'rentflow-demo-walkthrough.json');
