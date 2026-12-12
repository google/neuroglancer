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
 * @file Per-host download limits.
 *
 * Browsers open at most 6 HTTP/1.1 connections per host and queue any further requests
 * internally, roughly in the order they were issued.  A chunk download sitting in that queue
 * cannot be reordered when the view changes, and keeps its place even after the chunk is no
 * longer needed.  The chunk queue manager therefore starts no more downloads per host than the
 * host can serve at once, and keeps the rest in its own priority queue.
 *
 * HTTP/2 and HTTP/3 multiplex many requests over one connection, so a much higher limit applies.
 * Browsers expose the protocol of a response (`PerformanceResourceTiming.nextHopProtocol`) only
 * for same-origin responses or responses with a `Timing-Allow-Origin` header, which most storage
 * services don't send, so the protocol of most hosts comes from `guessHostProtocol`.
 */

import { ChunkPriorityTier } from "#src/chunk_manager/base.js";

export enum HostProtocol {
  /** Not yet known: the HTTP/1.1 limit applies, which is safe for any protocol. */
  UNKNOWN = 0,
  HTTP1 = 1,
  /** HTTP/2 or HTTP/3. */
  MULTIPLEXED = 2,
}

/**
 * Maximum number of concurrent chunk downloads from one host, by protocol.  The effective limit
 * is the minimum of this and the overall download limit (`concurrentDownloads`).
 */
export const HOST_DOWNLOAD_LIMITS: Record<HostProtocol, number> = {
  [HostProtocol.UNKNOWN]: 6,
  [HostProtocol.HTTP1]: 6,
  [HostProtocol.MULTIPLEXED]: 32,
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

/**
 * Concurrent download limit for a host, at most `overallLimit`.
 */
export function getHostDownloadLimit(
  protocol: HostProtocol,
  overallLimit: number,
): number {
  return Math.min(HOST_DOWNLOAD_LIMITS[protocol], overallLimit);
}

/**
 * Fetch priority hint for a chunk download: `"high"` for chunks needed for the current view,
 * `"low"` for prefetched and no longer needed chunks.  Browsers use the hint to order requests
 * waiting for a connection and, over HTTP/2 and HTTP/3, send it to the server.
 */
export function getFetchPriorityForTier(
  priorityTier: ChunkPriorityTier,
): RequestPriority {
  return priorityTier === ChunkPriorityTier.VISIBLE ? "high" : "low";
}
