/**
 * @license
 * Copyright 2016 Google Inc.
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

import {
  getDownloadHostKey,
  guessHostProtocol,
  HOST_REQUEST_LIMITS,
} from "#src/util/http_hosts.js";
import type { ProgressListener } from "#src/util/progress_listener.js";

export class HttpError extends Error {
  url: string;
  status: number;
  statusText: string;
  response?: Response;

  constructor(
    url: string,
    status: number,
    statusText: string,
    response?: Response,
    options?: { cause: any },
  ) {
    let message = `Fetching ${JSON.stringify(
      url,
    )} resulted in HTTP error ${status}`;
    if (statusText) {
      message += `: ${statusText}`;
    }
    message += ".";
    super(message, options);
    this.name = "HttpError";
    this.message = message;
    this.url = url;
    this.status = status;
    this.statusText = statusText;
    if (response) {
      this.response = response;
    }
  }

  static fromResponse(response: Response) {
    return new HttpError(
      response.url,
      response.status,
      response.statusText,
      response,
    );
  }

  static fromRequestError(input: RequestInfo, error: unknown) {
    if (error instanceof TypeError) {
      const url = getRequestUrl(input);
      return new HttpError(url, 0, "Network or CORS error", undefined, {
        cause: error,
      });
    }
    return error;
  }
}

const maxAttempts = 32;
const minDelayMilliseconds = 500;
const maxDelayMilliseconds = 10000;

export function pickDelay(attemptNumber: number): number {
  // If `attemptNumber == 0`, delay is a random number of milliseconds between
  // `[minDelayMilliseconds, minDelayMilliseconds*2]`.  The lower and upper bounds of the interval
  // double with each successive attempt, up to the limit of
  // `[maxDelayMilliseconds/2,maxDelayMilliseconds]`.
  return (
    Math.min(
      2 ** attemptNumber * minDelayMilliseconds,
      maxDelayMilliseconds / 2,
    ) *
    (1 + Math.random())
  );
}

/**
 * Called by `fetchOk` for each request made with an abort signal registered by
 * `observeFetchesWithSignal`.  May return a fetch priority hint for the request.
 */
export type FetchObserver = (url: string) => RequestPriority | undefined;

const fetchObservers = new WeakMap<AbortSignal, FetchObserver>();

/**
 * Registers `observer` to be called for each request that `fetchOk` makes with `signal`.
 *
 * The chunk queue manager uses this to learn which host a chunk source downloads from, and to
 * give chunk downloads a fetch priority, without changing every data source.  Requests made with
 * a different signal derived from `signal` (e.g. by `AbortSignal.any`) are not observed.
 */
export function observeFetchesWithSignal(
  signal: AbortSignal,
  observer: FetchObserver,
) {
  fetchObservers.set(signal, observer);
}

function getRequestUrl(input: RequestInfo): string {
  return typeof input === "string" ? input : input.url;
}

/**
 * Requests to one origin that are waiting for, or hold, one of its request slots.
 */
class OriginRequestQueue {
  active = 0;
  private waiting: ((() => void) | undefined)[] = [];
  private head = 0;

  constructor(public limit: number) {}

  enqueue(start: () => void): number {
    this.waiting.push(start);
    return this.waiting.length - 1;
  }

  cancel(index: number) {
    this.waiting[index] = undefined;
  }

  release() {
    --this.active;
    const { waiting } = this;
    while (this.head < waiting.length && this.active < this.limit) {
      const start = waiting[this.head++];
      if (start === undefined) continue;
      ++this.active;
      start();
    }
    if (this.head === waiting.length) {
      waiting.length = 0;
      this.head = 0;
    }
  }
}

const originRequestQueues = new Map<string, OriginRequestQueue>();

let maxRequestsPerOriginOverride: number | undefined;

/**
 * Overrides the per-origin request limit of `fetchOk`, for tests.  `undefined` restores the
 * limit for each origin's protocol.
 */
export function setMaxRequestsPerOrigin(limit: number | undefined) {
  maxRequestsPerOriginOverride = limit;
  originRequestQueues.clear();
}

/**
 * Waits for a request slot for `url`'s origin.  Returns the function that releases the slot, or
 * `undefined` if requests to `url` are not limited.
 *
 * `fetchOk` limits the requests it makes to each origin, other than chunk downloads, which the
 * chunk queue manager limits per host itself.  Without a limit, opening a state with hundreds of
 * data sources issues thousands of metadata requests at once: the browser queues them behind its
 * few connections per HTTP/1.1 host, and Chromium refuses those past about 1,400 outstanding with
 * a network error that `isNotFoundError` cannot tell apart from a missing file.
 */
async function acquireOriginRequestSlot(
  url: string,
  signal: AbortSignal | null | undefined,
): Promise<(() => void) | undefined> {
  const origin = getDownloadHostKey(url);
  if (origin === undefined) return undefined;
  let queue = originRequestQueues.get(origin);
  if (queue === undefined) {
    queue = new OriginRequestQueue(
      maxRequestsPerOriginOverride ??
        HOST_REQUEST_LIMITS[guessHostProtocol(origin)],
    );
    originRequestQueues.set(origin, queue);
  }
  const release = () => queue.release();
  if (queue.active < queue.limit) {
    ++queue.active;
    return release;
  }
  signal?.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      queue.cancel(index);
      reject(signal!.reason);
    };
    const index = queue.enqueue(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    });
    signal?.addEventListener("abort", onAbort, { once: true });
  });
  return release;
}

/**
 * Issues a `fetch` request.
 *
 * If the request fails due to an HTTP status outside `[200, 300)`, throws an `HttpError`.  If the
 * request fails due to a network or CORS restriction, throws an `HttpError` with a `status` of `0`.
 *
 * If the request fails due to a transient error (429, 503, 504), retry.
 */
export async function fetchOk(
  input: RequestInfo,
  init?: RequestInitWithProgress,
): Promise<Response> {
  const signal = init?.signal;
  // Chunk downloads are limited per host by the chunk queue manager, which observes their signal.
  let limitPerOrigin = true;
  if (signal) {
    const observer = fetchObservers.get(signal);
    if (observer !== undefined) {
      limitPerOrigin = false;
      const priority = observer(getRequestUrl(input));
      if (priority !== undefined && init!.priority === undefined) {
        init = { ...init, priority };
      }
    }
  }
  for (let requestAttempt = 0; ; ) {
    init?.signal?.throwIfAborted();
    const releaseSlot = limitPerOrigin
      ? await acquireOriginRequestSlot(getRequestUrl(input), signal)
      : undefined;
    let response: Response;
    try {
      response = await fetch(input, init);
    } catch (error) {
      throw HttpError.fromRequestError(input, error);
    } finally {
      releaseSlot?.();
    }
    if (!response.ok) {
      const { status } = response;
      if (status === 429 || status === 503 || status === 504) {
        // 429: Too Many Requests.  Retry.
        // 503: Service unavailable.  Retry.
        // 504: Gateway timeout.  Can occur if the server takes too long to reply.  Retry.
        if (++requestAttempt !== maxAttempts) {
          await new Promise((resolve) =>
            setTimeout(resolve, pickDelay(requestAttempt - 1)),
          );
          continue;
        }
      }
      throw HttpError.fromResponse(response);
    }
    return response;
  }
}

export interface RequestInitWithProgress extends RequestInit {
  progressListener?: ProgressListener;
}

export type FetchOk = (
  input: RequestInfo,
  init?: RequestInitWithProgress,
) => Promise<Response>;

export function isNotFoundError(e: any) {
  if (!(e instanceof HttpError)) return false;
  // Treat CORS errors (0) or 403 as not found.  S3 returns 403 if the file does not exist because
  // permissions are per-file.
  return e.status === 0 || e.status === 403 || e.status === 404;
}
