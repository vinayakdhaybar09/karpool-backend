import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { testDatabaseUrl } from './database-url.ts';

const DATABASE_URL = 'postgres://user:hidden-password@ep-x-pooler.example.test/app';
const JWT_SECRET = 'a-test-secret-that-is-long-enough-to-use';

describe('config', () => {
  it('reads good settings and uses defaults', () => {
    const config = loadConfig({
      NODE_ENV: 'development',
      DATABASE_URL,
      DATABASE_DIRECT_URL: '',
      JWT_SECRET,
    });
    expect(config).toMatchObject({ PORT: 4000, LOG_LEVEL: 'info' });
  });

  it('keeps full certificate checks', () => {
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: `${DATABASE_URL}?sslmode=require`,
      JWT_SECRET,
    });
    expect(config.DATABASE_URL).toContain('sslmode=verify-full');
  });

  it('names what is wrong without repeating values', () => {
    let message = '';
    try {
      loadConfig({
        PORT: 'many',
        DATABASE_URL: 'mysql://hidden-password@x',
        JWT_SECRET: 'hidden-password',
      });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('NODE_ENV: is missing');
    expect(message).toContain('PORT:');
    expect(message).toContain('DATABASE_URL:');
    expect(message).toContain('JWT_SECRET:');
    expect(message).not.toContain('hidden-password');
  });
});

describe('test database guard', () => {
  it('needs its own address', () => {
    expect(() => testDatabaseUrl({ DATABASE_URL })).toThrow(/TEST_DATABASE_URL/);
  });

  it('refuses the development database, also through the direct host', () => {
    const direct = DATABASE_URL.replace('-pooler', '');
    expect(() => testDatabaseUrl({ DATABASE_URL, TEST_DATABASE_URL: direct })).toThrow(
      /development database/,
    );
  });
});
