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

import { decodeWarpSZ } from "#src/async_computation/decode_warpsz_request.js";
import { requestAsyncComputation } from "#src/async_computation/request.js";
import { registerCodec } from "#src/datasource/zarr/codec/decode.js";
import type { CodecArrayInfo } from "#src/datasource/zarr/codec/index.js";
import { CodecKind } from "#src/datasource/zarr/codec/index.js";
import { CODEC_NAMES } from "#src/datasource/zarr/codec/warpsz/config.js";
import type { Configuration } from "#src/datasource/zarr/codec/warpsz/resolve.js";

for (const name of CODEC_NAMES) {
  registerCodec({
    name,
    kind: CodecKind.arrayToBytes,
    async decode(
      configuration: Configuration,
      decodedArrayInfo: CodecArrayInfo,
      encoded,
      signal: AbortSignal,
    ) {
      return await requestAsyncComputation(
        decodeWarpSZ,
        signal,
        [encoded.buffer],
        encoded,
        Array.from(decodedArrayInfo.chunkShape),
        configuration,
      );
    },
  });
}
