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

import { describe, it, expect } from "vitest";
import {
  coordinateSpaceFromJson,
  coordinateSpaceToJson,
  makeCoordinateSpace,
} from "#src/coordinate_transform.js";
import { getNormalizedDimensionNames } from "#src/datasource/zarr/dimension_names.js";

describe("getNormalizedDimensionNames", () => {
  it("keeps valid names", () => {
    expect(getNormalizedDimensionNames(["z", "y", "x", "c'"], 3)).toEqual([
      "z",
      "y",
      "x",
      "c'",
    ]);
  });

  it("names missing dimensions by index", () => {
    expect(getNormalizedDimensionNames([null, "x", null], 3)).toEqual([
      "dim_0",
      "x",
      "dim_2",
    ]);
    expect(getNormalizedDimensionNames([null, null], 2)).toEqual(["d0", "d1"]);
  });

  it("makes duplicate names unique", () => {
    expect(getNormalizedDimensionNames(["x", "x", "x"], 3)).toEqual([
      "x",
      "x1",
      "x2",
    ]);
  });

  // xarray's `to_zarr` writes names like these (#900)
  it("keeps the valid start of an invalid name", () => {
    expect(
      getNormalizedDimensionNames(
        ["volumes [s]", "planes [µm]", "xpix [µm]", "ypix [µm]"],
        3,
      ),
    ).toEqual(["volumes", "planes", "xpix", "ypix"]);
  });

  it("makes names unique after shortening them", () => {
    expect(getNormalizedDimensionNames(["x [µm]", "x [nm]"], 3)).toEqual([
      "x",
      "x1",
    ]);
  });

  it("names a dimension by index when no start of its name is valid", () => {
    expect(getNormalizedDimensionNames(["[µm]", "1st", "y"], 3)).toEqual([
      "dim_0",
      "dim_1",
      "y",
    ]);
  });

  it("gives names that survive saving and restoring the state", () => {
    const names = getNormalizedDimensionNames(
      ["volumes [s]", "planes [µm]", "x [µm]", "x [nm]", "[µm]"],
      3,
    );
    const space = makeCoordinateSpace({
      names,
      units: names.map(() => ""),
      scales: new Float64Array(names.length).fill(1),
    });
    expect(coordinateSpaceFromJson(coordinateSpaceToJson(space)).names).toEqual(
      names,
    );
  });
});
