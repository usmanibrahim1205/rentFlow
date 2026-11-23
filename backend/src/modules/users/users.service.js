import { hashPassword } from '../auth/password.js';
import { ApiError } from '../../utils/ApiError.js';
import { User } from './user.model.js';

const emailInUse = () =>
  new ApiError(409, 'EMAIL_IN_USE', 'An account with this email address already exists');

/**
 * Creates a user with a hashed password. Callers decide the role:
 * public registration always passes 'customer'; only the development
 * bootstrap script passes 'vendor'.
 */
export async function createUser({ email, fullName, password }, role) {
  if (await User.exists({ email })) throw emailInUse();

  try {
    return await User.create({
      email,
      fullName,
      passwordHash: await hashPassword(password),
      role,
    });
  } catch (error) {
    // Two simultaneous registrations can both pass the check above.
    if (error?.code === 11000) throw emailInUse();
    throw error;
  }
}
