import fs from "node:fs";
import path from "node:path";
import { generateManifestPayload } from "./generate-manifest.mjs";

const glbPath = path.resolve(
  process.argv[2] ?? "/Users/antoniopertuz/Documents/work/reachy-mini-v1.13.0-b49495e91410.glb",
);
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL;
const publishToken = process.env.PUBLISH_TOKEN;

if (!supabaseUrl) {
  throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_URL");
}
if (!publishToken) {
  throw new Error("Missing PUBLISH_TOKEN");
}

const payload = generateManifestPayload(glbPath);
const glbBytes = fs.readFileSync(glbPath);
const form = new FormData();
form.append("file", new Blob([glbBytes], { type: "model/gltf-binary" }), `${payload.sha256}.glb`);
form.append(
  "manifest",
  JSON.stringify({
    slug: payload.slug,
    version: payload.version,
    sha256: payload.sha256,
    camera_framing: payload.camera_framing,
    parts: payload.parts,
  }),
);

const endpoint = `${supabaseUrl.replace(/\/$/, "")}/functions/v1/publish-model`;
const res = await fetch(endpoint, {
  method: "POST",
  headers: {
    Authorization: `Bearer ${publishToken}`,
  },
  body: form,
});

const text = await res.text();
if (!res.ok) {
  throw new Error(`Publish failed (${res.status}): ${text}`);
}
console.log(text);
