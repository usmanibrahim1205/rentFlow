import { MongoMemoryServer } from 'mongodb-memory-server';

/**
 * Starts one throwaway MongoDB server for the whole test run. Each test file
 * then uses its own database on it (see connectTestDatabase in helpers.js).
 * Tests never touch a development or production database.
 */
export default async function setup(project) {
  const mongod = await MongoMemoryServer.create({ instance: { launchTimeout: 60_000 } });
  project.provide('mongoUri', mongod.getUri());

  return async () => {
    await mongod.stop();
  };
}
