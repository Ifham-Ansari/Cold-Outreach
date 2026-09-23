import './load-env.js';
import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { logLevels, requestLogger } from './common/logging.js';
import { allowedOrigins } from './common/origins.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { logger: logLevels() });
  app.use(requestLogger);
  app.setGlobalPrefix('api');
  app.enableCors({ origin: allowedOrigins() });
  // On Ctrl+C or a restart, running campaigns stop before their next email and carry on when the server is back.
  app.enableShutdownHooks();
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));

  const port = Number(process.env.PORT ?? 4000);
  await app.listen(port);
  new Logger('Bootstrap').log(
    `Cold Outreach API running on http://localhost:${port}/api (log level: ${process.env.LOG_LEVEL ?? 'log'})`,
  );
}

// Not awaited: on Vercel, app.listen() is intercepted and its promise never
// resolves, and Vercel waits for this module to finish loading before it
// serves requests. A top-level `await` here makes every request time out.
void bootstrap();
