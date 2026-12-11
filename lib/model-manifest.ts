export type Vec3 = readonly [x: number, y: number, z: number];

export type CameraFraming = Readonly<{
  assembledRadius: number;
  explodedRadius: number;
  target: Vec3;
  explodedTarget: Vec3;
  initialPosition: Vec3;
  fovDeg: number;
  near: number;
  far: number;
  minDistance: number;
  maxDistanceAssembled: number;
  maxDistanceExploded: number;
  floorY: number;
}>;

export type ExplosionPartSpec = Readonly<{
  name: string;
  subassembly: string;
  offset: Vec3;
  stageStart: number;
  stageEnd: number;
}>;

export type ModelManifest = Readonly<{
  slug: string;
  version: string;
  sha256: string;
  modelUrl: string;
  byteSize: number;
  partCount: number;
  framing: CameraFraming;
  parts: readonly ExplosionPartSpec[];
}>;

export type ViewerState = Readonly<{
  status: "loading" | "ready" | "unavailable";
  canZoomIn: boolean;
  canZoomOut: boolean;
}>;

function invalid(field: string, expected: string): never {
  throw new Error(`Invalid active model manifest: ${field} must be ${expected}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (!isRecord(value)) invalid(field, "an object");
  return value;
}

function nonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    invalid(field, "a non-empty string");
  }
  return value;
}

function finite(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    invalid(field, "a finite number");
  }
  return value;
}

function positive(value: unknown, field: string): number {
  const number = finite(value, field);
  if (number <= 0) invalid(field, "positive");
  return number;
}

function positiveInteger(value: unknown, field: string): number {
  const number = positive(value, field);
  if (!Number.isSafeInteger(number)) invalid(field, "a positive integer");
  return number;
}

function vec3(value: unknown, field: string): Vec3 {
  if (!Array.isArray(value) || value.length !== 3) {
    invalid(field, "a three-element vector");
  }
  return [finite(value[0], field), finite(value[1], field), finite(value[2], field)];
}

function parseFraming(value: unknown): CameraFraming {
  const row = record(value, "camera_framing");
  const framing: CameraFraming = {
    assembledRadius: positive(row.assembledRadius, "camera_framing.assembledRadius"),
    explodedRadius: positive(row.explodedRadius, "camera_framing.explodedRadius"),
    target: vec3(row.target, "camera_framing.target"),
    explodedTarget: vec3(row.explodedTarget, "camera_framing.explodedTarget"),
    initialPosition: vec3(row.initialPosition, "camera_framing.initialPosition"),
    fovDeg: positive(row.fovDeg, "camera_framing.fovDeg"),
    near: positive(row.near, "camera_framing.near"),
    far: positive(row.far, "camera_framing.far"),
    minDistance: positive(row.minDistance, "camera_framing.minDistance"),
    maxDistanceAssembled: positive(row.maxDistanceAssembled, "camera_framing.maxDistanceAssembled"),
    maxDistanceExploded: positive(row.maxDistanceExploded, "camera_framing.maxDistanceExploded"),
    floorY: finite(row.floorY, "camera_framing.floorY"),
  };

  if (framing.fovDeg >= 180) invalid("camera_framing.fovDeg", "less than 180 degrees");
  if (framing.far <= framing.near) invalid("camera_framing.far", "greater than near");
  if (
    framing.maxDistanceAssembled <= framing.minDistance ||
    framing.maxDistanceExploded < framing.maxDistanceAssembled
  ) {
    invalid("camera_framing distances", "ordered as minDistance < maxDistanceAssembled <= maxDistanceExploded");
  }

  const [x, y, z] = framing.initialPosition;
  const [tx, ty, tz] = framing.target;
  const distance = Math.hypot(x - tx, y - ty, z - tz);
  if (distance < framing.minDistance || distance > framing.maxDistanceAssembled) {
    invalid("camera_framing.initialPosition", "within the assembled distance limits");
  }

  return framing;
}

function parsePart(value: unknown, index: number): ExplosionPartSpec {
  const field = `model_explosion_parts[${index}]`;
  const row = record(value, field);
  const stageStart = finite(row.stage_start, `${field}.stage_start`);
  const stageEnd = finite(row.stage_end, `${field}.stage_end`);
  if (stageStart < 0 || stageEnd > 1 || stageEnd <= stageStart) {
    invalid(`${field} stage range`, "ordered as 0 <= stage_start < stage_end <= 1");
  }

  return {
    name: nonEmptyString(row.part_name, `${field}.part_name`),
    subassembly: nonEmptyString(row.subassembly, `${field}.subassembly`),
    offset: [
      finite(row.offset_x, `${field}.offset_x`),
      finite(row.offset_y, `${field}.offset_y`),
      finite(row.offset_z, `${field}.offset_z`),
    ],
    stageStart,
    stageEnd,
  };
}

function storageUrl(supabaseUrl: string, bucket: string, path: string): string {
  let url: URL;
  try {
    url = new URL(supabaseUrl);
  } catch {
    invalid("Supabase URL", "an HTTP or HTTPS origin");
  }
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.pathname !== "/" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    invalid("Supabase URL", "an HTTP or HTTPS origin");
  }

  if (!/^[\w.-]+$/.test(bucket) || bucket === "." || bucket === "..") {
    invalid("storage_bucket", "a valid Storage bucket name");
  }

  const segments = path.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) {
    invalid("storage_path", "a relative Storage object path");
  }

  return `${url.origin}/storage/v1/object/public/${bucket}/${segments.map(encodeURIComponent).join("/")}`;
}

export function parseActiveModelManifest(rawRow: unknown, supabaseUrl: string): ModelManifest {
  const pointer = record(rawRow, "active_model_pointer");
  const revision = record(pointer.model_revisions, "model_revisions");
  const slug = nonEmptyString(pointer.slug, "active_model_pointer.slug");
  if (revision.slug !== slug) invalid("model_revisions.slug", "the active pointer's slug");

  const sha256 = nonEmptyString(revision.sha256, "sha256");
  if (!/^[a-f0-9]{64}$/.test(sha256)) invalid("sha256", "64 lowercase hexadecimal characters");

  const partCount = positiveInteger(revision.part_count, "part_count");
  const rawParts = revision.model_explosion_parts;
  if (!Array.isArray(rawParts) || rawParts.length === 0) {
    invalid("model_explosion_parts", "a non-empty array");
  }
  if (rawParts.length !== partCount) invalid("model_explosion_parts", "the same length as part_count");

  const parts = Array.from(rawParts, parsePart);
  if (new Set(parts.map((part) => part.name)).size !== parts.length) {
    invalid("model_explosion_parts", "unique by part_name");
  }

  const bucket = nonEmptyString(revision.storage_bucket, "storage_bucket");
  const path = nonEmptyString(revision.storage_path, "storage_path");
  return {
    slug,
    version: nonEmptyString(revision.version, "version"),
    sha256,
    modelUrl: storageUrl(supabaseUrl, bucket, path),
    byteSize: positiveInteger(revision.byte_size, "byte_size"),
    partCount,
    framing: parseFraming(revision.camera_framing),
    parts,
  };
}
