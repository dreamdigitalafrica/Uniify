create or replace function uniify_admin.snapshot(days integer, page_offset integer, search text, include_overview boolean)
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
        'active30', count(*) filter (where last_activity >= now() - interval '30 days'),
        'registrationWeeks', coalesce((select jsonb_agg(jsonb_build_object('week', week, 'count', registrations) order by week)
          from (
            select date_trunc('week', a.created_at at time zone 'UTC')::date week, count(*) registrations
            from accounts a group by 1 order by 1 desc limit 12
          ) weekly), '[]'::jsonb)
      )
      from accounts left join measured using (id)
    ) end,
    'totalArtists', (select count(*) from matches),
    'artists', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', id, 'artist', artist, 'email', email, 'role', role, 'stage', stage, 'goal', goal,
        'createdAt', created_at, 'verified', email_confirmed_at is not null,
        'onboarded', coalesce(onboarded_at between created_at and now(), false), 'lastActivity', last_activity
      ) order by created_at desc, id desc)
      from directory_page left join measured using (id)
    ), '[]'::jsonb)
  ) into result;
  return result;
end
$$;

create function uniify_admin.require_staff_mfa() returns void
language plpgsql stable security invoker set search_path = '' as $$
begin
  if auth.uid() is null or not uniify_admin.is_staff() or (auth.jwt()->>'aal') is distinct from 'aal2' then
    raise sqlstate 'PT403' using message = 'Staff access and authenticator verification are required.';
  end if;
end
$$;

create function uniify_admin.workspace_array(value jsonb) returns setof jsonb
language sql immutable set search_path = '' as $$
  select item from jsonb_array_elements(case when jsonb_typeof(value) = 'array' then value else '[]'::jsonb end) item
  where jsonb_typeof(item) = 'object'
$$;

create function uniify_admin.artist_record(artist_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
  perform uniify_admin.require_staff_mfa();
  select jsonb_build_object(
    'name', coalesce(nullif(left(w.data#>>'{profile,artist}',120),''), left(u.raw_user_meta_data->>'artist_name',120),
      left(u.raw_user_meta_data->>'full_name',120), 'Unnamed artist'),
    'email', left(u.email,254), 'createdAt', u.created_at, 'verified', u.email_confirmed_at is not null,
    'lastSignIn', u.last_sign_in_at, 'updatedAt', w.updated_at,
    'profile', jsonb_build_object(
      'role', left(coalesce(w.data#>>'{profile,role}', ob.details->>'role'),120),
      'stage', left(coalesce(w.data#>>'{profile,stage}', ob.details->>'stage'),120),
      'goal', left(coalesce(w.data#>>'{profile,goal}', ob.details->>'goal'),180),
      'hours', left(coalesce(w.data#>>'{profile,hours}', ob.details->>'hours'),80),
      'bio', left(w.data#>>'{profile,bio}',1500), 'onboardedAt', uniify_admin.recorded_time(ob.details->>'completedAt')),
    'links', coalesce((select jsonb_agg(link) from (
      select jsonb_build_object('label',left(coalesce(item->>'label',item->>'platform'),100),'url',left(item->>'url',2048)) link
      from uniify_admin.workspace_array(w.data#>'{profile,links}') item
      where item->>'url' ~* '^https?://' limit 30) rows), '[]'::jsonb),
    'totals', jsonb_build_object(
      'releases',(select count(*) from uniify_admin.workspace_array(w.data->'releases')),
      'tasks',(select count(*) from uniify_admin.workspace_array(w.data->'tasks') t where t->'archived' is distinct from 'true'),
      'completed',(select count(*) from uniify_admin.workspace_array(w.data->'tasks') t
        where t->'archived' is distinct from 'true' and t->>'status' = 'Done'),
      'checkins',(select count(*) from uniify_admin.workspace_array(w.data->'checkins'))),
    'releases', coalesce((select jsonb_agg(row_data order by target desc nulls last) from (
      select nullif(left(item->>'date',10),'') target, jsonb_build_object('title',left(item->>'title',150),
        'type',left(item->>'type',60),'status',left(item->>'status',60),'target',left(item->>'date',10),
        'delivered',left(item->>'deliveredDate',10)) row_data
      from uniify_admin.workspace_array(w.data->'releases') item order by target desc nulls last limit 30) rows), '[]'::jsonb),
    'tasks', coalesce((select jsonb_agg(row_data order by due asc nulls last) from (
      select nullif(left(item->>'due',10),'') due, jsonb_build_object('title',left(item->>'title',150),
        'status',left(item->>'status',60),'due',left(item->>'due',10)) row_data
      from uniify_admin.workspace_array(w.data->'tasks') item
      where item->'archived' is distinct from 'true' order by due asc nulls last limit 30) rows), '[]'::jsonb),
    'assessments', coalesce((select jsonb_agg(row_data order by recorded desc) from (
      select uniify_admin.recorded_time(item->>'time') recorded, jsonb_build_object('date',uniify_admin.recorded_time(item->>'time'),
        'score', case when jsonb_typeof(item->'score') = 'number' then item->'score' end) row_data
      from uniify_admin.workspace_array(w.data->'history') item
      where uniify_admin.recorded_time(item->>'time') is not null order by recorded desc limit 12) rows), '[]'::jsonb),
    'checkins', coalesce((select jsonb_agg(recorded order by recorded desc) from (
      select uniify_admin.recorded_time(item->>'time') recorded
      from uniify_admin.workspace_array(w.data->'checkins') item
      where uniify_admin.recorded_time(item->>'time') is not null order by recorded desc limit 12) rows), '[]'::jsonb)
  ) into result
  from auth.users u
  left join public.artist_workspaces w on w.user_id = u.id
  cross join lateral (select u.raw_user_meta_data->'uniify_onboarding' as details) ob
  where u.id = artist_id and u.deleted_at is null and u.is_anonymous is not true
    and not exists (select from uniify_admin.staff_members s where s.user_id = u.id);
  if result is null then raise sqlstate 'PT404' using message = 'Artist record not found.'; end if;
  return result;
end
$$;

create table uniify_admin.promotion_drafts (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(title) between 1 and 120),
  subject text not null check (length(subject) between 1 and 150 and subject !~ '[\r\n]'),
  audience text not null check (audience in ('All opted-in artists','New artists','Active artists','Release planners')),
  message text not null check (length(message) between 1 and 8000),
  archived boolean not null default false,
  revision integer not null default 1,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);
alter table uniify_admin.promotion_drafts enable row level security;
revoke all on uniify_admin.promotion_drafts from public, anon, authenticated;
create index promotion_drafts_recent on uniify_admin.promotion_drafts (archived, updated_at desc, id desc);

create function uniify_admin.promotions(show_archived boolean, page_offset integer) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform uniify_admin.require_staff_mfa();
  if show_archived is null or page_offset is null or page_offset not between 0 and 1000000 then
    raise sqlstate 'PT400' using message = 'Invalid campaign filters.';
  end if;
  return jsonb_build_object('total', (select count(*) from uniify_admin.promotion_drafts where archived = show_archived),
    'drafts', coalesce((select jsonb_agg(to_jsonb(p) order by updated_at desc, id desc)
      from (select id,title,subject,audience,message,archived,revision,updated_at
        from uniify_admin.promotion_drafts where archived = show_archived
        order by updated_at desc,id desc limit 12 offset page_offset) p), '[]'::jsonb));
end
$$;

create function uniify_admin.save_promotion(draft_id uuid, expected_revision integer, campaign jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare saved uniify_admin.promotion_drafts;
declare campaign_title text := trim(campaign->>'title');
declare campaign_subject text := trim(campaign->>'subject');
declare campaign_audience text := campaign->>'audience';
declare campaign_message text := trim(campaign->>'message');
declare is_archived boolean := campaign->'archived' = 'true'::jsonb;
begin
  perform uniify_admin.require_staff_mfa();
  if length(coalesce(campaign_title,'')) not between 1 and 120
    or length(coalesce(campaign_subject,'')) not between 1 and 150 or campaign_subject ~ '[\r\n]'
    or length(coalesce(campaign_message,'')) not between 1 and 8000
    or campaign_audience is null or campaign_audience not in ('All opted-in artists','New artists','Active artists','Release planners')
    or (draft_id is null and expected_revision is distinct from 0)
    or (draft_id is not null and coalesce(expected_revision,0) < 1) then
    raise sqlstate 'PT400' using message = 'Invalid campaign draft.';
  end if;
  if draft_id is null then
    insert into uniify_admin.promotion_drafts (title, subject, audience, message, updated_by)
    values (campaign_title,campaign_subject,campaign_audience,campaign_message,auth.uid()) returning * into saved;
  else
    update uniify_admin.promotion_drafts
    set title = campaign_title, subject = campaign_subject, audience = campaign_audience, message = campaign_message,
      archived = coalesce(is_archived,false), updated_by = auth.uid(), updated_at = now(), revision = revision + 1
    where id = draft_id and revision = expected_revision returning * into saved;
    if not found then raise sqlstate 'PT409' using message = 'This draft changed. Reopen it before saving.'; end if;
  end if;
  return to_jsonb(saved) - 'updated_by';
end
$$;

create function public.admin_artist_record(artist_id uuid) returns jsonb
language sql stable security invoker set search_path = '' as $$ select uniify_admin.artist_record(artist_id) $$;

create function public.admin_promotions(show_archived boolean, page_offset integer) returns jsonb
language sql stable security invoker set search_path = '' as $$ select uniify_admin.promotions(show_archived, page_offset) $$;

create function public.admin_save_promotion(draft_id uuid, expected_revision integer, campaign jsonb) returns jsonb
language sql security invoker set search_path = '' as $$ select uniify_admin.save_promotion(draft_id, expected_revision, campaign) $$;

revoke all on function uniify_admin.require_staff_mfa(), uniify_admin.workspace_array(jsonb),
  uniify_admin.artist_record(uuid), uniify_admin.promotions(boolean,integer),
  uniify_admin.save_promotion(uuid,integer,jsonb), public.admin_artist_record(uuid),
  public.admin_promotions(boolean,integer), public.admin_save_promotion(uuid,integer,jsonb)
  from public, anon, authenticated;
grant execute on function uniify_admin.artist_record(uuid), uniify_admin.promotions(boolean,integer),
  uniify_admin.save_promotion(uuid,integer,jsonb), public.admin_artist_record(uuid),
  public.admin_promotions(boolean,integer), public.admin_save_promotion(uuid,integer,jsonb)
  to authenticated;
