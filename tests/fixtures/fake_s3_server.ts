/**
 * @license
 * Copyright 2024 Google Inc.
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

import { spawn } from "node:child_process";
import nodeHttp from "node:http";
import readline from "node:readline";
import nodeStream from "node:stream";
import { bypass, http } from "msw";
import { beforeEach } from "vitest";
import { fetchOk } from "#src/util/http_request.js";
import { fixture, type Fixture } from "#tests/fixtures/fixture.js";
import type { mswFixture } from "#tests/fixtures/msw";

export function fakeS3ServerFixture(
  options: {
    msw?: ReturnType<typeof mswFixture>;
  } = {},
): Fixture<string> {
  const { msw } = options;
  const s3Server = fixture(async (stack) => {
    const proc = stack.use(
      spawn("uv", ["run", "--only-group", "vitest", "moto_server", "-p", "0"], {
        stdio: ["ignore", "ignore", "pipe"],
      }),
    );

    const { resolve, reject, promise } = Promise.withResolvers<string>();

    (async () => {
      for await (const line of readline.createInterface({
        input: proc.stderr,
      })) {
        console.log(`moto_server: ${line}`);
        const m = line.match(/Running on (http:\/\/[^\s]+)$/);
        if (m !== null) {
          resolve(m[1]);
        }
      }
      reject(new Error("Failed to start server"));
    })();
    return await promise;
  });
  if (msw !== undefined) {
    beforeEach(async () => {
      const serverUrl = await s3Server();
      (await msw()).use(
        http.all(
          // Global, regional and dual-stack names, virtual-hosted and path-style.
          /^https:\/\/([^/]+\.)?s3(\.dualstack)?(\.[a-z0-9-]+)?\.amazonaws\.com\/.*/,
          ({ request }) => {
            const parsedServerUrl = new URL(serverUrl);
            const requestUrl = new URL(request.url);
            // Dual-stack names serve the same buckets over IPv6.  moto doesn't recognize
            // path-style requests to them, so they are forwarded as the IPv4-only names.
            const requestHost = requestUrl.host.replace(
              /(^|\.)s3\.dualstack\./,
              "$1s3.",
            );
            requestUrl.protocol = parsedServerUrl.protocol;
            requestUrl.host = parsedServerUrl.host;
            const headers = request.headers;
            headers.set("host", requestHost);
            const modifiedRequest = bypass(requestUrl.toString(), request);
            const { promise, resolve, reject } =
              Promise.withResolvers<Response>();
            const req = nodeHttp.request(modifiedRequest.url, {
              setHost: false,
              signal: modifiedRequest.signal,
              headers: {
                ...Object.fromEntries(modifiedRequest.headers),
                host: requestHost,
              },
              method: modifiedRequest.method,
            });
            const requestBody = modifiedRequest.body;
            req.on("error", (reason) => reject(reason));
            req.on("response", (res) => {
              // Convert nodeHttp.IncomingHttpHeaders to Fetch Headers object.
              const headers = new Headers();
              for (let [key, value] of Object.entries(res.headers)) {
                if (!Array.isArray(value)) value = [value!];
                for (const v of value) {
                  headers.append(key, v);
                }
              }
              // Convert node stream.Readable to ReadableStream.
              const responseBody = new ReadableStream({
                start(controller) {
                  res.on("data", (chunk) => {
                    controller.enqueue(chunk);
                  });
                  res.on("end", () => {
                    controller.close();
                  });
                  res.on("error", (err) => {
                    controller.error(err);
                  });
                },
              });
              resolve(
                new Response(responseBody, {
                  status: res.statusCode,
                  statusText: res.statusMessage,
                  headers,
                }),
              );
            });
            if (requestBody === null) {
              req.end();
            } else {
              nodeStream.Readable.fromWeb(requestBody as any).pipe(req);
            }
            return promise;
          },
        ),
      );
    });
  }
  return s3Server;
}

export async function createBucket(s3: Fixture<string>, bucket: string) {
  await fetchOk(
    bypass(`${await s3()}/${bucket}/`, {
      method: "PUT",
      headers: {
        "x-amz-acl": "public-read-write",
      },
    }),
  );
}

export async function writeObject(
  s3: Fixture<string>,
  bucket: string,
  path: string,
  body: RequestInit["body"],
) {
  await fetchOk(
    bypass(`${await s3()}/${bucket}/${encodeURIComponent(path)}`, {
      method: "PUT",
      body: body,
    }),
  );
}
