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

import { describe, expect, it } from "vitest";
import {
  capWarpedVoxelSize,
  invertAffine,
  warpedVoxelSize,
} from "#src/sliceview/volume/warp/affine.js";

/** Rows of [linear | translation] scaling input column j by s[j]. */
function scaleColumns(rows: number[][], s: number[]): number[][] {
  return rows.map((row) => [...s.map((v, j) => row[j] * v), row[s.length]]);
}

const rowNorm = (rows: number[][]) =>
  rows.map((row) => Math.hypot(...row.slice(0, row.length - 1)));

describe("warpedVoxelSize", () => {
  const all = [true, true, true];
  const none = [0, 0, 0];

  it("is the voxel size of an axis-aligned grid", () => {
    const c2m = [
      [100, 0, 0, 5],
      [0, 0.35, 0, 0],
      [0, 0, 0.35, 0],
    ];
    expect(warpedVoxelSize(c2m, all, none, 3)).toEqual([100, 0.35, 0.35]);
  });

  it("equals the row norm for a rotated isotropic grid", () => {
    const a = Math.PI / 5;
    const s = 2;
    const c2m = [
      [s * Math.cos(a), -s * Math.sin(a), 0, 0],
      [s * Math.sin(a), s * Math.cos(a), 0, 0],
      [0, 0, s, 0],
    ];
    const got = warpedVoxelSize(c2m, all, none, 3);
    rowNorm(c2m).forEach((v, k) => expect(got[k]).toBeCloseTo(v, 12));
  });

  it("keeps the pixel size of tilted, anisotropic serial sections", () => {
    // A TissueCyte stack (sections 100 µm apart, 0.35 µm pixels; image axes
    // z, y, x) placed in CCF (AP, DV, LR) by its registration: the inverse
    // of the CCF -> image affine, sections tilted ~5° to the coronal plane.
    const ccfToImage = [
      [-1.00882, 0.0347756, -0.00906765, 13757.6],
      [0.0866795, 0.901221, 0.03249, -287.262],
      [-0.0111551, -0.0224146, 0.944229, 935.604],
    ];
    const c2m = scaleColumns(invertAffine(ccfToImage), [100, 0.35, 0.35]);
    const got = warpedVoxelSize(c2m, all, none, 3);
    // The row norm lets the 100 µm section axis set DV and LR.
    const old = rowNorm(c2m);
    expect(old[1]).toBeGreaterThan(9);
    expect(got[0]).toBeCloseTo(4.0, 2);
    expect(got[1]).toBeCloseTo(0.39, 2);
    expect(got[2]).toBeCloseTo(0.37, 2);
  });

  it("uses the fallback for unmatched dimensions and the row norm when not square", () => {
    const c2m = [
      [2, 0, 0],
      [0, 0, 0],
      [0, 3, 0],
    ];
    expect(warpedVoxelSize(c2m, [true, false, true], [0, 7, 0], 2)).toEqual([
      2, 7, 3,
    ]);
    const c2mSingular = [
      [1, 1, 0],
      [2, 2, 0],
    ];
    expect(warpedVoxelSize(c2mSingular, [true, true], [0, 0], 2)).toEqual([
      Math.SQRT2,
      Math.hypot(2, 2),
    ]);
  });
});

describe("capWarpedVoxelSize", () => {
  const displaced = [true, true, true];
  const unit = [1, 1, 1];

  it("leaves isotropic and uniformly coarsened pyramids unchanged", () => {
    const base = [1, 1, 1];
    expect(capWarpedVoxelSize([1, 1, 1], base, displaced, unit)).toEqual([
      1, 1, 1,
    ]);
    expect(capWarpedVoxelSize([8, 8, 8], base, displaced, unit)).toEqual([
      8, 8, 8,
    ]);
    // anisotropic, coarsened in-plane only: z already at its finest
    expect(
      capWarpedVoxelSize([40, 32, 32], [40, 8, 8], displaced, unit),
    ).toEqual([40, 32, 32]);
  });

  it("keeps a dimension at its finest size until the finest catches up", () => {
    // tilted serial sections: AP ~4 µm only through the 0.35 µm rows
    const base = [4.0, 0.39, 0.37];
    expect(
      capWarpedVoxelSize([30.5, 3.1, 2.96], base, displaced, unit),
    ).toEqual([4.0, 2.96, 2.96]);
    expect(capWarpedVoxelSize([61, 6.2, 5.92], base, displaced, unit)).toEqual([
      5.92, 5.92, 5.92,
    ]);
    expect(capWarpedVoxelSize(base, base, displaced, unit)).toEqual(base);
  });

  it("compares dimensions in physical units", () => {
    // the same tilted level in model units of 100, 10 and 1 µm: AP 30.5 µm =
    // 0.305, DV 3.1 µm = 0.31, LR 2.96 µm = 2.96
    expect(
      capWarpedVoxelSize(
        [0.305, 0.31, 2.96],
        [0.04, 0.039, 0.37],
        displaced,
        [100, 10, 1],
      ).map((v) => +v.toFixed(6)),
    ).toEqual([0.04, 0.296, 2.96]);
    // a dimension without a physical unit is neither capped nor compared
    expect(
      capWarpedVoxelSize([30, 3, 1], [4, 0.4, 1], displaced, [1, 1, undefined]),
    ).toEqual([4, 3, 1]);
  });

  it("leaves dimensions that are not displaced alone", () => {
    expect(
      capWarpedVoxelSize([30, 3, 1], [4, 0.4, 1], [true, true, false], unit),
    ).toEqual([4, 3, 1]);
  });
});
