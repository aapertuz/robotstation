import type { CameraFraming, ExplosionPartSpec, Vec3 } from "./model-manifest";

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (x <= edge0) return 0;
  if (x >= edge1) return 1;
  const t = (x - edge0) / (edge1 - edge0);
  return t * t * (3 - 2 * t);
}

export function evaluatePartPosition(rest: Vec3, part: ExplosionPartSpec, explode: number): Vec3 {
  const t = smoothstep(part.stageStart, part.stageEnd, explode);
  if (t === 0) return rest;

  return [
    rest[0] + part.offset[0] * t,
    rest[1] + part.offset[1] * t,
    rest[2] + part.offset[2] * t,
  ];
}

export function computeExplodeMaxDistance(framing: CameraFraming, explode: number): number {
  const t = smoothstep(0, 1, explode);
  return framing.maxDistanceAssembled + (framing.maxDistanceExploded - framing.maxDistanceAssembled) * t;
}

export function computeExplodeTarget(framing: CameraFraming, explode: number): Vec3 {
  const t = smoothstep(0, 1, explode);
  return [
    framing.target[0] + (framing.explodedTarget[0] - framing.target[0]) * t,
    framing.target[1] + (framing.explodedTarget[1] - framing.target[1]) * t,
    framing.target[2] + (framing.explodedTarget[2] - framing.target[2]) * t,
  ];
}

export function computeLogZoomDistance(
  currentDistance: number,
  direction: "in" | "out",
  minDistance: number,
  maxDistance: number,
  factor = 0.78,
): number {
  return clamp(
    direction === "in" ? currentDistance * factor : currentDistance / factor,
    minDistance,
    maxDistance,
  );
}

export function computeZoomBoundsState(
  distance: number,
  minDistance: number,
  maxDistance: number,
): { canZoomIn: boolean; canZoomOut: boolean } {
  const tolerance = Number.EPSILON * Math.max(1, maxDistance) * 8;
  return {
    canZoomIn: distance - minDistance > tolerance,
    canZoomOut: maxDistance - distance > tolerance,
  };
}
