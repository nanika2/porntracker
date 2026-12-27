-- Coherent schema catch-up: ensures director, image ratings, full_body slot,
-- and upgrades create_scene_with_metadata to save director and performer_type.
-- Safe and idempotent to run even if earlier migrations were already applied.

alter table public.scenes
  add column if not exists director text not null default '';

alter table public.screenshots
  add column if not exists performer_id text not null default '',
  add column if not exists image_rating text not null default 'sfw',
  add column if not exists image_slot text not null default '',
  add column if not exists star_rating integer,
  add column if not exists cummed boolean not null default false;

alter table public.screenshots
  drop constraint if exists screenshots_image_rating_valid,
  drop constraint if exists screenshots_image_slot_valid,
  drop constraint if exists screenshots_star_rating_valid;

alter table public.screenshots
  add constraint screenshots_image_rating_valid
    check (image_rating in ('sfw', 'nude')),
  add constraint screenshots_image_slot_valid
    check (image_slot in ('', 'full_body', 'face', 'tits', 'ass', 'pussy', 'asshole')),
  add constraint screenshots_star_rating_valid
    check (star_rating is null or star_rating between 1 and 5);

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
  person_type text;
  person_id text;
  existing_type text;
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
    person_type := case
      when person ->> 'performerType' in ('female', 'male', 'other', 'unknown')
      then person ->> 'performerType'
      else 'unknown'
    end;

    select id, performer_type into person_id, existing_type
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

    if person_id is not null and existing_type = 'unknown' and person_type <> 'unknown' then
      update public.performers
      set performer_type = person_type
      where id = person_id and user_id = owner_id;
    end if;

    if person_id is null then
      insert into public.performers (user_id, name, aliases, profile_url, notes, performer_type)
      values (
        owner_id,
        person_name,
        person_aliases,
        left(coalesce(person ->> 'profileUrl', ''), 2048),
        '',
        person_type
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
    existing_type := null;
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
    user_id, title, source_url, release_date, duration_seconds, studio_id, director,
    performer_ids, content_categories, genre_tags, notes
  )
  values (
    owner_id,
    left(btrim(coalesce(p_scene ->> 'title', '')), 300),
    left(coalesce(p_scene ->> 'sourceUrl', ''), 2048),
    left(coalesce(p_scene ->> 'releaseDate', ''), 40),
    safe_duration,
    resolved_studio_id,
    left(btrim(coalesce(p_scene ->> 'director', '')), 180),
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
