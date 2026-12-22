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

import type { BaseKvStoreProvider } from "#src/kvstore/context.js";
import { read, stat } from "#src/kvstore/http/read.js";
import type {
  KvStore,
  DriverListOptions,
  ListResponse,
  DriverReadOptions,
  ReadResponse,
  StatOptions,
  StatResponse,
} from "#src/kvstore/index.js";
import type {
  KvStoreProviderRegistry,
  SharedKvStoreContextBase,
} from "#src/kvstore/register.js";
import {
  getS3BucketListing,
  listS3CompatibleUrl,
} from "#src/kvstore/s3/list.js";
import { joinBaseUrlAndPath } from "#src/kvstore/url.js";
import type { FetchOk } from "#src/util/http_request.js";
import { HttpError, fetchOk } from "#src/util/http_request.js";
import { ProgressSpan } from "#src/util/progress_listener.js";
import { getRandomHexString } from "#src/util/random.js";

function validateObjectKey(key: string) {
  for (const component of key.split("/")) {
    if (component === "." || component === "..") {
      throw new Error(
        `Invalid S3 object key ${JSON.stringify(key)}: "." and ".." path components are not supported`,
      );
    }
  }
}

/**
 * Returns the endpoints for reading an AWS S3 bucket, given its region.
 *
 * S3 serves only HTTP/1.1, and browsers open at most 6 connections per host, so reading many
 * small objects from one bucket is limited by those 6 connections: about 180 requests/s at a
 * 33 ms round trip.  Browsers don't share HTTP/1.1 connections between host names, so reading
 * through several names of the same bucket multiplies that limit.
 *
 * Besides the global virtual-hosted name, a bucket is served by its region's virtual-hosted and
 * path-style names, each over IPv4-only and dual-stack hosts.  Bucket names containing dots
 * don't match the S3 TLS certificates in virtual-hosted form over https, so only the path-style
 * regional names are added for them.  If the region is unknown, or is in a partition other than
 * `amazonaws.com` (China), only the global name is returned.
 */
export function getS3ReadEndpoints(
  bucket: string,
  region: string | undefined,
): string[] {
  const baseUrl = `https://${bucket}.s3.amazonaws.com/`;
  if (
    region === undefined ||
    !/^[a-z]{2}(?:-[a-z]+)+-[0-9]+$/.test(region) ||
    region.startsWith("cn-")
  ) {
    return [baseUrl];
  }
  const urls = [baseUrl];
  const virtualHosted = !bucket.includes(".");
  for (const host of [
    `s3.${region}.amazonaws.com`,
    `s3.dualstack.${region}.amazonaws.com`,
  ]) {
    if (virtualHosted) urls.push(`https://${bucket}.${host}/`);
    urls.push(`https://${host}/${bucket}/`);
  }
  return urls;
}

/**
 * Returns the region of an AWS S3 bucket, from the `x-amz-bucket-region` header that S3 sends in
 * response to a HEAD request on the bucket (also when listing is denied).
 *
 * Browsers can read the header only if the bucket's CORS configuration lists it in
 * `ExposeHeaders`.  Returns `undefined` if it doesn't, or if the request fails.
 */
export async function fetchS3BucketRegion(
  bucket: string,
): Promise<string | undefined> {
  try {
    const response = await fetch(`https://${bucket}.s3.amazonaws.com/`, {
      method: "HEAD",
      cache: "no-store",
    });
    return response.headers.get("x-amz-bucket-region") ?? undefined;
  } catch {
    return undefined;
  }
}

const readEndpointsByBucket = new Map<string, Promise<readonly string[]>>();

/**
 * Returns the read endpoints of an AWS S3 bucket, looking up its region once per bucket.
 */
function getS3ReadEndpointsForBucket(
  bucket: string,
): readonly string[] | Promise<readonly string[]> {
  // The region lookup goes through the virtual-hosted name, which doesn't work for these.
  if (bucket.includes(".")) return getS3ReadEndpoints(bucket, undefined);
  let endpoints = readEndpointsByBucket.get(bucket);
  if (endpoints === undefined) {
    endpoints = fetchS3BucketRegion(bucket).then((region) =>
      getS3ReadEndpoints(bucket, region),
    );
    readEndpointsByBucket.set(bucket, endpoints);
  }
  return endpoints;
}

/**
 * Returns the part of `key` that selects its read endpoint: the path up to and including the
 * first component ending in `.zarr` (e.g. one tile of a mosaic), or else the whole key.
 *
 * All objects of one zarr hierarchy are read from the same endpoint, so the chunk queue manager,
 * which limits each chunk source's downloads by the host of its first request, sees each source
 * on the single host it uses.
 */
export function getReadEndpointShardKey(key: string): string {
  const m = key.match(/^(.*?\.zarr)(?:\/|$)/);
  return m === null ? key : m[1];
}

function hashString(s: string): number {
  // FNV-1a, 32-bit.
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; ++i) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

// Read endpoints found not to work in this session: a request to one failed with a network or
// CORS error (status 0), and the same request then succeeded on the bucket's global endpoint.
// For example, a proxy may block the dual-stack names.
const failedReadEndpoints = new Set<string>();

export class S3KvStoreBase<
  SharedKvStoreContext extends SharedKvStoreContextBase,
> implements KvStore
{
  constructor(
    public sharedKvStoreContext: SharedKvStoreContext,
    public baseUrl: string,
    public baseUrlForDisplay: string,
    protected knownToBeVirtualHostedStyle: boolean,
    protected fetchOkImpl: FetchOk = fetchOk,
    // Returns the endpoints for reads, all serving the same bucket as `baseUrl`, or a promise of
    // them.  Called on the first `read` or `stat`, not here: stores are also created for each
    // partial URL as it is typed in the data source box, and those may never read.  Writes,
    // deletes and listing always use `baseUrl`.
    protected getReadBaseUrls: () =>
      | readonly string[]
      | Promise<readonly string[]> = () => [baseUrl],
  ) {}

  private readBaseUrls:
    | readonly string[]
    | Promise<readonly string[]>
    | undefined;

  private getBaseObjectUrl(key: string, baseUrl = this.baseUrl): string {
    validateObjectKey(key);
    return joinBaseUrlAndPath(baseUrl, key);
  }

  private async getReadBaseUrl(key: string): Promise<string> {
    let readBaseUrls = (this.readBaseUrls ??= this.getReadBaseUrls());
    if (readBaseUrls instanceof Promise) {
      readBaseUrls = this.readBaseUrls = await readBaseUrls;
    }
    if (readBaseUrls.length === 1) return readBaseUrls[0];
    const urls = readBaseUrls.filter((url) => !failedReadEndpoints.has(url));
    if (urls.length === 0) return this.baseUrl;
    return urls[hashString(getReadEndpointShardKey(key)) % urls.length];
  }

  // Random query parameter (ignored by S3) so cached responses are never
  // used — same rationale as GcsKvStore.getObjectUrl: stale ACAO headers on
  // 304s (S3's CORS headers also vary with the Origin) and staleness after
  // this or another session writes to the bucket.
  private async getObjectUrl(
    key: string,
  ): Promise<{ url: string; fetchOkImpl: FetchOk }> {
    const readBaseUrl = await this.getReadBaseUrl(key);
    return {
      url:
        this.getBaseObjectUrl(key, readBaseUrl) +
        `?neuroglancer=${getRandomHexString()}`,
      fetchOkImpl: this.getReadFetchOk(readBaseUrl),
    };
  }

  /**
   * Returns the `FetchOk` for reads through `readBaseUrl`.  For an endpoint other than `baseUrl`,
   * a request that fails with a network or CORS error (status 0) is retried once through
   * `baseUrl`.  If the retry succeeds, the endpoint is not used again in this session.  If it
   * fails too, the endpoint is kept and the retry's error is thrown: status 0 doesn't by itself
   * show that the endpoint is at fault.
   */
  private getReadFetchOk(readBaseUrl: string): FetchOk {
    const { fetchOkImpl, baseUrl } = this;
    if (readBaseUrl === baseUrl) return fetchOkImpl;
    return async (input, init) => {
      try {
        return await fetchOkImpl(input, init);
      } catch (e) {
        const url = typeof input === "string" ? input : input.url;
        if (
          !(e instanceof HttpError) ||
          e.status !== 0 ||
          !url.startsWith(readBaseUrl)
        ) {
          throw e;
        }
        init?.signal?.throwIfAborted();
        const response = await fetchOkImpl(
          baseUrl + url.substring(readBaseUrl.length),
          init,
        );
        failedReadEndpoints.add(readBaseUrl);
        return response;
      }
    };
  }

  async stat(
    key: string,
    options: StatOptions,
  ): Promise<StatResponse | undefined> {
    const { url, fetchOkImpl } = await this.getObjectUrl(key);
    return stat(this, key, url, options, fetchOkImpl);
  }

  async read(
    key: string,
    options: DriverReadOptions,
  ): Promise<ReadResponse | undefined> {
    const { url, fetchOkImpl } = await this.getObjectUrl(key);
    return read(this, key, url, options, fetchOkImpl);
  }

  list(prefix: string, options: DriverListOptions): Promise<ListResponse> {
    const { progressListener } = options;
    using _span =
      progressListener === undefined
        ? undefined
        : new ProgressSpan(progressListener, {
            message: `Listing prefix ${this.getUrl(prefix)}`,
          });
    if (this.knownToBeVirtualHostedStyle) {
      return getS3BucketListing(
        this.baseUrl,
        prefix,
        this.fetchOkImpl,
        options,
      );
    }
    return listS3CompatibleUrl(
      joinBaseUrlAndPath(this.baseUrl, prefix),
      this.baseUrlForDisplay,
      this.sharedKvStoreContext.chunkManager.memoize,
      this.fetchOkImpl,
      options,
    );
  }

  async write(key: string, value: ArrayBuffer): Promise<void> {
    const url = this.getBaseObjectUrl(key);
    try {
      await this.fetchOkImpl(url, {
        method: "PUT",
        body: value,
      });
    } catch (e) {
      throw new Error(`Failed to write to ${url}.`, { cause: e });
    }
  }

  async delete(key: string): Promise<void> {
    const url = this.getBaseObjectUrl(key);
    try {
      await this.fetchOkImpl(url, {
        method: "DELETE",
      });
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) {
        return;
      }
      throw new Error(`Failed to delete ${url}.`, { cause: e });
    }
  }

  getUrl(path: string) {
    return joinBaseUrlAndPath(this.baseUrlForDisplay, path);
  }

  get supportsOffsetReads() {
    return true;
  }
  get supportsSuffixReads() {
    return true;
  }
}

function amazonS3Provider<
  SharedKvStoreContext extends SharedKvStoreContextBase,
>(
  sharedKvStoreContext: SharedKvStoreContext,
  s3KvStoreClass: typeof S3KvStoreBase<SharedKvStoreContext>,
): BaseKvStoreProvider {
  return {
    scheme: "s3",
    description: "S3 (anonymous)",
    getKvStore(url) {
      const m = (url.suffix ?? "").match(/^\/\/([^/]+)(\/.*)?$/);
      if (m === null) {
        throw new Error("Invalid URL, expected `s3://<bucket>/<path>`");
      }
      const [, bucket, path] = m;
      const baseUrl = `https://${bucket}.s3.amazonaws.com/`;
      return {
        store: new s3KvStoreClass(
          sharedKvStoreContext,
          baseUrl,
          `s3://${bucket}/`,
          /*knownToBeVirtualHostedStyle=*/ true,
          fetchOk,
          () => getS3ReadEndpointsForBucket(bucket),
        ),
        path: decodeURIComponent((path ?? "").substring(1)),
      };
    },
  };
}

function s3Provider<SharedKvStoreContext extends SharedKvStoreContextBase>(
  sharedKvStoreContext: SharedKvStoreContext,
  httpScheme: "http" | "https",
  s3KvStoreClass: typeof S3KvStoreBase<SharedKvStoreContext>,
): BaseKvStoreProvider {
  return {
    scheme: `s3+${httpScheme}`,
    description: `S3-compatible ${httpScheme} server`,
    getKvStore(url) {
      const m = (url.suffix ?? "").match(/^\/\/([^/]+)(\/.*)?$/);
      if (m === null) {
        throw new Error(
          "Invalid URL, expected `s3+${httpScheme}://<host>/<path>`",
        );
      }
      const [, host, path] = m;
      return {
        store: new s3KvStoreClass(
          sharedKvStoreContext,
          `${httpScheme}://${host}/`,
          `s3+${httpScheme}://${host}/`,
          /*knownToBeVirtualHostedStyle=*/ false,
        ),
        path: decodeURIComponent((path ?? "").substring(1)),
      };
    },
  };
}

export function registerProviders<
  SharedKvStoreContext extends SharedKvStoreContextBase,
>(
  registry: KvStoreProviderRegistry<SharedKvStoreContext>,
  s3KvStoreClass: typeof S3KvStoreBase<SharedKvStoreContext>,
) {
  registry.registerBaseKvStoreProvider((context) =>
    amazonS3Provider(context, s3KvStoreClass),
  );

  for (const httpScheme of ["http", "https"] as const) {
    registry.registerBaseKvStoreProvider((context) =>
      s3Provider(context, httpScheme, s3KvStoreClass),
    );
  }
}
