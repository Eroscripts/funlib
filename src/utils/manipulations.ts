import type { ms, pos, seconds, speed } from "../types";
import { FunAction } from "..";
import { secondsToDuration } from "./converter";
import {
  absSpeedBetween,
  clamplerp,
  lerp,
  listToSum,
  minBy,
  speedBetween,
  unlerp,
} from "./misc";

/**
 * Finds the index of the action at or immediately before the specified time.
 * Returns `0` if the time is before the first action.
 * Returns rightmost of actions with same `at`
 */
export function binaryFindLeftBorder(actions: FunAction[], at: ms): number {
  if (actions.length <= 1) return 0;
  if (at < actions[0].at) return 0;
  if (at > actions.at(-1)!.at) return actions.length - 1;

  let left = 0;
  let right = actions.length - 1;

  while (left < right) {
    const mid = Math.floor((left + right) / 2);
    if (actions[mid].at < at) {
      left = mid + 1;
    } else {
      right = mid;
    }
  }

  // Always return the left border (the action at or before the time)
  if (left > 0 && actions[left].at > at) {
    return left - 1;
  }
  return left;
}

export function clerpAt(actions: FunAction[], at: ms): pos {
  if (actions.length === 0) return 50 as pos;
  if (actions.length === 1) return actions[0].pos;
  if (at <= actions[0].at) return actions[0].pos;
  if (at >= actions.at(-1)!.at) return actions.at(-1)!.pos;

  const leftIndex = binaryFindLeftBorder(actions, at);
  const leftAction = actions[leftIndex];
  const rightAction = actions[leftIndex + 1];

  if (at === leftAction.at) return leftAction.pos;
  if (!rightAction) return leftAction.pos;

  return clamplerp(
    at,
    leftAction.at,
    rightAction.at,
    leftAction.pos,
    rightAction.pos,
  ) as pos;
}

/**
 * Determines if an action at given index is a peak
 * @returns -1 for valley, 0 for neither, 1 for peak
 */
export function isPeak(actions: FunAction[], index: number): -1 | 0 | 1 {
  const action = actions[index];
  const prevAction = actions[index - 1];
  const nextAction = actions[index + 1];

  // if there is no prev or next action, it's a peak because we need peaks at corners
  if (!prevAction && !nextAction) return 1;
  if (!prevAction) {
    const speedFrom = speedBetween(action, nextAction);
    return speedFrom < 0 ? 1 : 1;
  }
  if (!nextAction) {
    const speedTo = speedBetween(prevAction, action);
    return speedTo > 0 ? -1 : -1;
  }

  const speedTo = speedBetween(prevAction, action);
  const speedFrom = speedBetween(action, nextAction);

  if (Math.sign(speedTo) === Math.sign(speedFrom)) return 0;

  if (speedTo > speedFrom) return 1;
  if (speedTo < speedFrom) return -1;
  return 0;
}

/**
 * Converts an array of actions into an array of lines with speed calculations
 */
export function actionsToLines(actions: FunAction[]) {
  type ActionLine = [FunAction, FunAction, number] & {
    speed: number;
    absSpeed: number;
    speedSign: number;
    dat: number;
    atStart: ms;
    atEnd: ms;
  };
  const out: ActionLine[] = [];
  for (let i = 1; i < actions.length; i++) {
    const p = actions[i - 1];
    const e = actions[i];
    if (p.at >= e.at) continue;
    const speed = speedBetween(p, e);
    const absSpeed = Math.abs(speed);
    const line = [p, e, absSpeed] as ActionLine;
    line.speed = speed;
    line.absSpeed = absSpeed;
    line.speedSign = Math.sign(speed);
    line.dat = e.at - p.at;
    line.atStart = p.at;
    line.atEnd = e.at;
    out.push(line);
  }
  return out;
}

/**
 * Filters actions to create a zigzag pattern by removing actions with same direction changes
 */
export function actionsToZigzag(actions: FunAction[]) {
  return actions.filter((_, i) => isPeak(actions, i)).map((e) => e.clone());
}

/**
 * Merges line segments with similar speeds within a time limit
 */
export function mergeLinesSpeed(
  lines: ReturnType<typeof actionsToLines>,
  mergeLimit: number,
) {
  if (!mergeLimit) return lines;
  const len = lines.length;
  let j = 0;
  for (let i = 0; i < len - 1; i = j + 1) {
    const sign = lines[i].speedSign;
    for (j = i; j < len - 1; j++) {
      if (sign !== lines[j + 1].speedSign) break;
    }
    if (i === j) continue;
    let totalDat = 0;
    let weighted = 0;
    for (let k = i; k <= j; k++) {
      const l = lines[k];
      totalDat += l.dat;
      weighted += l.absSpeed * l.dat;
    }
    if (totalDat > mergeLimit) continue;
    const avgSpeed = weighted / totalDat;
    for (let k = i; k <= j; k++) {
      lines[k][2] = avgSpeed;
    }
  }
  return lines;
}

/**
 * Calculates weighted average speed from a set of lines
 */
export function calculateWeightedSpeed(
  lines: ReturnType<typeof actionsToLines>,
): number {
  if (lines.length === 0) return 0;
  return (
    listToSum(lines.map((e) => e.absSpeed * e.dat)) /
    listToSum(lines.map((e) => e.dat))
  );
}

/**
 * Smooths out action positions using a moving average
 */
export function smoothActions(
  actions: FunAction[],
  windowSize: number = 3,
): FunAction[] {
  if (windowSize < 2) return actions;
  return actions.map((action, i, arr) => {
    const start = Math.max(0, i - Math.floor(windowSize / 2));
    const end = Math.min(arr.length, start + windowSize);
    const window = arr.slice(start, end);
    const avgPos = window.reduce((sum, a) => sum + a.pos, 0) / window.length;
    return new FunAction({
      at: action.at,
      pos: avgPos,
    });
  });
}

export function actionsAverageSpeed(actions: FunAction[]) {
  const fast: FunAction[] = [];
  let prevPeak: FunAction | undefined;
  for (let i = 0; i < actions.length; i++) {
    if (isPeak(actions, i) === 0) continue;
    const peak = actions[i];
    if (prevPeak && Math.abs(speedBetween(prevPeak, peak)) > 30) {
      fast.push(peak);
    }
    prevPeak = peak;
  }

  let weightedSum = 0;
  let totalDat = 0;
  for (let i = 0; i < fast.length; i++) {
    const e = fast[i];
    const next = fast[i + 1];
    if (!next) continue;
    const datNext = next.at - e.at;
    totalDat += datNext;
    const prev = fast[i - 1];
    if (prev) {
      weightedSum += Math.abs(speedBetween(prev, e)) * datNext;
    }
  }
  return weightedSum / (totalDat || 1);
}
/**
 * while the device speed may be lower then the script's max speed
 * the device doesn't have to actually reach it - it needs just enough so to reach the next peak fast enough
 */
export function actionsRequiredMaxSpeed(actions: FunAction[]): speed {
  const len = actions.length;
  if (len < 2) return 0;

  let maxSpeed = 0;
  let nextPeakIndex = 0;
  for (let i = 0; i < len; i++) {
    if (nextPeakIndex === i) {
      nextPeakIndex = -1;
      for (let k = i + 1; k < len; k++) {
        if (isPeak(actions, k) !== 0) {
          nextPeakIndex = k;
          break;
        }
      }
      if (nextPeakIndex === -1) break;
    }
    const a = actions[i];
    const nextPeak = actions[nextPeakIndex];
    if (!nextPeak) break;
    if (nextPeak.at - a.at >= 50) {
      const s = Math.abs(speedBetween(a, nextPeak));
      if (s > maxSpeed) maxSpeed = s;
    }
  }

  return maxSpeed;
}

/**
 * Smooths a 1D animation curve using a weighted moving average
 * @param curve - The original curve data points with time and position
 * @param timeRadius - Number of neighboring points to consider (odd number recommended)
 * @param iterations - Number of smoothing passes to apply
 * @param preserveEnds - Whether to keep the start/end points unchanged
 * @returns The smoothed curve (modified in place)
 */
export function smoothCurve(
  curve: FunAction[],
  timeRadius: ms = 50,
  iterations: number = 1,
  preserveEnds: boolean = false,
): FunAction[] {
  const radius = 5;

  const positions = curve.map((e) => e.pos);

  for (let iter = 0; iter < iterations; iter++) {
    for (let i = 0; i < curve.length; i++) {
      if (preserveEnds && (i === 0 || i === curve.length - 1)) {
        continue;
      }

      let sum = 0;
      let weightSum = 0;

      for (let j = -radius; j <= radius; j++) {
        const index = i + j;
        if (index >= 0 && index < curve.length) {
          // triangular weight distribution
          const weight = Math.max(
            0,
            timeRadius - Math.abs(curve[index].at - curve[i].at),
          );
          sum += positions[index] * weight;
          weightSum += weight;
        }
      }

      curve[i].pos = positions[i] = sum / weightSum;
    }
  }

  return curve;
}

/**
 * Splits a curve into segments between peaks
 */
export function splitToSegments(actions: FunAction[]): FunAction[][] {
  const segments: FunAction[][] = [];
  let prevPeakIndex = -1;

  // Find segments between peaks
  for (let i = 0; i < actions.length; i++) {
    if (isPeak(actions, i) !== 0) {
      if (prevPeakIndex !== -1) {
        segments.push(actions.slice(prevPeakIndex, i + 1));
      }
      prevPeakIndex = i;
    }
  }

  return segments;
}

/**
 * Connects segments back into a single array of actions
 */
export function connectSegments(segments: FunAction[][]): FunAction[] {
  return segments.flat().filter((e, i, a) => e !== a[i - 1]);
}

/**
 * Removes redundant points from a curve where points lie on nearly straight lines
 */
export function simplifyLinearCurve(curve: FunAction[], threshold: number) {
  if (curve.length <= 2) {
    return curve; // Nothing to simplify
  }

  const segments = splitToSegments(curve);
  const simplifiedSegments = segments.map((segment) => {
    // First check if the entire segment can be simplified to just endpoints
    if (lineDeviation(segment) <= threshold) {
      return [segment[0], segment.at(-1)!];
    }

    const result = [segment[0]];
    let startIdx = 0;

    // Examine each potential line segment
    while (startIdx < segment.length - 1) {
      let endIdx = startIdx + 2; // At least consider the next point

      // Try to extend the current line segment as far as possible
      while (endIdx <= segment.length - 1) {
        // Check if the current segment is straight enough
        if (lineDeviation(segment.slice(startIdx, endIdx + 1)) > threshold) {
          break;
        }
        endIdx++;
      }

      // We've found the longest valid line segment
      endIdx = Math.max(startIdx + 1, endIdx - 1);

      // Add the endpoint of this segment to our result
      result.push(segment[endIdx]);

      // Move to the next segment
      startIdx = endIdx;
    }

    return result;
  });

  return connectSegments(simplifiedSegments);
}

const HANDY_MAX_SPEED = 550;
const HANDY_MIN_INTERVAL = 60;
const HANDY_MAX_STRAIGHT_THRESHOLD = 3;
/**
 * Handy has a max speed and a min interval between actions
 * This function will smooth the actions to fit those constraints
 */
export function handySmooth(actions: FunAction[]): FunAction[] {
  actions = actions.map((e) => e.clone());
  // pass 0: round at values
  actions.map((e) => (e.pos = Math.round(e.pos)));

  // pass 1: split into segments of [peak, ...nonpeaks, peak]
  const segments = splitToSegments(actions);

  // pass 2: remove non-peak actions that are too close to peaks
  function simplifySegment(segment: FunAction[]): FunAction[] {
    if (segment.length <= 2) return segment;
    const first = segment[0],
      last = segment.at(-1)!;
    let middle = segment.slice(1, -1);

    if (lineDeviation(segment) <= HANDY_MAX_STRAIGHT_THRESHOLD)
      return [first, last];
    if (absSpeedBetween(first, last) > HANDY_MAX_SPEED) return [first, last];

    // split to 2 parts cannot create too high speed
    middle = middle.filter((e) => {
      const speed = absSpeedBetween(first, e);
      const restSpeed = absSpeedBetween(e, last);
      return speed < HANDY_MAX_SPEED && restSpeed < HANDY_MAX_SPEED;
    });

    // middle cannot contain points too close to first or last
    middle = middle.filter((e) => {
      return (
        e.at - first.at >= HANDY_MIN_INTERVAL &&
        last.at - e.at >= HANDY_MIN_INTERVAL
      );
    });

    if (!middle.length) return [first, last];
    if (middle.length === 1) {
      return straigten([first, middle[0], last]);
    }

    const middleDuration = middle.at(-1)!.at - middle[0].at;
    if (middleDuration < HANDY_MIN_INTERVAL) {
      // can place only a single point in the middle
      // find the point that is closest to the middle of the segment
      const middlePoint = minBy(middle, (e) =>
        Math.abs(e.at - middleDuration / 2),
      );
      return straigten([first, middlePoint, last]);
    }

    function straigten(segment: FunAction[]): FunAction[] {
      if (segment.length <= 2) return segment;
      if (lineDeviation(segment) <= HANDY_MAX_STRAIGHT_THRESHOLD)
        return [segment[0], segment.at(-1)!];
      return segment;
    }

    return [first, ...simplifySegment(middle), last];
  }

  const filteredSegments = segments.map((segment) => {
    return simplifySegment(segment);
  });
  let filteredActions = connectSegments(filteredSegments);

  // pass 3: merge points that are too close to each other
  for (let i = 1; i < filteredActions.length; i++) {
    // merge only poins that have <30 speed
    const current = filteredActions[i];
    const prev = filteredActions[i - 1];
    if (
      isPeak(filteredActions, i) === 0 &&
      isPeak(filteredActions, i - 1) === 0
    )
      continue;
    const speed = absSpeedBetween(prev, current);
    if (speed > 10) continue;

    prev.pos = lerp(prev.pos, current.pos, 0.5);
    prev.at = lerp(prev.at, current.at, 0.5);
    // remove current point
    filteredActions.splice(i, 1);
    i--;

    // // If points are too close, remove the current point and adjust the previous point
    // if (current.at - prev.at < HANDY_MIN_INTERVAL) {
    //   // If points are too close, remove the current point and adjust the previous point
    //   // to be at the weighted average position based on time
    //   const nextPoint = filteredActions[i + 1]
    //   if (!nextPoint) continue // Skip if this is the last point

    //   const totalTime = nextPoint.at - prev.at
    //   const t = (current.at - prev.at) / totalTime
    //   prev.pos = lerp(prev.pos, nextPoint.pos, t)

    //   // Remove the current point
    //   filteredActions.splice(i, 1)
    //   i-- // Adjust index since we removed an element
    // }
  }

  // filteredActions = filteredActions // linkList is noop

  // pass 4: if the speed between two points is too high, move them closer together

  filteredActions = limitPeakSpeed(filteredActions, HANDY_MAX_SPEED);

  // pass 5: simplify the curve
  filteredActions = simplifyLinearCurve(
    filteredActions,
    HANDY_MAX_STRAIGHT_THRESHOLD,
  );

  // pass 6: round at and pos values
  filteredActions.forEach((e) => {
    e.at = Math.round(e.at);
    e.pos = Math.round(e.pos);
  });

  return filteredActions;
}

/**
 * Calculates maximum deviation of points from a straight line between endpoints
 */
export function lineDeviation(actions: FunAction[]): number {
  if (actions.length <= 2) return 0;

  const first = actions[0];
  const last = actions.at(-1)!;

  let maxDeviation = 0;
  // Check each point's distance from the line between first and last
  for (let i = 1; i < actions.length - 1; i++) {
    const t = (actions[i].at - first.at) / (last.at - first.at);
    const expectedPos = first.pos + (last.pos - first.pos) * t;
    const deviation = Math.abs(actions[i].pos - expectedPos);

    if (deviation > maxDeviation) maxDeviation = deviation;
  }
  return maxDeviation;
}

export function limitPeakSpeed(
  actions: FunAction[],
  maxSpeed: number,
): FunAction[] {
  const peaks = actionsToZigzag(actions);

  const poss = peaks.map((e) => e.pos);
  for (let i = 0; i < 10; i++) {
    let retry = false;
    // First calculate all changes
    const lchanges = Array.from({ length: poss.length }, () => 0);
    const rchanges = Array.from({ length: poss.length }, () => 0);
    for (let l = 0, r = 1; r < poss.length; l++, r++) {
      const left = peaks[l],
        right = peaks[r];
      const absSpeed = Math.abs(speedBetween(left, right));
      if (absSpeed <= maxSpeed) continue;
      const height = right.pos - left.pos;
      const changePercent = (absSpeed - maxSpeed) / absSpeed;
      const totalChange = height * changePercent;
      // Split into left and right changes
      lchanges[l] += totalChange / 2;
      rchanges[r] -= totalChange / 2;
    }
    // Merge changes first
    const changes = Array.from({ length: poss.length }, (_, i) => {
      const lchange = lchanges[i];
      const rchange = rchanges[i];
      // If signs are different, use the max absolute value with original sign
      // If signs are same, sum them
      return Math.sign(lchange) === Math.sign(rchange)
        ? Math.abs(lchange) > Math.abs(rchange)
          ? lchange
          : rchange
        : lchange + rchange;
    });
    // Apply all changes at once
    for (let i = 0; i < poss.length; i++) {
      poss[i] += changes[i];
      peaks[i].pos = poss[i];
    }

    const speed = Math.max(
      ...peaks.map((peak, idx) => {
        const next = peaks[idx + 1];
        return next ? Math.abs(speedBetween(peak, next)) : 0;
      }),
    );
    if (speed > maxSpeed) {
      retry = true;
    }

    if (!retry) break;
  }

  const segments = splitToSegments(actions);
  for (let i = 0; i < segments.length; i++) {
    const newLeftPos = peaks[i].pos,
      newRightPos = peaks[i + 1].pos;
    const segment = segments[i];
    const leftAt = segment[0].at,
      rightAt = segment.at(-1)!.at;
    for (let j = 0; j < segment.length; j++) {
      segment[j].pos = lerp(
        newLeftPos,
        newRightPos,
        unlerp(leftAt, rightAt, segment[j].at),
      );
    }
  }

  return connectSegments(segments);
}

/**
 * Generates statistics for a funscript's actions
 */
export function toStats(
  actions: FunAction[],
  options: { durationSeconds: seconds },
) {
  const MaxSpeed = actionsRequiredMaxSpeed(actions);
  const AvgSpeed = actionsAverageSpeed(actions);

  return {
    Duration: secondsToDuration(options.durationSeconds),
    Actions: actions.filter((_, i) => isPeak(actions, i) !== 0).length,
    MaxSpeed: Math.round(MaxSpeed),
    AvgSpeed: Math.round(AvgSpeed),
  };
}
