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
import { makeCoordinateSpace } from "#src/coordinate_transform.js";
import {
  DisplayPose,
  OrientationState,
  Position,
  TrackableDisplayDimensions,
  TrackableRelativeDisplayScales,
  WatchableDisplayDimensionRenderInfo,
} from "#src/navigation_state.js";
import { WatchableValue } from "#src/trackable_value.js";
import { kAxes, mat4, quat, vec3 } from "#src/util/geom.js";
import { perspectiveDragRotation, TrackballDrag } from "#src/util/trackball.js";

interface SpaceSpec {
  names: string[];
  scales: number[];
  units: string[];
  /** Dimensions to display, by name.  Defaults to the first three. */
  display?: string[];
  /** Relative display scales, by name.  Defaults to 1 for every dimension. */
  relativeScales?: Record<string, number>;
}

/** Three isotropic nanometer dimensions, all displayed. */
const isotropic: SpaceSpec = {
  names: ["x", "y", "z"],
  scales: [1e-9, 1e-9, 1e-9],
  units: ["m", "m", "m"],
};

/** Anisotropic voxels, 4 x 4 x 40 nm, the shape a serial-section volume has. */
const anisotropic: SpaceSpec = {
  names: ["x", "y", "z"],
  scales: [4e-9, 4e-9, 40e-9],
  units: ["m", "m", "m"],
};

/**
 * Anisotropic voxels with the *z* dimension scaled by 3 relative to the others, which a user sets
 * from the dimension widget.  Every factor is 1 in the other fixtures, so they cannot see an error
 * in the relative scales at all.  Time comes first here for the same reason it does below: with
 * the display dimensions at 0, 1, and 2 the two indices coincide, and indexing the factors by the
 * wrong one would go unnoticed.
 */
const relativeScaled: SpaceSpec = {
  names: ["t", "x", "y", "z"],
  scales: [1, 4e-9, 4e-9, 40e-9],
  units: ["s", "m", "m", "m"],
  display: ["x", "y", "z"],
  relativeScales: { z: 3 },
};

/**
 * Time, which is not displayed, ahead of the three dimensions that are.  Time comes first so that
 * a display dimension's index within the display differs from its index within the coordinate
 * space, which is what an isotropic three-dimensional fixture cannot show.
 */
const timeFirst: SpaceSpec = {
  names: ["t", "x", "y", "z"],
  scales: [1, 1e-9, 1e-9, 1e-9],
  units: ["s", "m", "m", "m"],
  display: ["x", "y", "z"],
};

function makePose(
  position: number[],
  orientation?: quat,
  space: SpaceSpec = isotropic,
) {
  const coordinateSpace = new WatchableValue(
    makeCoordinateSpace({
      valid: true,
      names: space.names,
      scales: Float64Array.from(space.scales),
      units: space.units,
    }),
  );
  const displayDimensions = new TrackableDisplayDimensions(coordinateSpace);
  if (space.display !== undefined) {
    displayDimensions.restoreState(space.display);
  }
  const relativeDisplayScales = new TrackableRelativeDisplayScales(
    coordinateSpace,
  );
  if (space.relativeScales !== undefined) {
    relativeDisplayScales.restoreState(space.relativeScales);
  }
  const pose = new DisplayPose(
    new Position(coordinateSpace),
    new WatchableDisplayDimensionRenderInfo(
      relativeDisplayScales,
      displayDimensions,
    ),
    new OrientationState(orientation),
  );
  pose.position.value.set(position);
  return pose;
}

/**
 * Returns the coordinates of `fixedPoint` in the frame the renderer draws in, by inverting
 * `DisplayPose.toMat4`.  Passing a fixed point to `setOrientation` exists to keep this vector
 * constant, so it is what the tests below check, and taking it from `toMat4` measures it with the
 * transform the renderer actually applies rather than with a second copy of the formula under
 * test.
 */
function fixedPointLocal(pose: DisplayPose, fixedPoint: Float32Array): vec3 {
  const transform = mat4.create();
  pose.toMat4(transform, 1);
  mat4.invert(transform, transform);
  const { displayDimensionIndices } = pose.displayDimensionRenderInfo.value;
  const point = vec3.create();
  for (let i = 0; i < 3; ++i) {
    const dim = displayDimensionIndices[i];
    point[i] = dim === -1 ? 0 : fixedPoint[dim];
  }
  return vec3.transformMat4(point, point, transform);
}

/**
 * Returns how far `fixedPoint` has moved in the frame of `pose`, as a fraction of its distance
 * from the origin of that frame.  A relative measure, because that frame is in canonical voxels
 * and the fixtures below differ in scale.
 */
function fixedPointError(
  pose: DisplayPose,
  fixedPoint: Float32Array,
  expected: vec3,
) {
  return (
    vec3.distance(fixedPointLocal(pose, fixedPoint), expected) /
    vec3.length(expected)
  );
}

/**
 * Returns the angle in radians between two unit quaternions, taking the shorter of the two
 * rotations they can represent.  Measured from the vector part: `2 * acos(w)` cannot resolve an
 * angle below 6.9e-4 rad on a float32 quaternion, because one ulp below 1 in `w` already reads as
 * that much.
 */
function angleBetween(a: quat, b: quat) {
  const d = quat.multiply(quat.create(), quat.invert(quat.create(), a), b);
  return 2 * Math.atan2(Math.hypot(d[0], d[1], d[2]), Math.abs(d[3]));
}

/** Cumulative cursor displacements around a circle of radius `radius`, starting and ending at 0. */
function closedLoop(steps: number, radius: number) {
  const path: [number, number][] = [];
  for (let i = 0; i <= steps; ++i) {
    const theta = (2 * Math.PI * i) / steps;
    path.push([radius * Math.cos(theta) - radius, radius * Math.sin(theta)]);
  }
  return path;
}

/** Cumulative cursor displacements around a figure eight, starting and ending at 0. */
function figureEight(steps: number) {
  const path: [number, number][] = [];
  for (let i = 0; i <= steps; ++i) {
    const t = (2 * Math.PI * i) / steps;
    path.push([200 * Math.sin(t), 150 * Math.sin(2 * t)]);
  }
  return path;
}

/** Cumulative cursor displacements around a self-intersecting polygon. */
const polygon: [number, number][] = [
  [0, 0],
  [300, 120],
  [-80, 260],
  [190, -140],
  [-250, -60],
  [0, 0],
];

/**
 * Sets the orientation of `pose` to `base` composed with the rotation for a cumulative cursor
 * displacement of (`dx`, `dy`), bypassing `TrackballDrag`.  For the tests of the setter itself,
 * which need to choose the orientation they pass rather than reach it by dragging.
 */
function moveTo(
  pose: DisplayPose,
  base: quat,
  dx: number,
  dy: number,
  fixedPoint?: Float32Array,
) {
  pose.setOrientation(
    quat.multiply(
      quat.create(),
      base,
      perspectiveDragRotation(quat.create(), dx, dy),
    ),
    fixedPoint,
  );
}

/**
 * Runs `pose` through `path` the way a drag does: differencing the cumulative displacements
 * into the per-event increments a handler receives, and passing each one through a
 * `TrackballDrag`, which is the body of all three panel handlers.  The anchor is read from the
 * pose, so these tests fail if the mapping, the accumulation, or the setter is wrong.
 */
function dragAlong(
  pose: DisplayPose,
  path: [number, number][],
  fixedPoint?: Float32Array,
) {
  const drag = new TrackballDrag(perspectiveDragRotation);
  const orientation = quat.create();
  let prevX = 0;
  let prevY = 0;
  for (const [x, y] of path) {
    pose.setOrientation(
      drag.nextOrientation(
        orientation,
        pose.orientation.orientation,
        x - prevX,
        y - prevY,
      ),
      fixedPoint,
    );
    prevX = x;
    prevY = y;
  }
}

const startOrientation = quat.normalize(
  quat.create(),
  quat.fromValues(0.3, -0.5, 0.2, 0.8),
);

describe("DisplayPose.setOrientation", () => {
  it("ignores the orientations it passes through", () => {
    const direct = makePose([0, 0, 0], quat.clone(startOrientation));
    const indirect = makePose([0, 0, 0], quat.clone(startOrientation));
    const base = quat.clone(startOrientation);

    moveTo(direct, base, 130, -70);
    dragAlong(indirect, closedLoop(37, 250));
    moveTo(indirect, base, 130, -70);

    expect(
      angleBetween(
        direct.orientation.orientation,
        indirect.orientation.orientation,
      ),
    ).toBeLessThan(1e-6);
    direct.dispose();
    indirect.dispose();
  });

  it("dispatches the signals its callers redraw on", () => {
    // Without a fixed point only the orientation changes; with one the position changes as well.
    // In the xz and yz panels the viewer's own orientation follows `orientation.changed` through
    // `makeRelative`, so a missing dispatch stops the other panels from following the drag.
    // Nothing else in this file reads a signal.
    const pose = makePose([5, 11, -3], quat.clone(startOrientation));
    const base = quat.clone(startOrientation);
    let orientationChanges = 0;
    let positionChanges = 0;
    pose.orientation.changed.add(() => ++orientationChanges);
    pose.position.changed.add(() => ++positionChanges);

    moveTo(pose, base, 130, -70);
    expect(orientationChanges).toBe(1);
    expect(positionChanges).toBe(0);

    moveTo(pose, base, 60, 20, Float32Array.of(37, -18, 92));
    expect(orientationChanges).toBe(2);
    expect(positionChanges).toBe(1);
    pose.dispose();
  });

  it("returns to the starting orientation around a closed cursor path", () => {
    // Closed, self-intersecting, and figure-eight: three shapes a drag makes.  None of them
    // should matter, since the orientation is a function of where the cursor is and not of how it
    // got there, and that is the claim.
    for (const path of [closedLoop(360, 400), figureEight(720), polygon] as [
      number,
      number,
    ][][]) {
      const pose = makePose([0, 0, 0], quat.clone(startOrientation));
      dragAlong(pose, path);
      expect(
        angleBetween(pose.orientation.orientation, startOrientation),
      ).toBeLessThan(1e-6);
      pose.dispose();
    }
  });

  it("resumes from a rotation that arrives during a drag", () => {
    // The keyboard remains active while a mouse button is down, so `shift` with an arrow key can
    // turn the pose mid-gesture.  Run through a real pose rather than a bare `TrackballDrag`, so
    // that the drag reads its own output back with the rounding a float32 orientation introduces,
    // on both sides of the re-anchor.
    const pose = makePose([0, 0, 0], quat.clone(startOrientation));
    const drag = new TrackballDrag(perspectiveDragRotation);
    const out = quat.create();
    pose.setOrientation(
      drag.nextOrientation(out, pose.orientation.orientation, 240, 0),
    );
    pose.rotateRelative(kAxes[2], 0.1);
    const afterKey = quat.clone(pose.orientation.orientation);
    pose.setOrientation(
      drag.nextOrientation(out, pose.orientation.orientation, 0, 200),
    );
    const expected = quat.multiply(
      quat.create(),
      afterKey,
      perspectiveDragRotation(quat.create(), 0, 200),
    );
    expect(angleBetween(pose.orientation.orientation, expected)).toBeLessThan(
      1e-6,
    );
    pose.dispose();
  });

  it("normalizes the orientation it is given, with and without a fixed point", () => {
    // The fixed-point branch passes the stored orientation to `vec3.transformQuat`, which assumes
    // a unit quaternion, so a non-unit input would move the position and not merely store a bad
    // orientation.
    const fixedPoint = Float32Array.of(37, -18, 92);
    for (const fp of [undefined, fixedPoint]) {
      const pose = makePose([5, 11, -3], quat.clone(startOrientation));
      const local = fixedPointLocal(pose, fixedPoint);
      const target = quat.multiply(
        quat.create(),
        startOrientation,
        perspectiveDragRotation(quat.create(), 130, -70),
      );
      pose.setOrientation(quat.scale(quat.create(), target, 3), fp);
      expect(quat.length(pose.orientation.orientation)).toBeCloseTo(1, 6);
      expect(angleBetween(pose.orientation.orientation, target)).toBeLessThan(
        1e-6,
      );
      if (fp !== undefined) {
        expect(fixedPointError(pose, fixedPoint, local)).toBeLessThan(1e-5);
      }
      pose.dispose();
    }
  });
});

describe("DisplayPose.setOrientation with a fixed point", () => {
  const fixedPoint = Float32Array.of(37, -18, 92);

  it("holds the fixed point at every step of a drag", () => {
    const pose = makePose([5, 11, -3], quat.clone(startOrientation));
    const base = quat.clone(startOrientation);
    const expected = fixedPointLocal(pose, fixedPoint);
    closedLoop(180, 300).forEach(([dx, dy], step) => {
      moveTo(pose, base, dx, dy, fixedPoint);
      expect(
        fixedPointError(pose, fixedPoint, expected),
        `step ${step} of the drag`,
      ).toBeLessThan(1e-5);
    });
    pose.dispose();
  });

  it("holds the fixed point with anisotropic voxels", () => {
    // The isotropic fixture cannot see a dropped scale factor, because every factor cancels.
    // These voxels are 4 x 4 x 40 nm, and the position is where an electron-microscopy volume
    // puts it.
    const start = [120000, 80000, 31000];
    const far = Float32Array.of(120037, 79982, 31092);
    const pose = makePose(start, quat.clone(startOrientation), anisotropic);
    const base = quat.clone(startOrientation);
    const expected = fixedPointLocal(pose, far);
    closedLoop(180, 300).forEach(([dx, dy], step) => {
      moveTo(pose, base, dx, dy, far);
      expect(
        fixedPointError(pose, far, expected),
        `step ${step} of the drag`,
      ).toBeLessThan(1e-3);
    });
    pose.dispose();
  });

  it("holds the fixed point with a relative display scale", () => {
    // `relativeDisplayScales` multiplies the voxel scales going into the local frame and divides
    // by them coming back, and it is 1 for every dimension in the other fixtures, so this is the
    // only test that can see it dropped or indexed by the wrong dimension.
    const start = [100, 120000, 80000, 31000];
    const far = Float32Array.of(0, 120037, 79982, 31092);
    const pose = makePose(start, quat.clone(startOrientation), relativeScaled);
    const base = quat.clone(startOrientation);
    const expected = fixedPointLocal(pose, far);
    closedLoop(180, 300).forEach(([dx, dy], step) => {
      moveTo(pose, base, dx, dy, far);
      expect(
        fixedPointError(pose, far, expected),
        `step ${step} of the drag`,
      ).toBeLessThan(1e-3);
    });
    pose.dispose();
  });

  it("leaves a dimension that is not displayed alone", () => {
    // A drag must write only the dimensions it displays.  Playback, a scroll, or a Python client
    // may be moving another one meanwhile, and restoring the whole position vector on every move
    // would undo that.  The displayed dimensions here are 1, 2, and 3, so the method also has to
    // keep the index within the display apart from the index within the coordinate space.
    const pose = makePose(
      [100, 5, 11, -3],
      quat.clone(startOrientation),
      timeFirst,
    );
    const far = Float32Array.of(0, 37, -18, 92);
    const { displayRank, displayDimensionIndices } =
      pose.displayDimensions.value;
    expect(displayRank).toBe(3);
    expect(Array.from(displayDimensionIndices.subarray(0, 3))).toEqual([
      1, 2, 3,
    ]);
    const expected = fixedPointLocal(pose, far);
    const base = quat.clone(startOrientation);
    const path = closedLoop(60, 300);
    path.forEach(([dx, dy], i) => {
      // Playback, or a wheel scroll, advances a dimension the drag does not own.
      pose.position.value[0] = 100 + i;
      moveTo(pose, base, dx, dy, far);
      expect(
        fixedPointError(pose, far, expected),
        `step ${i} of the drag`,
      ).toBeLessThan(1e-5);
    });
    expect(pose.position.value[0]).toBe(100 + path.length - 1);
    pose.dispose();
  });

  it("ignores the orientations it passes through", () => {
    const direct = makePose([5, 11, -3], quat.clone(startOrientation));
    const indirect = makePose([5, 11, -3], quat.clone(startOrientation));
    const base = quat.clone(startOrientation);

    moveTo(direct, base, 130, -70, fixedPoint);
    dragAlong(indirect, closedLoop(37, 250), fixedPoint);
    moveTo(indirect, base, 130, -70, fixedPoint);

    expect(
      angleBetween(
        direct.orientation.orientation,
        indirect.orientation.orientation,
      ),
    ).toBeLessThan(1e-6);
    // The position is recomputed from the current pose on every call, so it accumulates float32
    // rounding that the single direct call does not.  The last test in this group measures it.
    for (let dim = 0; dim < 3; ++dim) {
      expect(
        Math.abs(indirect.position.value[dim] - direct.position.value[dim]),
      ).toBeLessThan(1e-3);
    }
    direct.dispose();
    indirect.dispose();
  });

  it("returns the position to a fraction of a voxel around a closed path", () => {
    // Each move recomputes the fixed point's local coordinates from the stored position and
    // stores a new one, so the rounding of that store accumulates.  It is proportional to the
    // magnitude of the coordinates, not to the distance dragged, which is why this fixture uses
    // coordinates where a volume is rather than near the origin.
    const start = [120000, 80000, 31000];
    const far = Float32Array.of(120037, 79982, 31092);
    const pose = makePose(start, quat.clone(startOrientation));
    dragAlong(pose, closedLoop(500, 400), far);
    // The orientation is rebuilt from the anchor on every move rather than accumulated, so a
    // closed path restores it to within the one float32 unit in the last place that normalizing
    // costs.
    expect(
      angleBetween(pose.orientation.orientation, startOrientation),
    ).toBeLessThan(1e-6);
    // The drift is a random walk: 0.041 voxels on this loop, and up to 0.24 over 169 nearby
    // ones.  The threshold is well above that range, since the failure this test guards against
    // moves the position by whole voxels.
    for (let dim = 0; dim < 3; ++dim) {
      expect(Math.abs(pose.position.value[dim] - start[dim])).toBeLessThan(0.5);
    }
    pose.dispose();
  });
});

describe("DisplayPose.rotateAbsolute", () => {
  const fixedPoint = Float32Array.of(37, -18, 92);

  it("composes the axis-angle rotation on the left", () => {
    const pose = makePose([5, 11, -3], quat.clone(startOrientation));
    const angle = 0.37;
    const expected = quat.multiply(
      quat.create(),
      quat.setAxisAngle(quat.create(), kAxes[1], angle),
      startOrientation,
    );
    pose.rotateAbsolute(kAxes[1], angle, fixedPoint);
    expect(angleBetween(pose.orientation.orientation, expected)).toBeLessThan(
      1e-6,
    );
    pose.dispose();
  });

  it("holds the fixed point", () => {
    const pose = makePose([5, 11, -3], quat.clone(startOrientation));
    const expected = fixedPointLocal(pose, fixedPoint);
    pose.rotateAbsolute(kAxes[0], -0.21, fixedPoint);
    expect(fixedPointError(pose, fixedPoint, expected)).toBeLessThan(1e-5);
    pose.dispose();
  });
});
