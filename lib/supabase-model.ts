import "server-only";

import { createClient } from "@supabase/supabase-js";
import { cacheLife, cacheTag } from "next/cache";
import { parseActiveModelManifest, type ModelManifest } from "./model-manifest";

export async function getActiveRobotModel(slug = "reachy-mini"): Promise<ModelManifest> {
  "use cache";
  cacheLife("minutes");
  cacheTag("active-model");

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!supabaseUrl || !publishableKey) {
    throw new Error("Missing Supabase URL or publishable key for the active robot model");
  }

  const supabase = createClient(supabaseUrl, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { data, error } = await supabase
    .from("active_model_pointer")
    .select(`
      slug,
      model_revisions!inner(
        slug, version, sha256, storage_bucket, storage_path, byte_size, part_count, camera_framing,
        model_explosion_parts(part_name, subassembly, offset_x, offset_y, offset_z, stage_start, stage_end)
      )
    `)
    .eq("slug", slug)
    .single();

  if (error) throw new Error(`Could not read the active model for ${slug}: ${error.message}`);
  return parseActiveModelManifest(data, supabaseUrl);
}
