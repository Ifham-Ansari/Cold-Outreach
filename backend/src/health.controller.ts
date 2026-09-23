import { Controller, Get, Logger, SetMetadata } from '@nestjs/common';
import { IS_PUBLIC_KEY } from './auth/auth.guard.js';
import { pingDatabase } from './common/database.js';

const REQUIRED_ENV = [
  'MONGODB_URI',
  'AUTH_USERNAME',
  'AUTH_PASSWORD',
  'AUTH_SECRET',
  'ENCRYPTION_KEY',
  'FRONTEND_URL',
  'BLOB_READ_WRITE_TOKEN',
];

/** Open GET /api/health after deploying to check the environment variables and the database connection. */
@Controller('health')
export class HealthController {
  @Get()
  @SetMetadata(IS_PUBLIC_KEY, true)
  async check() {
    const missingEnv = REQUIRED_ENV.filter((name) => !process.env[name]);
    let database = 'connected';
    try {
      await pingDatabase();
    } catch (err) {
      new Logger('Health').error(`Database ping failed: ${(err as Error).message}`);
      database = 'unreachable (check MONGODB_URI and Atlas Network Access)';
    }
    return { ok: missingEnv.length === 0 && database === 'connected', missingEnv, database };
  }
}
