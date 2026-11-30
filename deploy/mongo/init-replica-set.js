// RentFlow — first-start initialisation of the self-hosted MongoDB (Phase 10D).
// PREPARED, NOT YET EXECUTED. Run by the official mongo image only when the data
// volume is empty (docker-entrypoint-initdb.d). It:
//   1. initiates a SINGLE-NODE replica set (rs0) so multi-document transactions work.
//      This is NOT high availability: one server, one copy of the data;
//   2. creates the application user with readWrite on the application database only.
// Credentials come from deploy/env/mongo.env (never from this file).
/* global db, rs, process, sleep */
try {
  rs.initiate({ _id: 'rs0', members: [{ _id: 0, host: 'mongo:27017' }] });
} catch (error) {
  if (!String(error).includes('already initialized')) throw error;
}
for (let i = 0; i < 60 && !db.hello().isWritablePrimary; i += 1) sleep(500);

const appDb = process.env.RENTFLOW_DB_NAME || 'rentflow';
db.getSiblingDB(appDb).createUser({
  user: process.env.RENTFLOW_DB_USER,
  pwd: process.env.RENTFLOW_DB_PASSWORD,
  roles: [{ role: 'readWrite', db: appDb }],
});
