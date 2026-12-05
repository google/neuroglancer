/**
 * @license
 * Copyright 2020 Google Inc.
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

import { expect, it } from "vitest";
import { validateDimensionNames } from "#src/coordinate_transform.js";
import { getNormalizedDimensionNames } from "#src/datasource/zarr/dimension_names.js";

it("normalizes xarray names and preserves explicit names when generated names collide", () => {
  const names = getNormalizedDimensionNames(
    ["xpix [µm]", "xpix", "planes", "µm", "d3", "planes1", "planes"],
    2,
  );
  expect(names).toEqual([
    "xpix1",
    "xpix",
    "planes",
    "d4",
    "d3",
    "planes1",
    "planes2",
  ]);
  expect(validateDimensionNames(names)).toBe(true);
});

it("retains Zarr v3 unnamed defaults and Neuroglancer dimension suffixes", () => {
  const names = getNormalizedDimensionNames(
    [null, "axis'", "axis'", "c^", "c^"],
    3,
  );
  expect(names).toEqual(["dim_0", "axis'", "axis1'", "c^", "c1^"]);
  expect(validateDimensionNames(names)).toBe(true);
});
