-- Private staff membership is managed out of band. It never comes from user metadata.
create schema uniify_admin;
revoke all on schema uniify_admin from public;
grant usage on schema uniify_admin to authenticated;

create table uniify_admin.staff_members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  granted_at timestamptz not null default now()
);
alter table uniify_admin.staff_members enable row level security;
revoke all on uniify_admin.staff_members from public, anon, authenticated;

create function uniify_admin.is_staff() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from uniify_admin.staff_members where user_id = auth.uid())
$$;

create function public.admin_access() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('staff', uniify_admin.is_staff(), 'mfa', coalesce(auth.jwt()->>'aal' = 'aal2', false))
$$;

-- Cloud snapshots can contain imported or incomplete client timestamps.
create function uniify_admin.recorded_time(value text) returns timestamptz
language plpgsql stable set search_path = '' as $$
begin
  if value is null or value !~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?Z$' then
    return null;
  end if;
  return value::timestamptz;
exception when data_exception then
  return null;
end
$$;

create function uniify_admin.snapshot(days integer, page_offset integer, search text, include_overview boolean)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
  if auth.uid() is null or not uniify_admin.is_staff() or (auth.jwt()->>'aal') is distinct from 'aal2' then
    raise sqlstate 'PT403' using message = 'Staff access and authenticator verification are required.';
  end if;
  if days is null or days not in (0, 7, 30, 90) or page_offset is null
    or page_offset not between 0 and 1000000 or search is null or length(search) > 120 then
    raise sqlstate 'PT400' using message = 'Invalid report filters.';
  end if;
  with accounts as materialized (
    select u.id, u.created_at, u.email_confirmed_at,
      left(u.email,254) as email,
      coalesce(nullif(left(w.data#>>'{profile,artist}',120), ''),
        nullif(left(u.raw_user_meta_data->>'artist_name',120), ''),
        nullif(left(u.raw_user_meta_data->>'full_name',120), ''), 'Unnamed artist') as artist,
      left(u.raw_user_meta_data#>>'{uniify_onboarding,role}',80) as role,
      left(u.raw_user_meta_data#>>'{uniify_onboarding,stage}',80) as stage,
      left(u.raw_user_meta_data#>>'{uniify_onboarding,goal}',80) as goal,
      uniify_admin.recorded_time(u.raw_user_meta_data#>>'{uniify_onboarding,completedAt}') as onboarded_at,
      w.data
    from auth.users u
    left join public.artist_workspaces w on w.user_id = u.id
    where u.deleted_at is null and u.is_anonymous is not true
      and not exists (select 1 from uniify_admin.staff_members s where s.user_id = u.id)
      and (days = 0 or u.created_at >= now() - make_interval(days => days))
  ), matches as materialized (
    select * from accounts
    where search = '' or strpos(lower(artist), lower(search)) > 0 or strpos(lower(email), lower(search)) > 0
  ), directory_page as materialized (
    select * from matches order by created_at desc, id desc limit 25 offset page_offset
  ), measured as materialized (
    select a.id, count(*) filter (where activity.kind = 'assessment') > 0 as assessed,
      min(activity.when_at) filter (where activity.kind in ('release_created','task_completed')) as first_action,
      max(activity.when_at) as last_activity
    from accounts a
    cross join lateral (
      select item->>'type' as kind, uniify_admin.recorded_time(item->>'time') as when_at
        from jsonb_array_elements(case when jsonb_typeof(a.data->'events') = 'array' then a.data->'events' else '[]'::jsonb end) item
        where item->>'type' in ('release_created','task_completed')
      union all
      select 'assessment', uniify_admin.recorded_time(item->>'time')
        from jsonb_array_elements(case when jsonb_typeof(a.data->'history') = 'array' then a.data->'history' else '[]'::jsonb end) item
      union all
      select 'checkin', uniify_admin.recorded_time(item->>'time')
        from jsonb_array_elements(case when jsonb_typeof(a.data->'checkins') = 'array' then a.data->'checkins' else '[]'::jsonb end) item
    ) activity
    where (include_overview or a.id in (select id from directory_page))
      and activity.when_at between a.created_at and now()
    group by a.id
  )
  select jsonb_build_object(
    'totals', case when include_overview then (
      select jsonb_build_object(
        'registered', count(*),
        'verified', count(*) filter (where email_confirmed_at is not null),
        'onboarded', count(*) filter (where email_confirmed_at is not null and onboarded_at between created_at and now()),
        'assessed', count(*) filter (where assessed),
        'activated', count(*) filter (where email_confirmed_at is not null and onboarded_at between created_at and now()
          and first_action <= created_at + interval '7 days'),
        'eligible', count(*) filter (where created_at <= now() - interval '7 days'),
        'activatedEligible', count(*) filter (where created_at <= now() - interval '7 days'
          and email_confirmed_at is not null and onboarded_at between created_at and now()
          and first_action <= created_at + interval '7 days'),
        'active7', count(*) filter (where last_activity >= now() - interval '7 days'),
        'active30', count(*) filter (where last_activity >= now() - interval '30 days')
      )
      from accounts left join measured using (id)
    ) end,
    'totalArtists', (select count(*) from matches),
    'artists', coalesce((
      select jsonb_agg(jsonb_build_object(
        'artist', artist, 'email', email, 'role', role, 'stage', stage, 'goal', goal,
        'createdAt', created_at, 'verified', email_confirmed_at is not null,
        'onboarded', coalesce(onboarded_at between created_at and now(), false), 'lastActivity', last_activity
      ) order by created_at desc, id desc)
      from directory_page left join measured using (id)
    ), '[]'::jsonb)
  ) into result;
  return result;
end
$$;

create function public.admin_snapshot(days integer, page_offset integer, search text, include_overview boolean)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select uniify_admin.snapshot(days, page_offset, search, include_overview)
$$;

revoke all on all functions in schema uniify_admin from public, anon, authenticated;
revoke all on function public.admin_access(), public.admin_snapshot(integer, integer, text, boolean) from public, anon, authenticated;
grant execute on function uniify_admin.is_staff(), uniify_admin.snapshot(integer, integer, text, boolean) to authenticated;
grant execute on function public.admin_access(), public.admin_snapshot(integer, integer, text, boolean) to authenticated;
