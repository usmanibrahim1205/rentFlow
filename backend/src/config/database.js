import mongoose from 'mongoose';

// Reject query selectors (e.g. { $gt: '' }) smuggled in through user input,
// and only allow filtering on schema-defined fields.
mongoose.set('sanitizeFilter', true);
mongoose.set('strictQuery', true);

const READY_STATES = {
  0: 'disconnected',
  1: 'connected',
  2: 'connecting',
  3: 'disconnecting',
};

export async function connectDatabase(uri, { serverSelectionTimeoutMS = 5000 } = {}) {
  await mongoose.connect(uri, { serverSelectionTimeoutMS });
  return mongoose.connection;
}

export async function disconnectDatabase() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}

export function getDatabaseStatus() {
  const { readyState, name } = mongoose.connection;
  return {
    state: READY_STATES[readyState] ?? 'unknown',
    connected: readyState === 1,
    ...(readyState === 1 && { name }),
  };
}
