import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const COMPONENT_DIVISORS = {
  5120: 127.0,
  5121: 255.0,
  5122: 32767.0,
  5123: 65535.0,
};

export function parseGlbParts(glbPath) {
  const bytes = fs.readFileSync(glbPath);
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  const magic = bytes.toString("ascii", 0, 4);
  if (magic !== "glTF") {
    throw new Error(`Expected glTF binary magic header, got ${magic}`);
  }
  const chunkLength = bytes.readUInt32LE(12);
  const gltf = JSON.parse(bytes.subarray(20, 20 + chunkLength).toString("utf8"));

  const nodes = gltf.nodes ?? [];
  const meshes = gltf.meshes ?? [];
  const accessors = gltf.accessors ?? [];

  const parts = [];
  for (let i = 1; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (node.mesh === undefined) continue;
    const mesh = meshes[node.mesh];
    const t = node.translation ?? [0, 0, 0];
    const s = node.scale ?? [1, 1, 1];
    const bmin = [Infinity, Infinity, Infinity];
    const bmax = [-Infinity, -Infinity, -Infinity];

    for (const prim of mesh.primitives) {
      const acc = accessors[prim.attributes.POSITION];
      const div = acc.normalized ? (COMPONENT_DIVISORS[acc.componentType] ?? 1.0) : 1.0;
      for (let k = 0; k < 3; k += 1) {
        const v0 = (acc.min[k] / div) * s[k] + t[k];
        const v1 = (acc.max[k] / div) * s[k] + t[k];
        bmin[k] = Math.min(bmin[k], v0, v1);
        bmax[k] = Math.max(bmax[k], v0, v1);
      }
    }

    parts.push({
      name: node.name,
      bmin,
      bmax,
      center: [0, 1, 2].map((k) => (bmin[k] + bmax[k]) / 2),
      size: [0, 1, 2].map((k) => bmax[k] - bmin[k]),
    });
  }

  return { sha256, byteSize: bytes.byteLength, parts };
}

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function radialXZ(center, mag) {
  const r = Math.hypot(center[0], center[2]);
  if (r < 1e-6) return [0, 0];
  return [(center[0] / r) * mag, (center[2] / r) * mag];
}

function round5(n) {
  return Math.round(n * 1e5) / 1e5;
}

export function buildCadExplosionParts(parts) {
  const byName = new Map(parts.map((p) => [p.name, p]));
  const result = [];

  const put = (part_name, subassembly, offset, stage_start, stage_end) => {
    if (!byName.has(part_name)) {
      throw new Error(`Missing expected part in GLB: ${part_name}`);
    }
    result.push({
      part_name,
      subassembly,
      offset: offset.map(round5),
      stage_start,
      stage_end,
    });
  };

  const headY = 0.245;
  put("head_mic_cap", "head_shell", [0, headY + 0.072, 0], 0.0, 0.55);
  put("head_shell_front", "head_shell", [0, headY, 0.09], 0.0, 0.55);
  put("head_shell_back", "head_shell", [0, headY, -0.095], 0.0, 0.55);
  put("camera_module", "head_optics", [0, headY, 0.025], 0.14, 0.78);
  put("glasses_frame", "head_optics", [0, headY, 0.148], 0.05, 0.65);
  put("optic_ring_big", "head_optics", [-0.016, headY, 0.195], 0.1, 0.72);
  put("optic_ring_small", "head_optics", [0.016, headY, 0.195], 0.1, 0.72);
  put("optic_lens_big", "head_optics", [-0.022, headY, 0.235], 0.14, 0.8);
  put("optic_lens_small", "head_optics", [0.022, headY, 0.235], 0.14, 0.8);

  put("antenna_mount_left", "antennas", [0.088, headY + 0.032, -0.015], 0.1, 0.72);
  put("antenna_mount_right", "antennas", [-0.088, headY + 0.032, -0.015], 0.1, 0.72);
  put("antenna_left", "antennas", [0.132, headY + 0.078, -0.022], 0.0, 0.6);
  put("antenna_right", "antennas", [-0.132, headY + 0.078, -0.022], 0.0, 0.6);

  put("head_neck_core", "neck_core", [0, 0.195, 0], 0.14, 0.8);
  put("body_shell_upper", "torso_shell", [0, 0.135, 0], 0.0, 0.58);
  put("speaker_core", "torso_core", [0, 0.048, 0], 0.18, 0.84);

  for (let i = 1; i <= 6; i += 1) {
    const rodName = `stewart_rod_${i}`;
    const [rx, rz] = radialXZ(byName.get(rodName).center, 0.095);
    put(rodName, "stewart_rods", [rx, 0.022, rz], 0.16, 0.84);

    const armName = `stewart_arm_${i}`;
    const [ax, az] = radialXZ(byName.get(armName).center, 0.12);
    put(armName, "stewart_arms", [ax, -0.025, az], 0.2, 0.88);

    const srvName = `servo_stewart_${i}`;
    const [sx, sz] = radialXZ(byName.get(srvName).center, 0.14);
    put(srvName, "stewart_servos", [sx, -0.062, sz], 0.24, 0.92);
  }

  put("stewart_tricap", "stewart_core", [0, -0.015, 0], 0.2, 0.86);
  put("stewart_main_plate", "stewart_core", [0, -0.046, 0], 0.22, 0.9);
  put("servo_yaw", "base_stack", [0, -0.098, 0], 0.26, 0.94);
  put("body_shell_lower", "torso_shell", [0, -0.15, 0], 0.04, 0.64);
  put("main_bearing", "base_stack", [0, -0.184, 0], 0.28, 0.96);
  put("base_foot", "base_stack", [0, -0.232, 0], 0.3, 1.0);

  if (result.length !== parts.length) {
    throw new Error(`Manifest covers ${result.length} parts, but GLB contains ${parts.length}`);
  }
  return result;
}

export function evaluateExplosionBounds(parts, manifestParts, t, margin = 0.002) {
  const byName = new Map(manifestParts.map((m) => [m.part_name, m]));
  const shifted = [];
  const gmin = [Infinity, Infinity, Infinity];
  const gmax = [-Infinity, -Infinity, -Infinity];

  for (const part of parts) {
    const spec = byName.get(part.name);
    const u = smoothstep(spec.stage_start, spec.stage_end, t);
    const bmin = [0, 1, 2].map((k) => part.bmin[k] + spec.offset[k] * u);
    const bmax = [0, 1, 2].map((k) => part.bmax[k] + spec.offset[k] * u);
    shifted.push({ name: part.name, bmin, bmax });
    for (let k = 0; k < 3; k += 1) {
      gmin[k] = Math.min(gmin[k], bmin[k]);
      gmax[k] = Math.max(gmax[k], bmax[k]);
    }
  }

  const overlaps = [];
  for (let i = 0; i < shifted.length; i += 1) {
    for (let j = i + 1; j < shifted.length; j += 1) {
      const a = shifted[i];
      const b = shifted[j];
      const hit =
        a.bmin[0] - margin < b.bmax[0] &&
        a.bmax[0] + margin > b.bmin[0] &&
        a.bmin[1] - margin < b.bmax[1] &&
        a.bmax[1] + margin > b.bmin[1] &&
        a.bmin[2] - margin < b.bmax[2] &&
        a.bmax[2] + margin > b.bmin[2];
      if (hit) overlaps.push([a.name, b.name]);
    }
  }

  const radius = Math.hypot(
    (gmax[0] - gmin[0]) / 2,
    (gmax[1] - gmin[1]) / 2,
    (gmax[2] - gmin[2]) / 2,
  );
  const center = [0, 1, 2].map((k) => round5((gmin[k] + gmax[k]) / 2));

  return { overlaps, gmin, gmax, center, radius: round5(radius) };
}

export function generateManifestPayload(glbPath, slug = "reachy-mini", version = "1.13.0") {
  const { sha256, byteSize, parts } = parseGlbParts(glbPath);
  const explosionParts = buildCadExplosionParts(parts);
  const assembled = evaluateExplosionBounds(parts, explosionParts, 0.0, 0.0);
  const exploded = evaluateExplosionBounds(parts, explosionParts, 1.0, 0.002);

  if (exploded.overlaps.length > 0) {
    throw new Error(
      `Exploded layout has ${exploded.overlaps.length} AABB overlaps: ${JSON.stringify(exploded.overlaps.slice(0, 5))}`,
    );
  }

  const camera_framing = {
    assembledRadius: assembled.radius,
    explodedRadius: exploded.radius,
    target: [0, -0.01, 0],
    explodedTarget: [0, 0.01, 0],
    initialPosition: [0.32, 0.14, 0.62],
    fovDeg: 36,
    near: 0.01,
    far: 20,
    minDistance: 0.24,
    maxDistanceAssembled: 1.15,
    maxDistanceExploded: 2.15,
    floorY: round5(assembled.gmin[1] - 0.002),
  };

  return {
    slug,
    version,
    sha256,
    byteSize,
    camera_framing,
    parts: explosionParts,
    verification: {
      explodedOverlapCount: exploded.overlaps.length,
      assembledRadius: assembled.radius,
      explodedRadius: exploded.radius,
    },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const glbPath = process.argv[2] ?? "/Users/antoniopertuz/Documents/work/reachy-mini-v1.13.0-b49495e91410.glb";
  const payload = generateManifestPayload(path.resolve(glbPath));
  console.log(JSON.stringify(payload, null, 2));
}
