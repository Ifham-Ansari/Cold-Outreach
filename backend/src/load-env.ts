import { existsSync } from 'node:fs';

// Imported first from main.ts so every other module sees the values from .env.
if (existsSync('.env')) {
  process.loadEnvFile('.env');
}
