/**
 * @license
 * Copyright 2025 Google Inc.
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

import type { Configuration } from "#src/datasource/zarr/codec/bytes/resolve.js";
import { registerCodec } from "#src/datasource/zarr/codec/encode.js";
import {
  type CodecArrayInfo,
  CodecKind,
} from "#src/datasource/zarr/codec/index.js";
import { DATA_TYPE_BYTES } from "#src/sliceview/base.js";
import { convertEndian, ENDIANNESS } from "#src/util/endian.js";
import {
  getSourceDataType,
  isStoredNatively,
} from "#src/util/source_data_type.js";

registerCodec({
  name: "bytes",
  kind: CodecKind.arrayToBytes,
  async encode(
    configuration: Configuration,
    encodedArrayInfo: CodecArrayInfo,
    decoded: ArrayBufferView,
  ): Promise<Uint8Array> {
    const sourceDataType = getSourceDataType(encodedArrayInfo.sourceDataType);
    if (!isStoredNatively(sourceDataType)) {
      throw new Error(
        `Writing ${sourceDataType.name} is not supported: chunks hold it ` +
          "converted for display, not as stored.",
      );
    }
    const bytesPerElement = DATA_TYPE_BYTES[sourceDataType.dataType];
    const bytes = new Uint8Array(
      decoded.buffer,
      decoded.byteOffset,
      decoded.byteLength,
    );
    if (configuration.endian === ENDIANNESS || bytesPerElement === 1) {
      return bytes;
    }
    // Swap a copy: `decoded` still belongs to the caller.
    const swapped = bytes.slice();
    convertEndian(swapped, configuration.endian, bytesPerElement);
    return swapped;
  },
});
