-- Add performer_id, image_rating (sfw | nude), and image_slot (face | tits | ass | pussy | asshole)
-- to public.screenshots, keeping all records strictly UID-scoped via RLS.

alter table public.screenshots
  add column if not exists performer_id text not null default '',
  add column if not exists image_rating text not null default 'sfw',
  add column if not exists image_slot text not null default '';

alter table public.screenshots
  drop constraint if exists screenshots_image_rating_valid,
  drop constraint if exists screenshots_image_slot_valid;

alter table public.screenshots
  add constraint screenshots_image_rating_valid
    check (image_rating in ('sfw', 'nude')),
  add constraint screenshots_image_slot_valid
    check (image_slot in ('', 'full_body', 'face', 'tits', 'ass', 'pussy', 'asshole'));
