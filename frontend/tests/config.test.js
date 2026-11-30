import { describe, expect, it } from 'vitest';
import { resolveApiBaseUrl } from '../src/lib/config.js';

describe('API base URL (Phase 10D same-origin deployment)', () => {
  it('resolves a relative base against the page origin', () => {
    expect(resolveApiBaseUrl('/api/v1', 'https://rentals.example.app')).toBe(
      'https://rentals.example.app/api/v1',
    );
  });

  it('keeps an absolute base (separate API origin) and trims trailing slashes', () => {
    expect(resolveApiBaseUrl('http://localhost:5000/api/v1/', 'http://localhost:5173')).toBe(
      'http://localhost:5000/api/v1',
    );
  });

  it('defaults to the development API in tests and development builds', () => {
    expect(resolveApiBaseUrl(undefined, 'http://localhost:5173')).toBe(
      'http://localhost:5000/api/v1',
    );
  });
});
