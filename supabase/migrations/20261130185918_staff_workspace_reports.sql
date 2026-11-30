create function uniify_admin.workspace_report(report text, days integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
  if auth.uid() is null or not uniify_admin.is_staff() or (auth.jwt()->>'aal') is distinct from 'aal2' then
    raise sqlstate 'PT403' using message = 'Staff access and authenticator verification are required.';
  end if;
  if report is null or report not in ('activation', 'releases')
    or days is null or days not in (0, 7, 30, 90) then
    raise sqlstate 'PT400' using message = 'Invalid report filters.';
  end if;

  if report = 'activation' then
    with cohort as materialized (
      select u.created_at, u.email_confirmed_at is not null as verified,
        uniify_admin.recorded_time(u.raw_user_meta_data#>>'{uniify_onboarding,completedAt}')
          between u.created_at and now() as onboarded,
        jsonb_path_query_array(w.data, '$.history[*].time') as assessments,
        jsonb_path_query_array(w.data, '$.checkins[*].time') as checkins,
        jsonb_path_query_array(w.data, '$.events[*] ? (@.type == "release_created" || @.type == "task_completed").time') as actions
      from auth.users u
      left join public.artist_workspaces w on w.user_id = u.id
      where u.deleted_at is null and u.is_anonymous is not true
        and (days = 0 or u.created_at >= now() - make_interval(days => days))
        and not exists (select 1 from uniify_admin.staff_members s where s.user_id = u.id)
    ), measured as materialized (
      select date_trunc('week', created_at at time zone 'UTC')::date as week, verified, verified and onboarded as onboarded,
        created_at <= now() - interval '7 days' as eligible,
        verified and onboarded and exists (
          select 1 from jsonb_array_elements_text(actions) a(value)
          where uniify_admin.recorded_time(a.value) between created_at and least(now(), created_at + interval '7 days')) as activated,
        exists (select 1 from jsonb_array_elements_text(assessments) a(value)
          where uniify_admin.recorded_time(a.value) between created_at and now()) as assessed,
        exists (select 1 from jsonb_array_elements_text(checkins) c(value)
          where uniify_admin.recorded_time(c.value) between created_at and now()) as checked_in
      from cohort
    ), weekly as (
      select week, count(*) as registered, count(*) filter (where eligible) as eligible,
        count(*) filter (where eligible and activated) as activated
      from measured group by week order by week desc limit 12
    )
    select jsonb_build_object(
      'registered', count(*), 'verified', count(*) filter (where verified),
      'onboarded', count(*) filter (where onboarded),
      'eligible', count(*) filter (where eligible),
      'activated', count(*) filter (where activated),
      'activatedEligible', count(*) filter (where eligible and activated),
      'assessed', count(*) filter (where assessed),
      'checkedIn', count(*) filter (where checked_in),
      'weeks', coalesce((select jsonb_agg(to_jsonb(weekly) order by week desc) from weekly), '[]'::jsonb)
    ) into result from measured;
  else
    with snapshots as materialized (
      select w.data
      from auth.users u join public.artist_workspaces w on w.user_id = u.id
      where u.deleted_at is null and u.is_anonymous is not true
        and (days = 0 or u.created_at >= now() - make_interval(days => days))
        and not exists (select 1 from uniify_admin.staff_members s where s.user_id = u.id)
    ), releases as (
      select item->>'status' as status,
        uniify_admin.recorded_time((item->>'date') || 'T00:00:00Z')::date as target
      from snapshots cross join lateral jsonb_array_elements(
        case when jsonb_typeof(data->'releases') = 'array' then data->'releases' else '[]'::jsonb end) item
    ), roadmap as (
      select item->>'status' as status
      from snapshots cross join lateral jsonb_array_elements(
        case when jsonb_typeof(data->'tasks') = 'array' then data->'tasks' else '[]'::jsonb end) item
      where item->>'archived' is distinct from 'true' and nullif(item->>'releaseId', '') is not null
    ), cutoff as (select (now() at time zone 'UTC')::date as today)
    select jsonb_build_object(
      'totals', (select jsonb_build_object(
        'total', count(*), 'planning', count(*) filter (where status = 'Planning'),
        'production', count(*) filter (where status = 'In production'),
        'scheduled', count(*) filter (where status = 'Scheduled'),
        'released', count(*) filter (where status = 'Released'),
        'archived', count(*) filter (where status = 'Archived'),
        'other', count(*) filter (where status is null or status not in ('Planning','In production','Scheduled','Released','Archived')),
        'upcoming', count(*) filter (where status in ('Planning','In production','Scheduled') and target >= today and target < today + 30),
        'pastDue', count(*) filter (where status in ('Planning','In production','Scheduled') and target < today),
        'undated', count(*) filter (where status in ('Planning','In production','Scheduled') and target is null)
      ) from releases cross join cutoff),
      'roadmap', (select jsonb_build_object(
        'todo', count(*) filter (where status = 'To do'),
        'inProgress', count(*) filter (where status = 'In progress'),
        'done', count(*) filter (where status = 'Done'),
        'deferred', count(*) filter (where status = 'Deferred')
      ) from roadmap)
    ) into result;
  end if;
  return result;
end
$$;

create function public.admin_workspace_report(report text, days integer)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select uniify_admin.workspace_report(report, days)
$$;

revoke all on function uniify_admin.workspace_report(text, integer), public.admin_workspace_report(text, integer)
  from public, anon, authenticated;
grant execute on function uniify_admin.workspace_report(text, integer), public.admin_workspace_report(text, integer)
  to authenticated;
