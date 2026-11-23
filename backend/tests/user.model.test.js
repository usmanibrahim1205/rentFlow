import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Session } from '../src/modules/auth/session.model.js';
import { User } from '../src/modules/users/user.model.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';

beforeAll(connectTestDatabase);
afterAll(dropTestDatabase);

const valid = () => ({
  email: 'Model.Test@Example.TEST',
  fullName: 'Model Test',
  passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$placeholder$placeholder',
});

describe('User model', () => {
  it('normalises email and applies defaults', async () => {
    const user = await User.create(valid());
    expect(user.email).toBe('model.test@example.test');
    expect(user.role).toBe('customer');
    expect(user.status).toBe('active');
    expect(user.createdAt).toBeInstanceOf(Date);
    expect(user.updatedAt).toBeInstanceOf(Date);
  });

  it('enforces a unique email index', async () => {
    const indexes = await User.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: { email: 1 }, unique: true })]),
    );
    await expect(User.create(valid())).rejects.toMatchObject({ code: 11000 });
  });

  it('rejects unknown roles and statuses', async () => {
    await expect(
      User.create({ ...valid(), email: 'r@example.test', role: 'admin' }),
    ).rejects.toThrow(/role/);
    await expect(
      User.create({ ...valid(), email: 's@example.test', status: 'banned' }),
    ).rejects.toThrow(/status/);
  });

  it('does not load or serialise the password hash by default', async () => {
    const user = await User.findOne({ email: 'model.test@example.test' });
    expect(user.passwordHash).toBeUndefined();

    const withHash = await User.findOne({ email: 'model.test@example.test' }).select(
      '+passwordHash',
    );
    expect(withHash.passwordHash).toMatch(/^\$argon2id\$/);
    const json = withHash.toJSON();
    expect(json.passwordHash).toBeUndefined();
    expect(json._id).toBeUndefined();
    expect(json.id).toBe(withHash.id);
  });
});

describe('Session model', () => {
  it('expires documents automatically through a TTL index', async () => {
    const indexes = await Session.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: { expiresAt: 1 }, expireAfterSeconds: 0 }),
        expect.objectContaining({ key: { user: 1 } }),
      ]),
    );
  });
});
