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
 * services don't send, so the protocol of most hosts comes from `guessHostProtocol` (see
 * `util/http_hosts.ts`).
 */

import { ChunkPriorityTier } from "#src/chunk_manager/base.js";
import type { HostProtocol } from "#src/util/http_hosts.js";
import { HOST_DOWNLOAD_LIMITS } from "#src/util/http_hosts.js";

export {
  getDownloadHostKey,
  guessHostProtocol,
  HOST_DOWNLOAD_LIMITS,
  HostProtocol,
  hostProtocolFromNextHopProtocol,
} from "#src/util/http_hosts.js";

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
