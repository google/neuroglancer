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

import { raceWithAbort } from "#src/util/abort.js";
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
      let url: string;
      if (typeof input === "string") {
        url = input;
      } else {
        url = input.url;
      }
      return new HttpError(url, 0, "Network or CORS error", undefined, {
        cause: error,
      });
    }
    return error;
  }
}

const maxAttempts = 32;
const maxNetworkErrorAttempts = 5;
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
 * Indicates whether a request that failed with a network or CORS error is worth retrying.
 *
 * `fetch` reports network errors and CORS errors identically.  CORS errors are not transient, and are
 * the normal response to a missing file from some servers.  Therefore, only `GET` and `HEAD` requests
 * to the origin of the page itself, which fail due to CORS only if redirected, are retried.
 */
function shouldRetryNetworkError(
  input: RequestInfo,
  init: RequestInit | undefined,
): boolean {
  try {
    // Resolves the URL and method in the same way as `fetch`.
    const { method, url } = new Request(input, init);
    const { origin } = new URL(url);
    return (
      (method === "GET" || method === "HEAD") &&
      // "null" is any opaque origin, such as that of a `file:` URL or a sandboxed page.
      origin !== "null" &&
      origin === globalThis.origin
    );
  } catch {
    // The request itself is invalid.
    return false;
  }
}

/**
 * Issues a `fetch` request.
 *
 * If the request fails due to an HTTP status outside `[200, 300)`, throws an `HttpError`.  If the
 * request fails due to a network or CORS restriction, throws an `HttpError` with a `status` of `0`.
 *
 * If the request fails due to a transient error (429, 503, 504), retry.  A `GET` or `HEAD` request to
 * the origin of the page is also retried, fewer times, if it fails due to a network error.
 */
export async function fetchOk(
  input: RequestInfo,
  init?: RequestInitWithProgress,
): Promise<Response> {
  let networkErrorAttempt = 0;
  for (let requestAttempt = 0; ;) {
    init?.signal?.throwIfAborted();
    let response: Response;
    try {
      response = await fetch(input, init);
    } catch (error) {
      // For example, Chromium fails requests in progress when a network interface is added or removed.
      if (
        error instanceof TypeError &&
        shouldRetryNetworkError(input, init) &&
        ++networkErrorAttempt !== maxNetworkErrorAttempts
      ) {
        const signal =
          init?.signal === undefined
            ? input instanceof Request
              ? input.signal
              : undefined
            : (init.signal ?? undefined);
        await raceWithAbort(
          new Promise((resolve) =>
            setTimeout(resolve, pickDelay(networkErrorAttempt - 1)),
          ),
          signal,
        );
        continue;
      }
      throw HttpError.fromRequestError(input, error);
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
