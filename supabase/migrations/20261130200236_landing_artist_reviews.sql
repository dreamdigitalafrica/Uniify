create table uniify_admin.artist_reviews (
  user_id uuid primary key references auth.users(id) on delete cascade,
  rating smallint not null check (rating between 1 and 5),
  message text not null check (length(btrim(message)) between 10 and 1500),
  submitted_at timestamptz not null default clock_timestamp(),
  reviewed_at timestamptz
);
alter table uniify_admin.artist_reviews enable row level security;
revoke all on uniify_admin.artist_reviews from public, anon, authenticated;
create index artist_reviews_recent on uniify_admin.artist_reviews (submitted_at desc, user_id desc);

create function uniify_admin.own_review(review_rating integer, review_message text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid := auth.uid();
declare saved uniify_admin.artist_reviews;
begin
  if actor is null or not exists (select 1 from auth.users u where u.id = actor
      and u.email_confirmed_at is not null and u.deleted_at is null and u.is_anonymous is not true) then
    raise sqlstate 'PT403' using message = 'A verified account is required.';
  end if;
  if review_rating is not null or review_message is not null then
    if review_rating is null or review_rating not between 1 and 5
        or length(coalesce(btrim(review_message),'')) not between 10 and 1500 then
      raise sqlstate 'PT400' using message = 'Invalid review.';
    end if;
    insert into uniify_admin.artist_reviews (user_id,rating,message)
    values (actor,review_rating,btrim(review_message))
    on conflict (user_id) do update set rating = excluded.rating, message = excluded.message,
      submitted_at = clock_timestamp(), reviewed_at = null
    where (artist_reviews.rating,artist_reviews.message) is distinct from (excluded.rating,excluded.message);
  end if;
  select * into saved from uniify_admin.artist_reviews where user_id = actor;
  if not found then return 'null'::jsonb; end if;
  return jsonb_build_object('rating',saved.rating,'message',saved.message);
end
$$;

create function uniify_admin.reviews(review_filter text, page_offset integer) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform uniify_admin.require_staff_mfa();
  if review_filter is null or review_filter not in ('all','new','reviewed') or page_offset is null
      or page_offset not between 0 and 1000000 then
    raise sqlstate 'PT400' using message = 'Invalid reviews filter.';
  end if;
  return (
    with summary as (
      select count(*) as total, count(*) filter (where reviewed_at is null) as pending,
        round(avg(rating),1) as average from uniify_admin.artist_reviews
    ), selected as (
      select r.* from uniify_admin.artist_reviews r
      where review_filter = 'all' or (reviewed_at is null) = (review_filter = 'new')
      order by submitted_at desc, user_id desc limit 15 offset page_offset
    )
    select jsonb_build_object('total',total,'pending',pending,'average',average,
      'matching',case review_filter when 'new' then pending when 'reviewed' then total-pending else total end,
      'reviews', coalesce((select jsonb_agg(jsonb_build_object('id',r.user_id,'rating',r.rating,
        'message',r.message,'submittedAt',r.submitted_at,'reviewed',r.reviewed_at is not null,
        'artist',coalesce(nullif(left(w.data#>>'{profile,artist}',120),''),nullif(left(u.raw_user_meta_data->>'artist_name',120),''), 'Uniify member'))
        order by r.submitted_at desc, r.user_id desc)
        from selected r join auth.users u on u.id = r.user_id
        left join public.artist_workspaces w on w.user_id = r.user_id),'[]'::jsonb))
    from summary
  );
end
$$;

create function uniify_admin.set_review_state(artist_id uuid, expected_submission timestamptz, mark_reviewed boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform uniify_admin.require_staff_mfa();
  if artist_id is null or expected_submission is null or mark_reviewed is null then
    raise sqlstate 'PT400' using message = 'Invalid review update.';
  end if;
  update uniify_admin.artist_reviews set reviewed_at = case when mark_reviewed then clock_timestamp() end
    where user_id = artist_id and submitted_at = expected_submission;
  if not found then raise sqlstate 'PT409' using message = 'Review changed. Reload and try again.'; end if;
  return jsonb_build_object('ok',true);
end
$$;

create function public.artist_review(review_rating integer, review_message text) returns jsonb
language sql security invoker set search_path = '' as $$ select uniify_admin.own_review(review_rating,review_message) $$;

create function public.admin_reviews(review_filter text, page_offset integer) returns jsonb
language sql stable security invoker set search_path = '' as $$ select uniify_admin.reviews(review_filter,page_offset) $$;

create function public.admin_set_review_state(artist_id uuid, expected_submission timestamptz, mark_reviewed boolean)
returns jsonb language sql security invoker set search_path = '' as $$
  select uniify_admin.set_review_state(artist_id,expected_submission,mark_reviewed)
$$;

revoke all on function uniify_admin.own_review(integer,text), uniify_admin.reviews(text,integer),
  uniify_admin.set_review_state(uuid,timestamptz,boolean), public.artist_review(integer,text),
  public.admin_reviews(text,integer), public.admin_set_review_state(uuid,timestamptz,boolean)
  from public, anon, authenticated;
grant execute on function uniify_admin.own_review(integer,text), uniify_admin.reviews(text,integer),
  uniify_admin.set_review_state(uuid,timestamptz,boolean), public.artist_review(integer,text),
  public.admin_reviews(text,integer), public.admin_set_review_state(uuid,timestamptz,boolean)
  to authenticated;
