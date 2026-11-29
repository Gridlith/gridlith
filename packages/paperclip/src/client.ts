// SPDX-License-Identifier: Apache-2.0
import { ProviderAccessDenied } from '@gridlith/provider-sdk';

export const REFERENCE_COMMIT = '629281b1e8a4bae014d682a99aa6cd790508414d';
export function invalid(): never {
  throw new Error('Unexpected Paperclip response or configuration.');
}
export function record(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) invalid();
  return v as Record<string, unknown>;
}
export function text(v: unknown, max = 256): string {
  if (typeof v !== 'string' || !v.trim() || v.length > max) invalid();
  return v;
}
export function segment(v: unknown): string {
  const s = text(v, 128);
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(s)) invalid();
  return s;
}
export function rows(v: unknown, max = 16384): Record<string, unknown>[] {
  if (!Array.isArray(v) || v.length > max) invalid();
  return v.map(record);
}
export function number(v: number, min: number, max: number): number {
  if (!Number.isSafeInteger(v) || v < min || v > max) invalid();
  return v;
}
export function origin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    invalid();
  }
  if (
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname))) ||
    url.origin !== value
  )
    invalid();
  return url.origin;
}
export interface Transport {
  origin: string;
  allowedOrigins: readonly string[];
  token?: () => string | undefined;
  fetch?: typeof fetch;
}
export function makeReader(config: Transport) {
  const base = origin(config.origin);
  if (!config.allowedOrigins.map(origin).includes(base)) invalid();
  const fetcher = config.fetch ?? fetch,
    token = config.token;
  return function reader(signal: AbortSignal) {
    const headers: Record<string, string> = { Accept: 'application/json', 'Cache-Control': 'no-store' };
    if (token) {
      let bearer: string | undefined;
      try {
        bearer = token();
      } catch {
        throw new ProviderAccessDenied();
      }
      if (!bearer || bearer.length > 8192 || /\s/.test(bearer)) throw new ProviderAccessDenied();
      headers.Authorization = `Bearer ${bearer}`;
    }
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
    let requests = 0,
      remaining = 8 * 1024 * 1024;
    return async function read(path: string, params: Record<string, string> = {}): Promise<unknown> {
      if (++requests > 128) throw new Error('Paperclip read budget exceeded.');
      const url = new URL(`/api/${path}`, base);
      url.search = new URLSearchParams(params).toString();
      if (url.origin !== base) invalid();
      let response: Response;
      try {
        response = await fetcher(url, {
          method: 'GET',
          headers,
          redirect: 'manual',
          credentials: 'omit',
          signal: deadline,
        });
      } catch {
        throw new Error('Paperclip read unavailable.');
      }
      async function discard() {
        try {
          await response.body?.cancel();
        } catch {
          /* The stream may already be closed. */
        }
      }
      if ([401, 403, 404].includes(response.status)) {
        await discard();
        throw new ProviderAccessDenied();
      }
      if (
        response.status !== 200 ||
        response.redirected ||
        response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json'
      ) {
        await discard();
        throw new Error('Paperclip read returned an unsupported response.');
      }
      const max = Math.min(1024 * 1024, remaining);
      if (Number(response.headers.get('content-length') ?? 0) > max) {
        await discard();
        throw new Error('Paperclip response exceeds configured bounds.');
      }
      const stream = response.body?.getReader();
      if (!stream) invalid();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const { done, value } = await stream.read();
          if (done) break;
          size += value.byteLength;
          if (size > max) throw new Error();
          chunks.push(value);
        }
        remaining -= size;
        return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)));
      } catch {
        await stream.cancel().catch(() => {});
        throw new Error('Invalid or oversized Paperclip JSON.');
      } finally {
        stream.releaseLock();
      }
    };
  };
}
