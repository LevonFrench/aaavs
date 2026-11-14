// Shared loopback boundary; never derive trust from an arbitrary Host.
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream';
export function loopbackHosts(req) {
  const port = req.socket?.localPort;
  return [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`];
}
export const hostAllowed = req => loopbackHosts(req).includes(req.headers.host);
export const originAllowed = req => hostAllowed(req) && loopbackHosts(req).some(host => req.headers.origin === `http://${host}`)
  && (!req.headers['sec-fetch-site'] || ['same-origin', 'none'].includes(req.headers['sec-fetch-site']));
export function safeUrl(req) {
  if (!hostAllowed(req)) return null;
  try {
    const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
    return url.origin === `http://${req.headers.host}` ? url : null;
  } catch { return null; }
}
export function pipeFile(file, res, options) {
  const source = createReadStream(file, options);
  pipeline(source, res, error => {
    if (error && error.code !== 'ERR_STREAM_PREMATURE_CLOSE' && error.code !== 'ECONNRESET') console.warn('aaavs: stream failed', error.code ?? error.name);
  });
  return source;
}
