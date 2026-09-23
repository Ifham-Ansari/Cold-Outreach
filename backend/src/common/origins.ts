/** Frontend URLs allowed to call the API and open a socket. "https://app.vercel.app/" and "https://app.vercel.app" must both match the browser's Origin. */
export function allowedOrigins(): string[] {
  return (process.env.FRONTEND_URL ?? 'http://localhost:3000').split(',').map((url) => url.trim().replace(/\/+$/, ''));
}
