create table if not exists public.performers (
  id text primary key default gen_random_uuid()::text,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 180),
  aliases text not null default '',
  profile_url text not null default '',
  notes text not null default '',
  created_at timestamptz not null default now()
);

create unique index if not exists performers_user_name_unique
  on public.performers (user_id, lower(name));

create table if not exists public.studios (
  id text primary key default gen_random_uuid()::text,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 180),
  website text not null default '',
  created_at timestamptz not null default now()
);

create unique index if not exists studios_user_name_unique
  on public.studios (user_id, lower(name));

create table if not exists public.scenes (
  id text primary key default gen_random_uuid()::text,
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 300),
  source_url text not null default '',
  release_date text not null default '',
  duration_seconds integer check (duration_seconds is null or duration_seconds between 1 and 86400),
  studio_id text not null default '',
  performer_ids text[] not null default '{}',
  content_categories text[] not null default '{}',
  genre_tags text not null default '',
  notes text not null default '',
  created_at timestamptz not null default now(),
  check (cardinality(performer_ids) <= 40)
);

alter table public.scenes
  add column if not exists content_categories text[] not null default '{}';
alter table public.scenes
  drop constraint if exists scenes_content_categories_valid;
alter table public.scenes
  add constraint scenes_content_categories_valid check (
    cardinality(content_categories) <= 9
    and content_categories <@ array[
      'vaginal', 'anal', 'double-penetration', 'oral', 'solo',
      'threesome', 'gangbang', 'group-scene', 'pregnancy-roleplay'
    ]::text[]
  );

create table if not exists public.sessions (
  id text primary key default gen_random_uuid()::text,
  user_id uuid not null references auth.users(id) on delete cascade,
  scene_id text not null default '',
  viewed_at timestamptz not null default now(),
  duration_minutes integer check (duration_minutes is null or duration_minutes >= 0),
  masturbated boolean not null default false,
  ejaculated boolean not null default false,
  satisfaction integer check (satisfaction is null or satisfaction between 1 and 10),
  intentionality integer check (intentionality is null or intentionality between 1 and 10),
  notes text not null default ''
);

create table if not exists public.ratings (
  id text primary key default gen_random_uuid()::text,
  user_id uuid not null references auth.users(id) on delete cascade,
  scene_id text not null default '',
  overall numeric not null check (overall between 0 and 10),
  performance numeric check (performance is null or performance between 0 and 10),
  production numeric check (production is null or production between 0 and 10),
  notes text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.screenshots (
  id text primary key default gen_random_uuid()::text,
  user_id uuid not null references auth.users(id) on delete cascade,
  scene_id text not null default '',
  storage_path text not null default '',
  storage_backend text not null default 'supabase'
    check (storage_backend in ('supabase', 'firebase', '')),
  image_content_type text,
  image_size_bytes integer check (image_size_bytes is null or image_size_bytes between 1 and 819200),
  visible_people_count integer,
  description text not null default '',
  confidence text not null default 'unknown',
  analysis_status text not null default 'disabled',
  created_at timestamptz not null default now(),
  check (
    (storage_backend = 'supabase' and storage_path like (user_id::text || '/%'))
    or storage_backend in ('firebase', '')
  )
);

create index if not exists scenes_user_created_idx on public.scenes (user_id, created_at desc);
create index if not exists sessions_user_viewed_idx on public.sessions (user_id, viewed_at desc);
create index if not exists ratings_user_created_idx on public.ratings (user_id, created_at desc);
create index if not exists screenshots_user_created_idx on public.screenshots (user_id, created_at desc);

alter table public.performers enable row level security;
alter table public.studios enable row level security;
alter table public.scenes enable row level security;
alter table public.sessions enable row level security;
alter table public.ratings enable row level security;
alter table public.screenshots enable row level security;

do $$
declare
  table_name text;
begin
  foreach table_name in array array[
    'performers', 'studios', 'scenes', 'sessions', 'ratings', 'screenshots'
  ] loop
    execute format('drop policy if exists %I on public.%I', table_name || '_own_rows', table_name);
    execute format(
      'create policy %I on public.%I for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))',
      table_name || '_own_rows',
      table_name
    );
    execute format('grant select, insert, update, delete on public.%I to authenticated', table_name);
  end loop;
end
$$;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('afterlog-screenshots', 'afterlog-screenshots', false, 819200, array['image/jpeg'])
on conflict (id) do update set
  public = false,
  file_size_limit = 819200,
  allowed_mime_types = array['image/jpeg'];

drop policy if exists afterlog_screenshots_read_own on storage.objects;
create policy afterlog_screenshots_read_own on storage.objects
  for select to authenticated
  using (
    bucket_id = 'afterlog-screenshots'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists afterlog_screenshots_insert_own on storage.objects;
drop policy if exists afterlog_screenshots_update_own on storage.objects;

drop policy if exists afterlog_screenshots_delete_own on storage.objects;
create policy afterlog_screenshots_delete_own on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'afterlog-screenshots'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create or replace function public.create_scene_with_metadata(p_scene jsonb, p_metadata jsonb)
returns text
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  owner_id uuid := auth.uid();
  person jsonb;
  person_name text;
  person_id text;
  studio_name text;
  resolved_studio_id text;
  resolved_performer_ids text[];
  created_scene_id text;
begin
  if owner_id is null then
    raise exception 'Authentication is required';
  end if;

  if jsonb_array_length(coalesce(p_metadata -> 'performers', '[]'::jsonb)) > 40 then
    raise exception 'A scene can have at most 40 imported performers';
  end if;

  select coalesce(array_agg(performer_id), '{}')
  into resolved_performer_ids
  from jsonb_array_elements_text(coalesce(p_scene -> 'performerIds', '[]'::jsonb)) as scene_performer(performer_id);

  if cardinality(resolved_performer_ids) > 40 then
    raise exception 'A scene can have at most 40 performers';
  end if;

  for person in
    select value from jsonb_array_elements(coalesce(p_metadata -> 'performers', '[]'::jsonb))
  loop
    person_name := left(btrim(coalesce(person ->> 'name', '')), 180);
    if person_name = '' then
      continue;
    end if;

    insert into public.performers (user_id, name, aliases, profile_url, notes)
    values (
      owner_id,
      person_name,
      left(coalesce(person ->> 'aliases', ''), 500),
      left(coalesce(person ->> 'profileUrl', ''), 2048),
      ''
    )
    on conflict (user_id, (lower(name))) do nothing
    returning id into person_id;

    if person_id is null then
      select id into person_id
      from public.performers
      where user_id = owner_id and lower(name) = lower(person_name);
    end if;

    if not person_id = any(resolved_performer_ids) then
      resolved_performer_ids := array_append(resolved_performer_ids, person_id);
    end if;
    person_id := null;
  end loop;

  if cardinality(resolved_performer_ids) > 40 then
    raise exception 'A scene can have at most 40 performers';
  end if;

  resolved_studio_id := coalesce(nullif(p_scene ->> 'studioId', ''), '');
  studio_name := left(btrim(coalesce(p_metadata #>> '{studio,name}', '')), 180);
  if resolved_studio_id = '' and studio_name <> '' then
    insert into public.studios (user_id, name, website)
    values (owner_id, studio_name, left(coalesce(p_metadata #>> '{studio,website}', ''), 2048))
    on conflict (user_id, (lower(name))) do nothing
    returning id into resolved_studio_id;

    if resolved_studio_id is null then
      select id into resolved_studio_id
      from public.studios
      where user_id = owner_id and lower(name) = lower(studio_name);
    end if;
  end if;

  insert into public.scenes (
    user_id, title, source_url, release_date, duration_seconds, studio_id,
    performer_ids, content_categories, genre_tags, notes
  )
  values (
    owner_id,
    left(btrim(coalesce(p_scene ->> 'title', '')), 300),
    left(coalesce(p_scene ->> 'sourceUrl', ''), 2048),
    left(coalesce(p_scene ->> 'releaseDate', ''), 40),
    nullif(p_scene ->> 'durationSeconds', '')::integer,
    resolved_studio_id,
    resolved_performer_ids,
    array(select jsonb_array_elements_text(coalesce(p_scene -> 'contentCategories', '[]'::jsonb))),
    left(coalesce(p_scene ->> 'genreTags', ''), 2000),
    left(coalesce(p_scene ->> 'notes', ''), 10000)
  )
  returning id into created_scene_id;

  return created_scene_id;
end
$$;

revoke all on function public.create_scene_with_metadata(jsonb, jsonb) from public;
grant execute on function public.create_scene_with_metadata(jsonb, jsonb) to authenticated;
