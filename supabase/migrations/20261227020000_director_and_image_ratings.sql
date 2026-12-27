-- Add director to scenes, and star_rating + cummed to screenshots.
alter table public.scenes
  add column if not exists director text not null default '';

alter table public.screenshots
  add column if not exists star_rating integer check (star_rating is null or star_rating between 1 and 5),
  add column if not exists cummed boolean not null default false;
