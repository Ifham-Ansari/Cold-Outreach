import './load-env.js';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api');
  app.enableCors({
    // "https://app.vercel.app/" and "https://app.vercel.app" must both match the browser's Origin.
    origin: (process.env.FRONTEND_URL ?? 'http://localhost:3000')
      .split(',')
      .map((url) => url.trim().replace(/\/+$/, '')),
  });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));

  const port = Number(process.env.PORT ?? 4000);
  await app.listen(port);
  console.log(`Cold Outreach API running on http://localhost:${port}/api`);
}

// Not awaited: on Vercel, app.listen() is intercepted and its promise never
// resolves, and Vercel waits for this module to finish loading before it
// serves requests. A top-level `await` here makes every request time out.
void bootstrap();
