import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const BUCKET = "robot-models";
const GLB_MAGIC = 0x46546c67;

async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const authHeader = req.headers.get("authorization") ?? "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (!token) {
    return jsonResponse({ error: "Missing publish token" }, 401);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ error: "Server configuration missing" }, 500);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const tokenHash = await sha256Hex(new TextEncoder().encode(token).buffer);
  const { data: consumed, error: tokenError } = await admin.rpc("consume_publish_token", {
    p_token_hash: tokenHash,
  });

  if (tokenError || consumed !== true) {
    return jsonResponse({ error: "Unauthorized publish token" }, 401);
  }

  const form = await req.formData();
  const file = form.get("file");
  const manifestRaw = form.get("manifest");
  if (!(file instanceof File) || typeof manifestRaw !== "string") {
    return jsonResponse({ error: "Multipart fields 'file' and 'manifest' are required" }, 400);
  }

  const glbBuffer = await file.arrayBuffer();
  if (glbBuffer.byteLength < 12) {
    return jsonResponse({ error: "Invalid GLB file" }, 400);
  }
  const magic = new DataView(glbBuffer).getUint32(0, true);
  if (magic !== GLB_MAGIC) {
    return jsonResponse({ error: "File header is not a valid glTF binary" }, 400);
  }

  let manifest: {
    slug: string;
    version: string;
    sha256: string;
    camera_framing: Record<string, unknown>;
    parts: Array<Record<string, unknown>>;
  };
  try {
    manifest = JSON.parse(manifestRaw);
  } catch {
    return jsonResponse({ error: "Manifest JSON is invalid" }, 400);
  }

  const actualSha256 = await sha256Hex(glbBuffer);
  if (manifest.sha256 !== actualSha256) {
    return jsonResponse(
      { error: "SHA-256 mismatch", expected: manifest.sha256, actual: actualSha256 },
      400,
    );
  }

  const storagePath = `revisions/${actualSha256}.glb`;
  const { error: uploadError } = await admin.storage
    .from(BUCKET)
    .upload(storagePath, glbBuffer, {
      contentType: "model/gltf-binary",
      cacheControl: "public, max-age=31536000, immutable",
      upsert: false,
    });

  if (uploadError) {
    const statusCode = (uploadError as { statusCode?: string | number }).statusCode;
    const isConflict = statusCode === 409 || statusCode === "409" || /already exists/i.test(uploadError.message);
    if (!isConflict) {
      return jsonResponse({ error: `Storage upload failed: ${uploadError.message}` }, 500);
    }
  }

  const { data: revisionId, error: rpcError } = await admin.rpc("publish_model_revision", {
    p_slug: manifest.slug,
    p_version: manifest.version,
    p_sha256: actualSha256,
    p_storage_bucket: BUCKET,
    p_storage_path: storagePath,
    p_byte_size: glbBuffer.byteLength,
    p_camera_framing: manifest.camera_framing,
    p_parts: manifest.parts,
  });

  if (rpcError) {
    return jsonResponse({ error: `Revision publish failed: ${rpcError.message}` }, 500);
  }

  return jsonResponse(
    {
      revision_id: revisionId,
      sha256: actualSha256,
      storage_bucket: BUCKET,
      storage_path: storagePath,
      byte_size: glbBuffer.byteLength,
      part_count: manifest.parts.length,
    },
    200,
  );
});
