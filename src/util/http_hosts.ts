/**
 * @license
 * Copyright 2026 Google Inc.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * @file HTTP hosts: grouping requests by origin and guessing each origin's protocol.
 *
 * Browsers open at most 6 HTTP/1.1 connections per host and queue any further requests
 * internally, roughly in the order they were issued.  Chromium also refuses new requests from a
 * page once roughly 1,400 are outstanding (`net::ERR_INSUFFICIENT_RESOURCES`), which `fetch`
 * reports as a network error, indistinguishable from a CORS failure.  Neuroglancer therefore
 * limits concurrent requests per origin itself: the chunk queue manager for chunk downloads (see
 * `chunk_manager/download_hosts.ts`), and `fetchOk` for all other requests.
 *
 * HTTP/2 and HTTP/3 multiplex many requests over one connection, so a much higher limit applies.
 * Browsers expose the protocol of a response (`PerformanceResourceTiming.nextHopProtocol`) only
 * for same-origin responses or responses with a `Timing-Allow-Origin` header, which most storage
 * services don't send, so the protocol of most hosts comes from `guessHostProtocol`.
 */

export enum HostProtocol {
  /** Not yet known: the HTTP/1.1 limit applies, which is safe for any protocol. */
  UNKNOWN = 0,
  HTTP1 = 1,
  /** HTTP/2 or HTTP/3. */
  MULTIPLEXED = 2,
}

/**
 * Maximum number of concurrent requests to one host, by protocol.  For chunk downloads, the
 * effective limit is the minimum of this and the overall download limit (`concurrentDownloads`).
 */
export const HOST_DOWNLOAD_LIMITS: Record<HostProtocol, number> = {
  [HostProtocol.UNKNOWN]: 6,
  [HostProtocol.HTTP1]: 6,
  [HostProtocol.MULTIPLEXED]: 32,
};

/**
 * Maximum number of concurrent requests to one host made by `fetchOk` other than chunk downloads
 * (metadata, format auto-detection), by protocol, per JavaScript thread.
 *
 * These requests are served first-in first-out and never need to be reordered, so the limit is
 * above the browser's 6 connections per HTTP/1.1 host: the few requests waiting in the browser
 * keep its connections busy while the thread handles responses.  Opening 452 OME-Zarr sources on
 * S3 (about 6,400 requests), Chromium refused requests past about 1,400 outstanding and only 44
 * sources opened; with these limits all 452 opened, with about 80 requests outstanding.
 */
export const HOST_REQUEST_LIMITS: Record<HostProtocol, number> = {
  [HostProtocol.UNKNOWN]: 32,
  [HostProtocol.HTTP1]: 32,
  [HostProtocol.MULTIPLEXED]: 64,
};

/**
 * Hosts whose protocol is known.  Only needed for hosts that don't expose `nextHopProtocol`.
 */
const KNOWN_HOST_PROTOCOLS: [RegExp, HostProtocol][] = [
  // Google Cloud Storage and other Google APIs: HTTP/2, and HTTP/3 once advertised by Alt-Svc.
  [/(^|\.)googleapis\.com$/, HostProtocol.MULTIPLEXED],
  // Amazon S3 (path-style, virtual-hosted-style and regional endpoints): HTTP/1.1 only.
  [/(^|\.)s3([.-][a-z0-9-]+)*\.amazonaws\.com$/, HostProtocol.HTTP1],
];

/**
 * Returns the host key used to group downloads: the URL's origin, or `undefined` for URLs that
 * don't go over the network (`data:`, `blob:`) or can't be parsed.
 */
export function getDownloadHostKey(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return undefined;
  }
  return parsed.origin;
}

/**
 * Guesses the protocol of a host from its origin, as returned by `getDownloadHostKey`.
 */
export function guessHostProtocol(origin: string): HostProtocol {
  const url = new URL(origin);
  // Browsers only use HTTP/2 and HTTP/3 over TLS.
  if (url.protocol === "http:") return HostProtocol.HTTP1;
  for (const [pattern, protocol] of KNOWN_HOST_PROTOCOLS) {
    if (pattern.test(url.hostname)) return protocol;
  }
  return HostProtocol.UNKNOWN;
}

/**
 * Converts a `PerformanceResourceTiming.nextHopProtocol` value (an ALPN protocol ID) to a
 * `HostProtocol`.  The empty string, which browsers report when the protocol is hidden, gives
 * `UNKNOWN`.
 */
export function hostProtocolFromNextHopProtocol(
  nextHopProtocol: string,
): HostProtocol {
  if (nextHopProtocol.startsWith("http/1")) return HostProtocol.HTTP1;
  if (nextHopProtocol.startsWith("h2") || nextHopProtocol.startsWith("h3")) {
    return HostProtocol.MULTIPLEXED;
  }
  return HostProtocol.UNKNOWN;
}
