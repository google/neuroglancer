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

// This file tests the mapping from cursor displacement to rotation, which the two per-panel
// functions perform and which is pure, and `TrackballDrag`, which stores the anchor and the
// running total of one drag.  What such a drag does to a camera, where the orientation it
// produces meets the position and the display dimensions, is tested in
// `src/navigation_state.spec.ts` with a real pose.

import { describe, expect, it } from "vitest";
import { kAxes, quat, vec3 } from "#src/util/geom.js";
import {
  perspectiveDragRotation,
  sliceViewDragRotation,
  TrackballDrag,
} from "#src/util/trackball.js";

/**
 * Returns the angle in radians between two unit quaternions, taking the shorter of the two
 * rotations they can represent.  Measured from the vector part: `2 * acos(w)` cannot resolve an
 * angle below 6.9e-4 rad on a float32 quaternion, because one ulp below 1 in `w` already reads as
 * that much.
 */
function angleBetween(a: quat, b: quat): number {
  const d = quat.multiply(quat.create(), quat.invert(quat.create(), a), b);
  // `atan2` of the two magnitudes does not depend on the scale, so `d` need not be normalized.
  return 2 * Math.atan2(Math.hypot(d[0], d[1], d[2]), Math.abs(d[3]));
}

/**
 * Returns the rotation vector of `q`, whose direction is the rotation axis and whose magnitude is
 * the rotation angle, taken in (-pi, pi].
 *
 * `quat.getAxisAngle` is `2 * acos(w)`, the formula `angleBetween` above avoids.  It is safe here
 * because the smallest angle any caller below passes is 31 degrees, where its error is about
 * 2e-7 rad.  Do not reach for it near zero.
 */
function rotationVector(q: quat): vec3 {
  const normalized = quat.normalize(quat.create(), q);
  const axis = vec3.create();
  const angle = quat.getAxisAngle(axis, normalized);
  return vec3.scale(axis, axis, angle > Math.PI ? angle - 2 * Math.PI : angle);
}

/** Float32 quaternions carry about 1e-7 relative precision, so 1e-6 rad is the useful floor. */
const tolerance = 1e-6;

/**
 * A quarter degree per pixel.  Written out here rather than imported, so that the expectations
 * below test the sensitivity instead of repeating whatever value the module defines.
 */
const radiansPerPixel = ((1 / 4) * Math.PI) / 180;

describe("perspectiveDragRotation", () => {
  it("returns the identity rather than NaN for degenerate input", () => {
    for (const [x, y] of [
      [0, 0],
      [1e-12, 0],
      [Number.NaN, 5],
      [5, Number.NaN],
      // `Math.hypot` returns `Infinity` for an infinite argument even beside a NaN, so an
      // infinite displacement passes a test for a positive length.
      [Number.POSITIVE_INFINITY, 0],
      [0, Number.NEGATIVE_INFINITY],
      [Number.POSITIVE_INFINITY, Number.NaN],
    ]) {
      const rotation = perspectiveDragRotation(quat.create(), x, y);
      expect(Array.from(rotation).every(Number.isFinite)).toBe(true);
      expect(angleBetween(rotation, quat.create())).toBeLessThan(tolerance);
    }
  });

  it("rotates by the distance dragged times a quarter degree per pixel", () => {
    for (const [x, y] of [
      [300, 0],
      [0, -220],
      [180, 240],
      [-96, -128],
    ]) {
      const expected = Math.hypot(x, y) * radiansPerPixel;
      const angle = vec3.length(
        rotationVector(perspectiveDragRotation(quat.create(), x, y)),
      );
      expect(angle).toBeCloseTo(expected, 5);
    }
  });

  it("rotates about an axis perpendicular to the drag, in the image plane", () => {
    // What makes the map path independent is that it is a function of the cumulative
    // displacement, whatever axis it uses.  The image-plane axis is what makes it the
    // exponential map, with no rotation about the view axis relative to the anchor frame.  That
    // is not a claim that the scene never rolls on screen, which the `@file` comment in
    // `trackball.ts` takes up.
    for (let x = -500; x <= 500; x += 125) {
      for (let y = -500; y <= 500; y += 125) {
        if (x === 0 && y === 0) continue;
        const axis = rotationVector(
          perspectiveDragRotation(quat.create(), x, y),
        );
        expect(Math.abs(axis[2])).toBeLessThan(tolerance);
        // Perpendicular to the drag direction, so the dot product with (x, y) vanishes.
        const scale = vec3.length(axis) * Math.hypot(x, y);
        expect(Math.abs(axis[0] * x + axis[1] * y) / scale).toBeLessThan(
          tolerance,
        );
      }
    }
  });

  it("imposes no limit on the rotation achievable in a single drag", () => {
    // One full revolution at a quarter degree per pixel.
    const fullRevolutionPixels = 1440;
    for (const revolutions of [1, 2, 4, 10]) {
      const rotation = perspectiveDragRotation(
        quat.create(),
        revolutions * fullRevolutionPixels,
        0,
      );
      expect(Array.from(rotation).every(Number.isFinite)).toBe(true);
      expect(angleBetween(rotation, quat.create())).toBeLessThan(tolerance);
    }
    // Forty-five degrees past the pole is reachable and is not clamped.
    const pastPole = perspectiveDragRotation(
      quat.create(),
      0,
      1.5 * (fullRevolutionPixels / 4),
    );
    expect(angleBetween(pastPole, quat.create())).toBeCloseTo(
      (1.5 * Math.PI) / 2,
      5,
    );
    // Whole revolutions all map to the identity, so they cannot detect a map that is wrong
    // between them.  Three fractions can: past half a turn the scalar part of the quaternion
    // goes negative, and a clamp at one turn or at four would take effect at the second and the
    // third.
    for (const turns of [0.75, 2.5, 10.25]) {
      const rotation = perspectiveDragRotation(
        quat.create(),
        turns * fullRevolutionPixels,
        0,
      );
      const expected = quat.setAxisAngle(
        quat.create(),
        kAxes[1],
        turns * 2 * Math.PI,
      );
      expect(angleBetween(rotation, expected)).toBeLessThan(tolerance);
    }
  });

  it("yaws about +y for horizontal motion and pitches about -x for vertical", () => {
    // A single-axis move is the one case where the map reduces to a per-axis rotation, so these
    // are the expectations the panels can be checked against, in `trackball_drag.browser_test.ts`.
    for (const delta of [-300, -37, -1, 1, 37, 300]) {
      expect(
        angleBetween(
          perspectiveDragRotation(quat.create(), delta, 0),
          quat.setAxisAngle(
            quat.create(),
            kAxes[1],
            ((delta / 4.0) * Math.PI) / 180.0,
          ),
        ),
      ).toBeLessThan(tolerance);
      expect(
        angleBetween(
          perspectiveDragRotation(quat.create(), 0, delta),
          quat.setAxisAngle(
            quat.create(),
            kAxes[0],
            ((-delta / 4.0) * Math.PI) / 180.0,
          ),
        ),
      ).toBeLessThan(tolerance);
    }
  });
});

describe("sliceViewDragRotation", () => {
  it("yaws about -y for horizontal motion and pitches about -x for vertical", () => {
    // The horizontal sense is the opposite of the perspective view's and the vertical sense is
    // the same, a deliberate asymmetry.
    for (const delta of [-250, -40, -1, 1, 40, 250]) {
      expect(
        angleBetween(
          sliceViewDragRotation(quat.create(), delta, 0),
          quat.setAxisAngle(
            quat.create(),
            kAxes[1],
            ((-delta / 4.0) * Math.PI) / 180.0,
          ),
        ),
      ).toBeLessThan(tolerance);
      expect(
        angleBetween(
          sliceViewDragRotation(quat.create(), 0, delta),
          quat.setAxisAngle(
            quat.create(),
            kAxes[0],
            ((-delta / 4.0) * Math.PI) / 180.0,
          ),
        ),
      ).toBeLessThan(tolerance);
    }
  });

  it("differs from perspectiveDragRotation only in the horizontal sense", () => {
    for (const [x, y] of [
      [120, 0],
      [0, 90],
      [-70, 210],
    ]) {
      expect(
        angleBetween(
          sliceViewDragRotation(quat.create(), x, y),
          perspectiveDragRotation(quat.create(), -x, y),
        ),
      ).toBeLessThan(tolerance);
    }
    // And the two do differ, so a wrapper that forgot the negation would fail above.
    expect(
      angleBetween(
        sliceViewDragRotation(quat.create(), 120, 0),
        perspectiveDragRotation(quat.create(), 120, 0),
      ),
    ).toBeGreaterThan(0.1);
  });
});

describe("TrackballDrag", () => {
  const start = quat.normalize(
    quat.create(),
    quat.fromValues(0.3, -0.5, 0.2, 0.8),
  );

  /**
   * Runs `drag` along `path`, which gives cumulative displacements, by differencing it into the
   * per-event increments a handler receives.  Each result becomes the current orientation of the
   * next call, as the pose does in a panel.
   */
  function dragAlong(
    drag: TrackballDrag,
    current: quat,
    path: [number, number][],
    gestureId?: number,
  ) {
    const out = quat.create();
    let prevX = 0;
    let prevY = 0;
    for (const [x, y] of path) {
      drag.nextOrientation(out, current, x - prevX, y - prevY, gestureId);
      quat.copy(current, out);
      prevX = x;
      prevY = y;
    }
    return current;
  }

  /** The orientation a drag of (`x`, `y`) from `base` should reach. */
  function expected(base: quat, x: number, y: number) {
    return quat.multiply(
      quat.create(),
      base,
      perspectiveDragRotation(quat.create(), x, y),
    );
  }

  /**
   * A second gesture takes a different path from the first.  With the same one, two gestures
   * compose to a rotation about the same axis as one gesture of twice the displacement, so the
   * test below could not tell a re-anchor from a continuation.
   */
  const backwardsL: [number, number][] = [
    [0, -70],
    [0, -150],
    [0, -260],
    [-90, -260],
    [-180, -260],
  ];

  const lShaped: [number, number][] = [
    [40, 0],
    [120, 0],
    [240, 0],
    [240, 60],
    [240, 130],
    [240, 200],
  ];

  it("follows the cumulative displacement rather than the latest increment", () => {
    // The drag starts from an orientation carrying a roll about the view axis, which no single
    // drag from `start` could have reached, so the anchor it builds on is the orientation it is
    // given and not one the mapping could have produced on its own.
    const drag = new TrackballDrag(perspectiveDragRotation);
    const rolled = quat.multiply(
      quat.create(),
      start,
      quat.setAxisAngle(quat.create(), vec3.fromValues(0, 0, 1), 0.9),
    );
    const reached = dragAlong(drag, quat.clone(rolled), lShaped);
    expect(angleBetween(reached, expected(rolled, 240, 200))).toBeLessThan(
      tolerance,
    );
  });

  it("returns to the anchor orientation around a closed cursor path", () => {
    const drag = new TrackballDrag(perspectiveDragRotation);
    const path: [number, number][] = [];
    for (let i = 0; i <= 360; ++i) {
      const theta = (2 * Math.PI * i) / 360;
      path.push([400 * Math.cos(theta) - 400, 400 * Math.sin(theta)]);
    }
    const reached = dragAlong(drag, quat.clone(start), path);
    expect(angleBetween(reached, start)).toBeLessThan(tolerance);
  });

  it("keeps one anchor for the length of a gesture", () => {
    const drag = new TrackballDrag(perspectiveDragRotation);
    const reached = dragAlong(drag, quat.clone(start), lShaped, 7);
    expect(angleBetween(reached, expected(start, 240, 200))).toBeLessThan(
      tolerance,
    );
  });

  it("re-anchors on a new gesture id and inherits none of the previous displacement", () => {
    // A key that does not change between gestures makes the second drag replay the first one's
    // anchor and total, which is why the gesture boundary and not the touch identifier is what
    // restarts the accumulation.
    const drag = new TrackballDrag(perspectiveDragRotation);
    const current = quat.clone(start);
    dragAlong(drag, current, lShaped, 1);
    const afterFirst = quat.clone(current);
    dragAlong(drag, current, backwardsL, 2);
    expect(
      angleBetween(current, expected(afterFirst, -180, -260)),
    ).toBeLessThan(tolerance);
  });

  it("picks up an orientation change made between two gestures", () => {
    const drag = new TrackballDrag(perspectiveDragRotation);
    const current = quat.clone(start);
    dragAlong(drag, current, lShaped, 1);
    // A keyboard rotate, a snap, or a state update arrives while no finger is down.
    quat.multiply(
      current,
      current,
      quat.setAxisAngle(quat.create(), vec3.fromValues(0, 0, 1), 0.4),
    );
    const afterRoll = quat.clone(current);
    dragAlong(drag, current, backwardsL, 2);
    expect(angleBetween(current, expected(afterRoll, -180, -260))).toBeLessThan(
      tolerance,
    );
  });

  it("picks up an orientation change made during a gesture", () => {
    // A rotation can arrive with the button still down, because the keyboard stays active through a
    // drag.  The angle injected here is the 0.1 rad of the `rotate-relative-*` actions, which
    // `shift` with an arrow key and the `r` and `e` keys all produce.  It is the smallest such
    // rotation, so a re-anchor threshold too large to catch it fails this test.
    const drag = new TrackballDrag(perspectiveDragRotation);
    const current = quat.clone(start);
    dragAlong(drag, current, lShaped.slice(0, 3));
    quat.multiply(
      current,
      current,
      quat.setAxisAngle(quat.create(), vec3.fromValues(0, 0, 1), 0.1),
    );
    const afterRoll = quat.clone(current);
    const reached = drag.nextOrientation(quat.create(), current, 0, 200);
    expect(angleBetween(reached, expected(afterRoll, 0, 200))).toBeLessThan(
      tolerance,
    );
  });

  it("holds its anchor through a change too small to come from elsewhere", () => {
    const drag = new TrackballDrag(perspectiveDragRotation);
    const current = quat.clone(start);
    dragAlong(drag, current, lShaped.slice(0, 3));
    // Writing an orientation through the pose normalizes it into a float32 array, and a relative
    // link multiplies it out and back, so what the next move reads differs from what was written
    // by about 1e-7 rad.  This is a hundred times that, and a ten-thousandth of the injection in
    // the test above.  The two together bracket the re-anchor threshold between 1e-5 and 0.1 rad.
    // Re-anchoring here would compose the two legs of the path and leave about half a radian of
    // twist.
    quat.multiply(
      current,
      current,
      quat.setAxisAngle(quat.create(), vec3.fromValues(0, 0, 1), 1e-5),
    );
    const reached = drag.nextOrientation(quat.create(), current, 0, 200);
    expect(angleBetween(reached, expected(start, 240, 200))).toBeLessThan(
      tolerance,
    );
  });

  it("treats q and -q as the same orientation", () => {
    // A quaternion and its negation are the same rotation, so a pose rewritten with the opposite
    // sign must not read as a rotation of a full turn and re-anchor.  Nothing in the tree flips
    // the sign today, so this test is the only one that would fail if the `Math.abs` in
    // `angleBetween` were removed.
    const drag = new TrackballDrag(perspectiveDragRotation);
    const current = quat.clone(start);
    dragAlong(drag, current, lShaped.slice(0, 3));
    quat.scale(current, current, -1);
    const reached = drag.nextOrientation(quat.create(), current, 0, 200);
    expect(angleBetween(reached, expected(start, 240, 200))).toBeLessThan(
      tolerance,
    );
  });

  it("applies the rotation function it was given", () => {
    // That the two wrappers differ is asserted by "differs from perspectiveDragRotation only in
    // the horizontal sense" above; this test only has to show that the one it was given is used.
    const slice = new TrackballDrag(sliceViewDragRotation);
    const fromSlice = dragAlong(slice, quat.clone(start), lShaped);
    expect(
      angleBetween(
        fromSlice,
        quat.multiply(
          quat.create(),
          start,
          sliceViewDragRotation(quat.create(), 240, 200),
        ),
      ),
    ).toBeLessThan(tolerance);
  });
});
