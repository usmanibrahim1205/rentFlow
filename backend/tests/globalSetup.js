import { MongoMemoryReplSet } from 'mongodb-memory-server';

/**
 * Starts one throwaway single-node MongoDB *replica set* for the whole test
 * run (multi-document transactions require a replica set). Each test file then
 * uses its own database on it (see connectTestDatabase in helpers.js).
 * Tests never touch a development or production database.
 */
export default async function setup(project) {
  const replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    instanceOpts: [{ launchTimeout: 60_000 }],
  });
  project.provide('mongoUri', replSet.getUri());

  return async () => {
    await replSet.stop();
  };
}
