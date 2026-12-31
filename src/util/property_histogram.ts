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

import type { DataTypeInterval } from "#src/util/lerp.js";

export function computePropertyHistogram(
  fieldId: string,
  window: DataTypeInterval,
  result: {
    query: { numericalConstraints: readonly { fieldId: string }[] };
    indices?: ArrayLike<number>;
    intermediateIndices?: ArrayLike<number>;
    intermediateIndicesMask?: ArrayLike<number>;
  },
  getValue: (index: number) => number | undefined,
) {
  const numBins = 256;
  const histogram = new Uint32Array(numBins + 2);
  const [min, max] = window as [number, number];
  const multiplier = max <= min ? 0 : numBins / (max - min);
  const { numericalConstraints } = result.query;
  const constraintIndex = numericalConstraints.findIndex(
    (constraint) => constraint.fieldId === fieldId,
  );
  const indices =
    constraintIndex === -1 ? result.indices : result.intermediateIndices;
  const mask =
    constraintIndex === -1 ? undefined : result.intermediateIndicesMask;
  if (indices === undefined || (constraintIndex !== -1 && mask === undefined)) {
    return { window, histogram };
  }
  // For a constrained property, count rows passing all other constraints.
  const requiredBits =
    mask === undefined
      ? 0
      : (2 ** numericalConstraints.length - 1 - 2 ** constraintIndex) >>> 0;
  for (let i = 0; i < indices.length; ++i) {
    if (mask !== undefined && (mask[i] & requiredBits) >>> 0 !== requiredBits) {
      continue;
    }
    const value = getValue(indices[i]);
    if (value !== undefined && !Number.isNaN(value)) {
      ++histogram[
        (Math.min(numBins - 1, Math.max(-1, (value - min) * multiplier)) +
          1) >>>
          0
      ];
    }
  }
  return { window, histogram };
}
