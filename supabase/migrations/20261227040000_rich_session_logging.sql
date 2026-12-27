-- Phase: Rich interactive session logging, detailed performance ratings,
-- highlight tags, peak timestamp, and per-session favorite/finishing frames.
-- Safe and idempotent.

alter table public.sessions
  add column if not exists performance_rating integer check (performance_rating is null or performance_rating between 1 and 10),
  add column if not exists dirty_talk_rating integer check (dirty_talk_rating is null or dirty_talk_rating between 1 and 10),
  add column if not exists moaning_rating integer check (moaning_rating is null or moaning_rating between 1 and 10),
  add column if not exists expression_rating integer check (expression_rating is null or expression_rating between 1 and 10),
  add column if not exists chemistry_rating integer check (chemistry_rating is null or chemistry_rating between 1 and 10),
  add column if not exists production_rating integer check (production_rating is null or production_rating between 1 and 10),
  add column if not exists peak_timestamp text not null default '',
  add column if not exists highlights text[] not null default '{}',
  add column if not exists standout_notes text not null default '';

alter table public.screenshots
  add column if not exists session_id text not null default '',
  add column if not exists frame_note text not null default '';
