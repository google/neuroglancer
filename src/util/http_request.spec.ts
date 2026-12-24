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

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { fetchOk } from "#src/util/http_request.js";

describe("fetchOk network errors", () => {
  const fetchMock = vi.fn<typeof fetch>();
  const sameOriginUrl = `${location.origin}/chunk`;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  // Resolves to the response body, or to the status of the `HttpError`.
  async function run(...args: Parameters<typeof fetchOk>) {
    const result = fetchOk(...args).then(
      (response) => response.text(),
      (error) => error.status ?? error.name,
    );
    await vi.runAllTimersAsync();
    return result;
  }

  test.each([sameOriginUrl, new Request(sameOriginUrl)])(
    "retries same-origin request %#",
    async (input) => {
      fetchMock
        .mockRejectedValueOnce(new TypeError("Failed to fetch"))
        .mockResolvedValueOnce(new Response("data"));
      expect(await run(input)).toBe("data");
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  test("gives up after a limited number of attempts", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await run(sameOriginUrl)).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  test("does not retry a cross-origin request", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await run("https://other.example/chunk")).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("does not retry if the origin is opaque", async () => {
    vi.stubGlobal("origin", "null");
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await run("file:///chunk")).toBe(0);
    expect(await run(sameOriginUrl)).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("does not retry a POST request", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await run(sameOriginUrl, { method: "POST" })).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test.each(["init", "Request"])(
    "stops waiting when the signal of the %s is aborted",
    async (source) => {
      fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
      const controller = new AbortController();
      const init = { signal: controller.signal };
      const onError = vi.fn<(error: Error) => void>();
      (source === "init"
        ? fetchOk(sameOriginUrl, init)
        : fetchOk(new Request(sameOriginUrl, init))
      ).catch(onError);
      await vi.advanceTimersByTimeAsync(0);
      expect(onError).not.toHaveBeenCalled();
      controller.abort();
      // Does not advance to the end of the delay.
      await vi.advanceTimersByTimeAsync(0);
      expect(onError.mock.calls[0]?.[0].name).toBe("AbortError");
      await vi.runAllTimersAsync();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  test("ignores Request signal when init.signal is null", async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(new Response("data"));
    const request = new Request(sameOriginUrl, {
      signal: AbortSignal.abort(),
    });
    expect(await run(request, { signal: null })).toBe("data");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
