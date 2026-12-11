-- Immutable, content-addressed robot model revisions and 40-part CAD explosion manifests.

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.model_revisions (
  id uuid primary key default gen_random_uuid(),
  slug text not null,
  version text not null,
  sha256 text not null unique check (sha256 ~ '^[0-9a-f]{64}$'),
  storage_bucket text not null default 'robot-models',
  storage_path text not null unique,
  byte_size integer not null check (byte_size > 0),
  part_count integer not null check (part_count > 0),
  camera_framing jsonb not null,
  published_at timestamptz not null default now()
);

create table if not exists public.model_explosion_parts (
  id uuid primary key default gen_random_uuid(),
  revision_id uuid not null references public.model_revisions (id) on delete cascade,
  part_name text not null,
  subassembly text not null,
  offset_x double precision not null,
  offset_y double precision not null,
  offset_z double precision not null,
  stage_start double precision not null check (stage_start >= 0 and stage_start < 1),
  stage_end double precision not null check (stage_end > stage_start and stage_end <= 1),
  unique (revision_id, part_name)
);

create index if not exists model_explosion_parts_revision_idx
  on public.model_explosion_parts (revision_id);

create table if not exists public.active_model_pointer (
  slug text primary key,
  revision_id uuid not null references public.model_revisions (id) on delete restrict,
  updated_at timestamptz not null default now()
);

create table if not exists public.model_publish_tokens (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.model_revisions enable row level security;
alter table public.model_explosion_parts enable row level security;
alter table public.active_model_pointer enable row level security;
alter table public.model_publish_tokens enable row level security;

revoke all on public.model_publish_tokens from public, anon, authenticated;

-- Public read access is restricted to active published revisions only.
create policy "Public can read active model pointers"
  on public.active_model_pointer
  for select
  to anon, authenticated
  using (true);

create policy "Public can read active model revisions"
  on public.model_revisions
  for select
  to anon, authenticated
  using (
    exists (
      select 1
      from public.active_model_pointer p
      where p.revision_id = model_revisions.id
    )
  );

create policy "Public can read active model explosion parts"
  on public.model_explosion_parts
  for select
  to anon, authenticated
  using (
    exists (
      select 1
      from public.active_model_pointer p
      where p.revision_id = model_explosion_parts.revision_id
    )
  );

-- Public bucket for immutable GLB delivery; intentionally no public SELECT policy on storage.objects
-- so anonymous callers can fetch known content-addressed URLs but cannot list bucket contents.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'robot-models',
  'robot-models',
  true,
  10485760,
  array['model/gltf-binary', 'application/octet-stream']
)
on conflict (id) do update
set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create or replace function public.consume_publish_token(p_token_hash text)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_consumed_id uuid;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  update public.model_publish_tokens
  set used_at = now()
  where token_hash = p_token_hash
    and used_at is null
    and expires_at > now()
  returning id into v_consumed_id;

  return v_consumed_id is not null;
end;
$$;

revoke all on function public.consume_publish_token(text) from public, anon, authenticated;
grant execute on function public.consume_publish_token(text) to service_role;

create or replace function public.publish_model_revision(
  p_slug text,
  p_version text,
  p_sha256 text,
  p_storage_bucket text,
  p_storage_path text,
  p_byte_size integer,
  p_camera_framing jsonb,
  p_parts jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_revision_id uuid;
  v_part_count integer;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  if jsonb_typeof(p_parts) is distinct from 'array' or jsonb_array_length(p_parts) = 0 then
    raise exception 'p_parts must be a non-empty JSON array' using errcode = '22023';
  end if;

  v_part_count := jsonb_array_length(p_parts);

  select id into v_revision_id
  from public.model_revisions
  where sha256 = p_sha256;

  if v_revision_id is null then
    insert into public.model_revisions (
      slug,
      version,
      sha256,
      storage_bucket,
      storage_path,
      byte_size,
      part_count,
      camera_framing
    )
    values (
      p_slug,
      p_version,
      p_sha256,
      p_storage_bucket,
      p_storage_path,
      p_byte_size,
      v_part_count,
      p_camera_framing
    )
    returning id into v_revision_id;

    insert into public.model_explosion_parts (
      revision_id,
      part_name,
      subassembly,
      offset_x,
      offset_y,
      offset_z,
      stage_start,
      stage_end
    )
    select
      v_revision_id,
      part->>'part_name',
      part->>'subassembly',
      (part->'offset'->>0)::double precision,
      (part->'offset'->>1)::double precision,
      (part->'offset'->>2)::double precision,
      (part->>'stage_start')::double precision,
      (part->>'stage_end')::double precision
    from jsonb_array_elements(p_parts) as part;
  end if;

  insert into public.active_model_pointer (slug, revision_id, updated_at)
  values (p_slug, v_revision_id, now())
  on conflict (slug) do update
  set
    revision_id = excluded.revision_id,
    updated_at = now();

  return v_revision_id;
end;
$$;

revoke all on function public.publish_model_revision(
  text,
  text,
  text,
  text,
  text,
  integer,
  jsonb,
  jsonb
) from public, anon, authenticated;

grant execute on function public.publish_model_revision(
  text,
  text,
  text,
  text,
  text,
  integer,
  jsonb,
  jsonb
) to service_role;
