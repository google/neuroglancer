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

/**
 * @file Virtual trackball rotation for the perspective and slice views.
 *
 * Maps a cursor displacement, in CSS pixels, to a rotation through the exponential map of SO(3)
 * (https://en.wikipedia.org/wiki/Rotation_group_SO(3)#Exponential_map).  The rotation vector is
 * that displacement turned a quarter turn and scaled by a quarter degree per pixel, so it is
 * perpendicular to the drag and lies in the image plane the camera had when the drag began.
 *
 * The rotation is a function of the *cumulative* displacement since that moment, not an
 * accumulation of per-event increments.  That is what makes it path independent: a closed cursor
 * path returns the camera to the orientation it started from.  Composing increments does not,
 * because rotations do not commute, and the residual twist about the view axis is proportional, to
 * leading order, to the area the path encloses.
 *
 * No map can be both path independent and screen aligned everywhere, because a response that stays
 * screen aligned at every point is the composition of increments above, which is path dependent.
 * So the misalignment can be placed but not removed.  This map puts none along a straight drag from
 * the press, where dragging right yaws about the screen-up axis at every distance.  Elsewhere a
 * step *across* the drag also rolls the scene, in the ratio `tan(theta / 2)` once the drag has
 * turned through an angle `theta`: equal parts at 360 px, pure roll at 720 px with the pitch
 * reversed beyond, and no rotation at all at 1440 px.  Those distances are `RADIANS_PER_PIXEL` read
 * backwards rather than thresholds of their own.  Every drag re-anchors, as does a rotation
 * arriving from elsewhere during one, so `theta` counts only what has been turned since the last
 * of those.
 */

import { quat } from "#src/util/geom.js";

/** A quarter degree per pixel, so a full revolution takes 1440 pixels. */
const RADIANS_PER_PIXEL = ((1 / 4) * Math.PI) / 180;

/**
 * Computes the rotation for a cumulative cursor displacement of (`deltaX`, `deltaY`) pixels,
 * expressed in the camera frame in effect at the start of the drag.  Passing per-event increments
 * instead would defeat the path independence described above.
 *
 * SO(3) is a Lie group (https://en.wikipedia.org/wiki/Lie_group) and the rotation vectors are its
 * Lie algebra; the exponential map is the standard map between them.  The half angles below are
 * the unit quaternions, which cover SO(3) twice while sharing that algebra.
 *
 * Zero or non-finite input yields the identity rather than a degenerate axis.
 */
function trackballRotation(out: quat, deltaX: number, deltaY: number): quat {
  const length = Math.hypot(deltaX, deltaY);
  const angle = length * RADIANS_PER_PIXEL;
  // Both tests are needed: the first rejects a zero length, which would divide by zero below, and
  // the second rejects a NaN or infinite one.
  if (!(length > 1e-9) || !Number.isFinite(angle)) {
    return quat.identity(out);
  }
  // Rightward motion rotates about +y and downward motion about -x.
  const scale = Math.sin(angle / 2) / length;
  out[0] = -deltaY * scale;
  out[1] = deltaX * scale;
  out[2] = 0;
  out[3] = Math.cos(angle / 2);
  return out;
}

/** Rightward motion turns the camera to the right, and downward motion tips it down. */
export function perspectiveDragRotation(
  out: quat,
  deltaX: number,
  deltaY: number,
): quat {
  return trackballRotation(out, deltaX, deltaY);
}

/**
 * Rightward motion rotates in the opposite sense to the perspective view, while the vertical sense
 * is the same in both.  That asymmetry is deliberate, and is here rather than in the panel so that
 * the spec can check it.
 */
export function sliceViewDragRotation(
  out: quat,
  deltaX: number,
  deltaY: number,
): quat {
  return trackballRotation(out, -deltaX, deltaY);
}

/** One panel's sense of the mapping: `perspectiveDragRotation` or `sliceViewDragRotation`. */
export type DragRotationFunction = (
  out: quat,
  deltaX: number,
  deltaY: number,
) => quat;

/**
 * How far the orientation handed to `TrackballDrag` may differ from the one it last produced
 * before the drag takes the difference for a rotation from elsewhere and re-anchors on it.
 *
 * The margin is three orders wide on each side: a float32 write through
 * `DisplayPose.setOrientation` and a relative link's round trip together move an orientation by
 * about 1e-7 rad, while the smallest rotation any default binding produces is the 0.1 rad of the
 * `rotate-relative-*` actions.  A source that turns the pose by less than this on every move, such
 * as a scripted animation, is discarded instead.  Too tight a value is safe rather than dangerous:
 * the drag then composes increments, and the closed-path tests fail.
 */
const REANCHOR_THRESHOLD_RADIANS = 1e-4;

const tempQuat = quat.create();

/**
 * Returns the angle, in radians, of the rotation carrying `a` to `b`.
 *
 * Taken from the vector part rather than from `w`, since `2 * Math.acos(w)` reads one float32 ulp
 * as 6.9e-4 rad, larger than the threshold this serves, so a drag would re-anchor on its own
 * output.  `Math.abs` makes `q` and `-q`, the same rotation, compare equal.
 */
function angleBetween(a: quat, b: quat) {
  quat.invert(tempQuat, a);
  quat.multiply(tempQuat, tempQuat, b);
  return (
    2 *
    Math.atan2(
      Math.hypot(tempQuat[0], tempQuat[1], tempQuat[2]),
      Math.abs(tempQuat[3]),
    )
  );
}

/**
 * Accumulates the cursor displacement of one drag and reports the orientation it produces.
 *
 * The handlers receive per-event increments, so the running total and the orientation the drag
 * started from have to be stored between events.  Keeping them here also lets a test exercise
 * them directly, since exercising a panel needs a WebGL context.
 *
 * Construct one per mouse drag.  For touch, where no event reaching the action handler marks the
 * start of a gesture, keep one and pass `gestureId`.
 *
 * A rotation arriving from elsewhere during a drag, such as the one `shift` with an arrow key
 * produces, re-anchors it: the drag resumes from the new orientation instead of overwriting it.
 * Path independence therefore applies within each stretch of a drag between such rotations.
 * `REANCHOR_THRESHOLD_RADIANS` sets the threshold separating one from the rounding of the
 * drag's own output.
 */
export class TrackballDrag {
  private readonly anchorOrientation = quat.create();
  private readonly lastOrientation = quat.create();
  private anchored = false;
  private gestureId: number | undefined = undefined;
  private totalDeltaX = 0;
  private totalDeltaY = 0;

  constructor(private readonly rotation: DragRotationFunction) {}

  /**
   * Adds the increment (`deltaX`, `deltaY`) to the running total, then writes to `out` and returns
   * the orientation that total produces.
   *
   * Anchors at `currentOrientation`, and restarts the total, on the first call, whenever
   * `gestureId` differs from the value passed before, and whenever `currentOrientation` is more
   * than `REANCHOR_THRESHOLD_RADIANS` from the orientation last returned.
   */
  nextOrientation(
    out: quat,
    currentOrientation: quat,
    deltaX: number,
    deltaY: number,
    gestureId?: number,
  ): quat {
    if (
      !this.anchored ||
      gestureId !== this.gestureId ||
      angleBetween(this.lastOrientation, currentOrientation) >
        REANCHOR_THRESHOLD_RADIANS
    ) {
      quat.copy(this.anchorOrientation, currentOrientation);
      this.anchored = true;
      this.gestureId = gestureId;
      this.totalDeltaX = 0;
      this.totalDeltaY = 0;
    }
    this.totalDeltaX += deltaX;
    this.totalDeltaY += deltaY;
    this.rotation(out, this.totalDeltaX, this.totalDeltaY);
    quat.multiply(out, this.anchorOrientation, out);
    quat.copy(this.lastOrientation, out);
    return out;
  }
}
