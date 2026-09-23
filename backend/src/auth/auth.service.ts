import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';

const TOKEN_TTL_SECONDS = 12 * 60 * 60;

@Injectable()
export class AuthService {
  private readonly logger = new Logger('Auth');

  login(username: string, password: string) {
    const expectedUsername = process.env.AUTH_USERNAME;
    const expectedPassword = process.env.AUTH_PASSWORD;
    const secret = process.env.AUTH_SECRET;

    if (!expectedUsername || !expectedPassword || !secret) {
      throw new UnauthorizedException('Authentication is not configured.');
    }

    if (!matches(username, expectedUsername) || !matches(password, expectedPassword)) {
      this.logger.warn(`Failed login attempt for "${username}"`);
      throw new UnauthorizedException('Invalid username or password.');
    }

    this.logger.log(`Signed in as "${username}"`);
    const expiresAt = Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS;
    const payload = `${expectedUsername}.${expiresAt}`;
    return { token: `${payload}.${this.sign(payload, secret)}`, expiresAt };
  }

  verify(authorization?: string) {
    const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : '';
    const [username, expiresAt, signature, ...extra] = token.split('.');
    const secret = process.env.AUTH_SECRET;
    if (!username || !expiresAt || !signature || extra.length || !secret) return false;

    const expectedUsername = process.env.AUTH_USERNAME;
    const payload = `${username}.${expiresAt}`;
    return (
      username === expectedUsername &&
      Number(expiresAt) > Math.floor(Date.now() / 1000) &&
      matches(signature, this.sign(payload, secret))
    );
  }

  private sign(payload: string, secret: string) {
    return createHmac('sha256', secret).update(payload).digest('base64url');
  }
}

function matches(value: string, expected: string) {
  const actual = Buffer.from(value);
  const target = Buffer.from(expected);
  return actual.length === target.length && timingSafeEqual(actual, target);
}