-- Phase 3 migration: Canonical performer metadata, provenance, alias deduplication,
-- manual override protection, and future AI suggestion schema hooks (schema-only).
-- Non-destructive: preserves all existing rows, IDs, and per-user RLS policies.

create or replace function public.normalize_match_key(raw_value text)
returns text
language sql
immutable
as $$
  select trim(
    regexp_replace(
      lower(
        regexp_replace(
          coalesce(raw_value, ''),
          '[^a-zA-Z0-9]+',
          ' ',
          'g'
        )
      ),
      '\s+',
      ' ',
      'g'
    )
  );
$$;

create or replace function public.extract_alias_keys(raw_aliases text, raw_name text default '')
returns text[]
language sql
immutable
as $$
  select coalesce(array_agg(distinct k order by k), '{}'::text[])
  from (
    select public.normalize_match_key(part) as k
    from unnest(regexp_split_to_array(coalesce(raw_aliases, ''), '[,;|\n]+')) as part
  ) sub
  where k <> ''
    and k <> public.normalize_match_key(raw_name);
$$;

alter table public.performers
  add column if not exists performer_type text not null default 'unknown',
  add column if not exists canonical_name_key text not null default '',
  add column if not exists alias_keys text[] not null default '{}',
  add column if not exists height_cm numeric,
  add column if not exists height_raw text,
  add column if not exists weight_kg numeric,
  add column if not exists weight_raw text,
  add column if not exists measurements_raw text,
  add column if not exists bust_cm numeric,
  add column if not exists waist_cm numeric,
  add column if not exists hips_cm numeric,
  add column if not exists cup_band integer,
  add column if not exists cup_size text,
  add column if not exists cup_raw text,
  add column if not exists breast_type text,
  add column if not exists breast_size_category text,
  add column if not exists hair_color text,
  add column if not exists eye_color text,
  add column if not exists nationality text,
  add column if not exists ethnicity text,
  add column if not exists penis_length_cm numeric,
  add column if not exists penis_length_raw text,
  add column if not exists tags text[] not null default '{}',
  add column if not exists bio_attributes jsonb not null default '{}'::jsonb,
  add column if not exists source_name text not null default 'manual',
  add column if not exists field_sources jsonb not null default '{}'::jsonb,
  add column if not exists manual_overrides jsonb not null default '{}'::jsonb,
  add column if not exists missing_fields text[] not null default '{}',
  add column if not exists ai_suggestions jsonb not null default '[]'::jsonb,
  add column if not exists scrape_status text not null default 'manual',
  add column if not exists scrape_error text,
  add column if not exists last_scraped_at timestamptz,
  add column if not exists updated_at timestamptz not null default now();

alter table public.performers
  drop constraint if exists performers_type_valid,
  drop constraint if exists performers_height_cm_range,
  drop constraint if exists performers_weight_kg_range,
  drop constraint if exists performers_bust_cm_range,
  drop constraint if exists performers_waist_cm_range,
  drop constraint if exists performers_hips_cm_range,
  drop constraint if exists performers_cup_band_range,
  drop constraint if exists performers_breast_type_valid,
  drop constraint if exists performers_penis_length_cm_range,
  drop constraint if exists performers_scrape_status_valid;

alter table public.performers
  add constraint performers_type_valid
    check (performer_type in ('female', 'male', 'other', 'unknown')),
  add constraint performers_height_cm_range
    check (height_cm is null or height_cm between 100 and 250),
  add constraint performers_weight_kg_range
    check (weight_kg is null or weight_kg between 25 and 250),
  add constraint performers_bust_cm_range
    check (bust_cm is null or bust_cm between 50 and 165),
  add constraint performers_waist_cm_range
    check (waist_cm is null or waist_cm between 40 and 150),
  add constraint performers_hips_cm_range
    check (hips_cm is null or hips_cm between 50 and 180),
  add constraint performers_cup_band_range
    check (cup_band is null or cup_band between 24 and 54),
  add constraint performers_breast_type_valid
    check (breast_type is null or breast_type in ('natural', 'enhanced')),
  add constraint performers_penis_length_cm_range
    check (penis_length_cm is null or penis_length_cm between 5 and 40),
  add constraint performers_scrape_status_valid
    check (scrape_status in ('ok', 'partial', 'blocked', 'not_found', 'error', 'manual'));

-- Backfill normalized keys for existing performers.
update public.performers
set canonical_name_key = public.normalize_match_key(name),
    alias_keys = public.extract_alias_keys(aliases, name)
where canonical_name_key = '';

create index if not exists performers_user_canonical_key_idx
  on public.performers (user_id, canonical_name_key);
create index if not exists performers_alias_keys_gin_idx
  on public.performers using gin (alias_keys);
create index if not exists performers_user_profile_url_idx
  on public.performers (user_id, lower(profile_url))
  where profile_url <> '';

-- Keep canonical_name_key, alias_keys, and updated_at synchronized on every write.
create or replace function public.sync_performer_keys()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.canonical_name_key := public.normalize_match_key(new.name);
  new.alias_keys := public.extract_alias_keys(new.aliases, new.name);
  new.updated_at := now();
  return new;
end
$$;

drop trigger if exists performers_sync_keys_trg on public.performers;
create trigger performers_sync_keys_trg
  before insert or update on public.performers
  for each row execute function public.sync_performer_keys();

-- Alias-aware canonical upsert RPC that protects manual overrides.
create or replace function public.upsert_performer_by_alias(p_performer jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  owner_id uuid := auth.uid();
  in_name text := left(btrim(coalesce(p_performer ->> 'name', '')), 180);
  in_name_key text := public.normalize_match_key(in_name);
  in_aliases text := left(coalesce(p_performer ->> 'aliases', ''), 2000);
  in_alias_keys text[] := public.extract_alias_keys(in_aliases, in_name);
  in_url text := left(btrim(coalesce(p_performer ->> 'profileUrl', '')), 2048);
  in_search_keys text[];
  matched public.performers%rowtype;
  merged_aliases text;
  merged_tags text[];
  merged_sources jsonb;
  locked_keys jsonb;
  incoming_sources jsonb := coalesce(p_performer -> 'fieldSources', '{}'::jsonb);
  result_row public.performers%rowtype;
begin
  if owner_id is null then
    raise exception 'Authentication is required';
  end if;
  if in_name = '' then
    raise exception 'Performer name is required';
  end if;

  in_search_keys := array_remove(array_cat(array[in_name_key], in_alias_keys), '');

  -- 1. Match by normalized profile URL
  if in_url <> '' then
    select * into matched
    from public.performers
    where user_id = owner_id
      and profile_url <> ''
      and rtrim(lower(replace(profile_url, 'www.', '')), '/')
        = rtrim(lower(replace(in_url, 'www.', '')), '/')
    limit 1;
  end if;

  -- 2. Match by canonical name key
  if matched.id is null and in_name_key <> '' then
    select * into matched
    from public.performers
    where user_id = owner_id
      and canonical_name_key = in_name_key
    limit 1;
  end if;

  -- 3. Match by alias overlap (existing alias matches incoming name, or vice versa)
  if matched.id is null and cardinality(in_search_keys) > 0 then
    select * into matched
    from public.performers
    where user_id = owner_id
      and (
        canonical_name_key = any(in_search_keys)
        or alias_keys && in_search_keys
      )
    order by created_at asc
    limit 1;
  end if;

  if matched.id is null then
    insert into public.performers (
      user_id, name, aliases, profile_url, notes, performer_type,
      height_cm, height_raw, weight_kg, weight_raw,
      measurements_raw, bust_cm, waist_cm, hips_cm,
      cup_band, cup_size, cup_raw, breast_type, breast_size_category,
      hair_color, eye_color, nationality, ethnicity,
      penis_length_cm, penis_length_raw,
      tags, bio_attributes, source_name, field_sources, manual_overrides,
      missing_fields, ai_suggestions, scrape_status, scrape_error, last_scraped_at
    )
    values (
      owner_id,
      in_name,
      in_aliases,
      in_url,
      left(coalesce(p_performer ->> 'notes', ''), 10000),
      case when p_performer ->> 'performerType' in ('female', 'male', 'other', 'unknown')
           then p_performer ->> 'performerType' else 'unknown' end,
      nullif(p_performer ->> 'heightCm', '')::numeric,
      nullif(p_performer ->> 'heightRaw', ''),
      nullif(p_performer ->> 'weightKg', '')::numeric,
      nullif(p_performer ->> 'weightRaw', ''),
      nullif(p_performer ->> 'measurementsRaw', ''),
      nullif(p_performer ->> 'bustCm', '')::numeric,
      nullif(p_performer ->> 'waistCm', '')::numeric,
      nullif(p_performer ->> 'hipsCm', '')::numeric,
      nullif(p_performer ->> 'cupBand', '')::integer,
      nullif(p_performer ->> 'cupSize', ''),
      nullif(p_performer ->> 'cupRaw', ''),
      case when p_performer ->> 'breastType' in ('natural', 'enhanced')
           then p_performer ->> 'breastType' else null end,
      nullif(p_performer ->> 'breastSizeCategory', ''),
      nullif(p_performer ->> 'hairColor', ''),
      nullif(p_performer ->> 'eyeColor', ''),
      nullif(p_performer ->> 'nationality', ''),
      nullif(p_performer ->> 'ethnicity', ''),
      nullif(p_performer ->> 'penisLengthCm', '')::numeric,
      nullif(p_performer ->> 'penisLengthRaw', ''),
      coalesce(array(select jsonb_array_elements_text(coalesce(p_performer -> 'tags', '[]'::jsonb))), '{}'::text[]),
      coalesce(p_performer -> 'bioAttributes', '{}'::jsonb),
      coalesce(nullif(p_performer ->> 'sourceName', ''), 'manual'),
      incoming_sources,
      coalesce(p_performer -> 'manualOverrides', '{}'::jsonb),
      coalesce(array(select jsonb_array_elements_text(coalesce(p_performer -> 'missingFields', '[]'::jsonb))), '{}'::text[]),
      '[]'::jsonb,
      case when p_performer ->> 'scrapeStatus' in ('ok', 'partial', 'blocked', 'not_found', 'error', 'manual')
           then p_performer ->> 'scrapeStatus' else 'manual' end,
      nullif(p_performer ->> 'scrapeError', ''),
      case when nullif(p_performer ->> 'lastScrapedAt', '') is not null
           then (p_performer ->> 'lastScrapedAt')::timestamptz else null end
    )
    returning * into result_row;
    return to_jsonb(result_row) - 'user_id';
  end if;

  -- Merge aliases (preserving existing canonical name and skipping duplicates)
  select coalesce(string_agg(distinct_item, ', '), '')
  into merged_aliases
  from (
    select trim(item) as distinct_item,
           public.normalize_match_key(item) as k
    from unnest(
      regexp_split_to_array(
        concat_ws(',', matched.aliases, in_aliases, case when public.normalize_match_key(in_name) <> matched.canonical_name_key then in_name else null end),
        '[,;|\n]+'
      )
    ) as item
  ) raw_items
  where k <> '' and k <> matched.canonical_name_key;

  select coalesce(array_agg(distinct t order by t), '{}'::text[])
  into merged_tags
  from unnest(
    array_cat(
      matched.tags,
      coalesce(array(select jsonb_array_elements_text(coalesce(p_performer -> 'tags', '[]'::jsonb))), '{}'::text[])
    )
  ) as t
  where trim(t) <> '';

  locked_keys := coalesce(matched.manual_overrides, '{}'::jsonb);
  merged_sources := coalesce(incoming_sources, '{}'::jsonb) || coalesce(matched.field_sources, '{}'::jsonb);

  update public.performers
  set aliases = merged_aliases,
      profile_url = case when locked_keys ? 'profileUrl' or matched.profile_url <> '' then matched.profile_url else in_url end,
      performer_type = case when matched.performer_type <> 'unknown' then matched.performer_type
                            when p_performer ->> 'performerType' in ('female', 'male', 'other', 'unknown') then p_performer ->> 'performerType'
                            else matched.performer_type end,
      height_cm = case when locked_keys ? 'heightCm' or matched.height_cm is not null then matched.height_cm else nullif(p_performer ->> 'heightCm', '')::numeric end,
      height_raw = case when locked_keys ? 'heightRaw' or matched.height_raw is not null then matched.height_raw else nullif(p_performer ->> 'heightRaw', '') end,
      weight_kg = case when locked_keys ? 'weightKg' or matched.weight_kg is not null then matched.weight_kg else nullif(p_performer ->> 'weightKg', '')::numeric end,
      weight_raw = case when locked_keys ? 'weightRaw' or matched.weight_raw is not null then matched.weight_raw else nullif(p_performer ->> 'weightRaw', '') end,
      measurements_raw = case when locked_keys ? 'measurementsRaw' or matched.measurements_raw is not null then matched.measurements_raw else nullif(p_performer ->> 'measurementsRaw', '') end,
      bust_cm = case when locked_keys ? 'bustCm' or matched.bust_cm is not null then matched.bust_cm else nullif(p_performer ->> 'bustCm', '')::numeric end,
      waist_cm = case when locked_keys ? 'waistCm' or matched.waist_cm is not null then matched.waist_cm else nullif(p_performer ->> 'waistCm', '')::numeric end,
      hips_cm = case when locked_keys ? 'hipsCm' or matched.hips_cm is not null then matched.hips_cm else nullif(p_performer ->> 'hipsCm', '')::numeric end,
      cup_band = case when locked_keys ? 'cupBand' or matched.cup_band is not null then matched.cup_band else nullif(p_performer ->> 'cupBand', '')::integer end,
      cup_size = case when locked_keys ? 'cupSize' or matched.cup_size is not null then matched.cup_size else nullif(p_performer ->> 'cupSize', '') end,
      cup_raw = case when locked_keys ? 'cupRaw' or matched.cup_raw is not null then matched.cup_raw else nullif(p_performer ->> 'cupRaw', '') end,
      breast_type = case when locked_keys ? 'breastType' or matched.breast_type is not null then matched.breast_type
                         when p_performer ->> 'breastType' in ('natural', 'enhanced') then p_performer ->> 'breastType'
                         else null end,
      breast_size_category = case when locked_keys ? 'breastSizeCategory' or matched.breast_size_category is not null then matched.breast_size_category else nullif(p_performer ->> 'breastSizeCategory', '') end,
      hair_color = case when locked_keys ? 'hairColor' or matched.hair_color is not null then matched.hair_color else nullif(p_performer ->> 'hairColor', '') end,
      eye_color = case when locked_keys ? 'eyeColor' or matched.eye_color is not null then matched.eye_color else nullif(p_performer ->> 'eyeColor', '') end,
      nationality = case when locked_keys ? 'nationality' or matched.nationality is not null then matched.nationality else nullif(p_performer ->> 'nationality', '') end,
      ethnicity = case when locked_keys ? 'ethnicity' or matched.ethnicity is not null then matched.ethnicity else nullif(p_performer ->> 'ethnicity', '') end,
      penis_length_cm = case when locked_keys ? 'penisLengthCm' or matched.penis_length_cm is not null then matched.penis_length_cm else nullif(p_performer ->> 'penisLengthCm', '')::numeric end,
      penis_length_raw = case when locked_keys ? 'penisLengthRaw' or matched.penis_length_raw is not null then matched.penis_length_raw else nullif(p_performer ->> 'penisLengthRaw', '') end,
      tags = merged_tags,
      bio_attributes = coalesce(p_performer -> 'bioAttributes', '{}'::jsonb) || coalesce(matched.bio_attributes, '{}'::jsonb),
      field_sources = merged_sources,
      scrape_status = case when p_performer ->> 'scrapeStatus' in ('ok', 'partial', 'blocked', 'not_found', 'error', 'manual')
                           then p_performer ->> 'scrapeStatus' else matched.scrape_status end,
      scrape_error = nullif(p_performer ->> 'scrapeError', ''),
      last_scraped_at = coalesce(
        case when nullif(p_performer ->> 'lastScrapedAt', '') is not null
             then (p_performer ->> 'lastScrapedAt')::timestamptz else null end,
        matched.last_scraped_at
      )
  where id = matched.id and user_id = owner_id
  returning * into result_row;

  return to_jsonb(result_row) - 'user_id';
end
$$;

revoke all on function public.upsert_performer_by_alias(jsonb) from public;
grant execute on function public.upsert_performer_by_alias(jsonb) to authenticated;

-- Upgrade create_scene_with_metadata: alias-aware matching, ownership check on performerIds,
-- and safe numeric->integer conversion for durationSeconds.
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
  person_key text;
  person_aliases text;
  person_alias_keys text[];
  person_id text;
  studio_name text;
  resolved_studio_id text;
  resolved_performer_ids text[];
  raw_duration text;
  safe_duration integer;
  created_scene_id text;
begin
  if owner_id is null then
    raise exception 'Authentication is required';
  end if;

  if jsonb_array_length(coalesce(p_metadata -> 'performers', '[]'::jsonb)) > 40 then
    raise exception 'A scene can have at most 40 imported performers';
  end if;

  -- Only keep performer IDs that belong to the authenticated user.
  select coalesce(array_agg(distinct p.id), '{}')
  into resolved_performer_ids
  from jsonb_array_elements_text(coalesce(p_scene -> 'performerIds', '[]'::jsonb)) as sp(performer_id)
  join public.performers p
    on p.id = sp.performer_id and p.user_id = owner_id;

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
    person_key := public.normalize_match_key(person_name);
    person_aliases := left(coalesce(person ->> 'aliases', ''), 500);
    person_alias_keys := public.extract_alias_keys(person_aliases, person_name);

    select id into person_id
    from public.performers
    where user_id = owner_id
      and (
        lower(name) = lower(person_name)
        or (person_key <> '' and canonical_name_key = person_key)
        or (person_key <> '' and alias_keys @> array[person_key])
        or (cardinality(person_alias_keys) > 0 and (canonical_name_key = any(person_alias_keys) or alias_keys && person_alias_keys))
      )
    order by created_at asc
    limit 1;

    if person_id is null then
      insert into public.performers (user_id, name, aliases, profile_url, notes)
      values (
        owner_id,
        person_name,
        person_aliases,
        left(coalesce(person ->> 'profileUrl', ''), 2048),
        ''
      )
      on conflict (user_id, (lower(name))) do nothing
      returning id into person_id;
    end if;

    if person_id is null then
      select id into person_id
      from public.performers
      where user_id = owner_id and lower(name) = lower(person_name)
      limit 1;
    end if;

    if person_id is not null and not person_id = any(resolved_performer_ids) then
      resolved_performer_ids := array_append(resolved_performer_ids, person_id);
    end if;
    person_id := null;
  end loop;

  if cardinality(resolved_performer_ids) > 40 then
    raise exception 'A scene can have at most 40 performers';
  end if;

  resolved_studio_id := coalesce(nullif(p_scene ->> 'studioId', ''), '');
  if resolved_studio_id <> '' then
    select id into resolved_studio_id
    from public.studios
    where id = resolved_studio_id and user_id = owner_id;
    resolved_studio_id := coalesce(resolved_studio_id, '');
  end if;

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

  raw_duration := nullif(btrim(coalesce(p_scene ->> 'durationSeconds', '')), '');
  if raw_duration is not null and raw_duration ~ '^\d+(\.\d+)?$' then
    safe_duration := round(raw_duration::numeric)::integer;
    if safe_duration < 1 or safe_duration > 86400 then
      safe_duration := null;
    end if;
  else
    safe_duration := null;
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
    safe_duration,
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
