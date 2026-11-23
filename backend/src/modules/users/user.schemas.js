import { z } from 'zod';

// Control characters and angle brackets have no place in a person's name.
const UNSAFE_NAME_CHARS = /[\p{Cc}\p{Cf}<>]/u;

export const emailSchema = z
  .string({ error: 'Email is required' })
  .trim()
  .toLowerCase()
  .max(254, 'Email is too long')
  .pipe(z.email({ error: 'Enter a valid email address' }));

// No trimming: whitespace is a legitimate part of a password.
// The upper bound keeps Argon2 hashing cost predictable.
export const newPasswordSchema = z
  .string({ error: 'Password is required' })
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters');

export const fullNameSchema = z
  .string({ error: 'Full name is required' })
  .trim()
  .transform((value) => value.replace(/\s+/g, ' '))
  .pipe(
    z
      .string()
      .min(2, 'Full name must be at least 2 characters')
      .max(100, 'Full name must be at most 100 characters')
      .refine((value) => !UNSAFE_NAME_CHARS.test(value), 'Full name contains invalid characters'),
  );

export const registerSchema = z.strictObject({
  fullName: fullNameSchema,
  email: emailSchema,
  password: newPasswordSchema,
});

export const loginSchema = z.strictObject({
  email: emailSchema,
  password: z.string({ error: 'Password is required' }).min(1, 'Password is required').max(128),
  // Which sign-in form was used. Not trusted as a role: it only narrows which
  // accounts may sign in through that form.
  portal: z.enum(['customer', 'vendor']).default('customer'),
});

export const updateProfileSchema = z.strictObject({
  fullName: fullNameSchema,
});
