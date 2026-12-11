import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadEnvFile } from "node:process";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";
import {
  computeExplodeMaxDistance,
  computeExplodeTarget,
  computeLogZoomDistance,
  computeZoomBoundsState,
  evaluatePartPosition,
} from "../lib/explosion-math.ts";
import { parseActiveModelManifest } from "../lib/model-manifest.ts";
import { evaluateExplosionBounds, generateManifestPayload, parseGlbParts } from "../scripts/generate-manifest.mjs";

const supabaseUrl = "https://example.supabase.co";
const sha256 = "a".repeat(64);
const storagePath = `reachy-mini/1.13.0/${sha256}.glb`;
const cameraFraming = {
  assembledRadius: 0.22,
  explodedRadius: 0.57,
  target: [0, -0.01, 0],
  explodedTarget: [0, 0.01, 0],
  initialPosition: [0.32, 0.14, 0.62],
  fovDeg: 36,
  near: 0.01,
  far: 20,
  minDistance: 0.25,
  maxDistanceAssembled: 1.25,
  maxDistanceExploded: 2.25,
  floorY: -0.1972,
};

function joinedRow() {
  return {
    slug: "reachy-mini",
    model_revisions: {
      slug: "reachy-mini",
      version: "1.13.0",
      sha256,
      storage_bucket: "robot-models",
      storage_path: storagePath,
      byte_size: 1812264,
      part_count: 1,
      camera_framing: { ...cameraFraming },
      model_explosion_parts: [
        {
          part_name: "base_foot",
          subassembly: "base_stack",
          offset_x: 0,
          offset_y: -0.232,
          offset_z: 0,
          stage_start: 0.3,
          stage_end: 1,
        },
      ],
    },
  };
}

test("the active model manifest resolves the exact public URL and typed part data", () => {
  const manifest = parseActiveModelManifest(joinedRow(), supabaseUrl);
  assert.deepEqual(manifest, {
    slug: "reachy-mini",
    version: "1.13.0",
    modelUrl: `${supabaseUrl}/storage/v1/object/public/robot-models/${storagePath}`,
    sha256,
    byteSize: 1812264,
    partCount: 1,
    framing: cameraFraming,
    parts: [
      {
        name: "base_foot",
        subassembly: "base_stack",
        offset: [0, -0.232, 0],
        stageStart: 0.3,
        stageEnd: 1,
      },
    ],
  });
});

test("the active model manifest rejects malformed hashes", () => {
  for (const badHash of ["a".repeat(63), "g".repeat(64)]) {
    const row = joinedRow();
    row.model_revisions.sha256 = badHash;
    assert.throws(() => parseActiveModelManifest(row, supabaseUrl), /sha256/);
  }
});

test("the active model manifest rejects empty parts, mismatched counts and duplicate names", () => {
  const empty = joinedRow();
  empty.model_revisions.model_explosion_parts = [];
  assert.throws(() => parseActiveModelManifest(empty, supabaseUrl), /model_explosion_parts/);

  const duplicate = joinedRow();
  duplicate.model_revisions.model_explosion_parts.push(duplicate.model_revisions.model_explosion_parts[0]);
  assert.throws(() => parseActiveModelManifest(duplicate, supabaseUrl), /part_count/);
  duplicate.model_revisions.part_count = 2;
  assert.throws(() => parseActiveModelManifest(duplicate, supabaseUrl), /unique by part_name/);
});

test("the active model manifest rejects invalid stages and non-finite coordinates", () => {
  for (const [start, end] of [[-0.1, 1], [0, 1.1], [0.5, 0.5], [0.8, 0.4]]) {
    const row = joinedRow();
    const part = row.model_revisions.model_explosion_parts[0];
    part.stage_start = start;
    part.stage_end = end;
    assert.throws(() => parseActiveModelManifest(row, supabaseUrl), /stage range/);
  }
  const row = joinedRow();
  row.model_revisions.model_explosion_parts[0].offset_z = Infinity;
  assert.throws(() => parseActiveModelManifest(row, supabaseUrl), /offset_z/);
});

test("explosion preserves the exact rest position, eases within the stage and reaches the full offset", () => {
  const rest = [1, 2, 3];
  const part = {
    name: "part",
    subassembly: "assembly",
    stageStart: 0.375,
    stageEnd: 0.875,
    offset: [64, -64, 128],
  };
  assert.strictEqual(evaluatePartPosition(rest, part, 0), rest);
  assert.strictEqual(evaluatePartPosition(rest, part, 0.36), rest);
  assert.deepEqual(evaluatePartPosition(rest, part, 0.5), [11, -8, 23]);
  assert.deepEqual(evaluatePartPosition(rest, part, 1), [65, -62, 131]);
});

test("camera framing follows the explosion from the assembled limits to the exploded limits", () => {
  assert.equal(computeExplodeMaxDistance(cameraFraming, 0), 1.25);
  assert.equal(computeExplodeMaxDistance(cameraFraming, 0.5), 1.75);
  assert.equal(computeExplodeMaxDistance(cameraFraming, 1), 2.25);
  assert.deepEqual(computeExplodeTarget(cameraFraming, 0), [0, -0.01, 0]);
  assert.deepEqual(computeExplodeTarget(cameraFraming, 0.5), [0, 0, 0]);
  assert.deepEqual(computeExplodeTarget(cameraFraming, 1), [0, 0.01, 0]);
});

test("zoom steps by a constant ratio and clamps exactly to each distance limit", () => {
  const min = 0.24;
  const max = 1.15;
  assert.equal(computeLogZoomDistance(1, "in", min, max), 0.78);
  assert.equal(computeLogZoomDistance(0.78, "out", min, max), 1);
  assert.equal(computeLogZoomDistance(1, "in", min, max, 0.5), 0.5);
  assert.equal(computeLogZoomDistance(0.25, "in", min, max), min);
  assert.equal(computeLogZoomDistance(1, "out", min, max), max);
  assert.deepEqual(computeZoomBoundsState(min, min, max), { canZoomIn: false, canZoomOut: true });
  assert.deepEqual(computeZoomBoundsState(max, min, max), { canZoomIn: true, canZoomOut: false });
});

test("the active Reachy Mini GLB has 40 distinct parts and no fully exploded AABB overlaps", { timeout: 30_000 }, async () => {
  if (existsSync(".env.local")) loadEnvFile(".env.local");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  assert.ok(url && key, "Configure the public Supabase URL and key for the live GLB test");

  const supabase = createClient(url, key, { auth: { persistSession: false } });
  const { data, error } = await supabase
    .from("active_model_pointer")
    .select("slug, model_revisions!inner(*, model_explosion_parts(*))")
    .eq("slug", "reachy-mini")
    .single();
  assert.ifError(error);
  const manifest = parseActiveModelManifest(data, url);

  const temp = await mkdtemp(join(tmpdir(), "robotstation-glb-"));
  try {
    const response = await fetch(manifest.modelUrl, { signal: AbortSignal.timeout(20_000) });
    assert.equal(response.status, 200);
    const file = join(temp, "reachy-mini.glb");
    await writeFile(file, Buffer.from(await response.arrayBuffer()));

    const generated = generateManifestPayload(file);
    assert.equal(generated.sha256, manifest.sha256);
    assert.equal(generated.byteSize, manifest.byteSize);
    assert.equal(generated.parts.length, 40);
    assert.equal(generated.verification.explodedOverlapCount, 0);

    const liveSpecs = new Map(manifest.parts.map((part) => [part.name, part]));
    for (const part of generated.parts) {
      assert.deepEqual(liveSpecs.get(part.part_name), {
        name: part.part_name,
        subassembly: part.subassembly,
        offset: part.offset,
        stageStart: part.stage_start,
        stageEnd: part.stage_end,
      });
    }

    const { parts } = parseGlbParts(file);
    const viewerOffsets = manifest.parts.map((part) => ({
      part_name: part.name,
      offset: evaluatePartPosition([0, 0, 0], part, 1),
      stage_start: part.stageStart,
      stage_end: part.stageEnd,
    }));
    assert.deepEqual(evaluateExplosionBounds(parts, viewerOffsets, 1).overlaps, []);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
