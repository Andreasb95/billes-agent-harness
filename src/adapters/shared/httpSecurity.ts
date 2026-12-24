import * as crypto from 'node:crypto';
import type * as http from 'node:http';

export const MAX_HTTP_BODY_BYTES = 5 * 1024 * 1024; // 5 MB

export class PayloadTooLargeError extends Error {
  readonly statusCode = 413;
  constructor(maxBytes: number = MAX_HTTP_BODY_BYTES) {
    super(`Request body exceeds maximum allowed size (${Math.round(maxBytes / (1024 * 1024))} MB).`);
    this.name = 'PayloadTooLargeError';
  }
}

export function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1';
}

function parseHostHeader(hostHeader: string): { hostname: string; port?: string } {
  const trimmed = hostHeader.trim();
  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    if (closeIdx !== -1) {
      const hostname = trimmed.slice(1, closeIdx).toLowerCase();
      const rest = trimmed.slice(closeIdx + 1);
      const port = rest.startsWith(':') ? rest.slice(1) : undefined;
      return { hostname, port };
    }
  }
  const colonIdx = trimmed.lastIndexOf(':');
  if (colonIdx !== -1 && trimmed.indexOf(':') === colonIdx) {
    return {
      hostname: trimmed.slice(0, colonIdx).toLowerCase(),
      port: trimmed.slice(colonIdx + 1),
    };
  }
  return { hostname: trimmed.toLowerCase() };
}

export function validateLocalRequestOriginAndHost(
  req: http.IncomingMessage,
  boundHost: string,
  boundPort: number
): { ok: true } | { ok: false; status: 403; error: string } {
  const loopbackOnly = isLoopbackHost(boundHost);
  const expectedPort = String(boundPort);

  const hostHeader = req.headers.host;
  if (typeof hostHeader === 'string' && hostHeader.trim()) {
    const parsedHost = parseHostHeader(hostHeader);
    if (loopbackOnly) {
      if (!isLoopbackHost(parsedHost.hostname)) {
        return { ok: false, status: 403, error: `Forbidden Host header: ${hostHeader}` };
      }
      if (parsedHost.port && parsedHost.port !== expectedPort) {
        return { ok: false, status: 403, error: `Forbidden Host port: ${hostHeader}` };
      }
    }
  }

  const originHeader = req.headers.origin;
  if (typeof originHeader === 'string' && originHeader.trim()) {
    let originUrl: URL;
    try {
      originUrl = new URL(originHeader);
    } catch {
      return { ok: false, status: 403, error: `Forbidden malformed Origin header: ${originHeader}` };
    }
    if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') {
      return { ok: false, status: 403, error: `Forbidden Origin protocol: ${originHeader}` };
    }
    if (loopbackOnly) {
      if (!isLoopbackHost(originUrl.hostname)) {
        return { ok: false, status: 403, error: `Forbidden cross-origin request from: ${originHeader}` };
      }
      const originPort = originUrl.port || (originUrl.protocol === 'https:' ? '443' : '80');
      if (originPort !== expectedPort) {
        return { ok: false, status: 403, error: `Forbidden cross-origin port from: ${originHeader}` };
      }
    }
  }

  return { ok: true };
}

export function timingSafeEqualToken(provided: string, expected: string): boolean {
  if (!provided || !expected) {
    return false;
  }
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

export function extractAuthToken(req: http.IncomingMessage, url?: URL): string | undefined {
  const customHeader = req.headers['x-billes-token'];
  if (typeof customHeader === 'string' && customHeader.trim()) {
    return customHeader.trim();
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }
  const queryToken = url?.searchParams.get('token');
  if (queryToken && queryToken.trim()) {
    return queryToken.trim();
  }
  return undefined;
}

export async function readBoundedBody(
  req: http.IncomingMessage,
  maxBytes: number = MAX_HTTP_BODY_BYTES
): Promise<string> {
  const contentLengthHeader = req.headers['content-length'];
  if (typeof contentLengthHeader === 'string') {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      req.resume();
      throw new PayloadTooLargeError(maxBytes);
    }
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > maxBytes) {
      throw new PayloadTooLargeError(maxBytes);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf-8');
}

export async function readJsonBodyBounded(
  req: http.IncomingMessage,
  maxBytes: number = MAX_HTTP_BODY_BYTES
): Promise<Record<string, unknown>> {
  const raw = (await readBoundedBody(req, maxBytes)).trim();
  if (!raw) {
    return {};
  }
  return JSON.parse(raw) as Record<string, unknown>;
}
