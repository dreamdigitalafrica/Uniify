alter table uniify_admin.artist_reviews
  add column publication_allowed boolean not null default false,
  add column published_at timestamptz,
  add constraint artist_reviews_publication_allowed
    check (published_at is null or (publication_allowed and reviewed_at is not null));

create function uniify_admin.save_review(review_rating integer, review_message text, allow_publication boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid := auth.uid();
declare saved uniify_admin.artist_reviews;
begin
  if actor is null or not exists (select 1 from auth.users u where u.id = actor
      and u.email_confirmed_at is not null and u.deleted_at is null and u.is_anonymous is not true) then
    raise sqlstate 'PT403' using message = 'A verified account is required.';
  end if;
  if review_rating is not null or review_message is not null then
    if allow_publication is null or review_rating is null or review_rating not between 1 and 5
        or length(coalesce(btrim(review_message),'')) not between 10 and 1500 then
      raise sqlstate 'PT400' using message = 'Invalid review.';
    end if;
    insert into uniify_admin.artist_reviews (user_id,rating,message,publication_allowed)
    values (actor,review_rating,btrim(review_message),allow_publication)
    on conflict (user_id) do update set rating = excluded.rating, message = excluded.message,
      submitted_at = clock_timestamp(), reviewed_at = null, publication_allowed = excluded.publication_allowed, published_at = null
    where (artist_reviews.rating,artist_reviews.message,artist_reviews.publication_allowed)
      is distinct from (excluded.rating,excluded.message,excluded.publication_allowed);
  end if;
  select * into saved from uniify_admin.artist_reviews where user_id = actor;
  if not found then return 'null'::jsonb; end if;
  return jsonb_build_object('rating',saved.rating,'message',saved.message,'allowPublication',saved.publication_allowed,'published',saved.published_at is not null);
end
$$;

-- Existing clients can read and save through the original RPC. Consent defaults to private.
create or replace function uniify_admin.own_review(review_rating integer, review_message text) returns jsonb
language sql security definer set search_path = '' as $$
  select uniify_admin.save_review(review_rating, review_message, false)
$$;

create or replace function uniify_admin.reviews(review_filter text, page_offset integer) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform uniify_admin.require_staff_mfa();
  if review_filter is null or review_filter not in ('all','new','reviewed','published') or page_offset is null
      or page_offset not between 0 and 1000000 then
    raise sqlstate 'PT400' using message = 'Invalid reviews filter.';
  end if;
  return (
    with summary as (
      select count(*) as total, count(*) filter (where reviewed_at is null) as pending,
        count(*) filter (where published_at is not null) as published, round(avg(rating),1) as average from uniify_admin.artist_reviews
    ), selected as (
      select r.* from uniify_admin.artist_reviews r
      where review_filter = 'all' or (review_filter = 'new' and reviewed_at is null)
        or (review_filter = 'reviewed' and reviewed_at is not null)
        or (review_filter = 'published' and published_at is not null)
      order by submitted_at desc, user_id desc limit 15 offset page_offset
    )
    select jsonb_build_object('total',total,'pending',pending,'published',published,'average',average,
      'matching',case review_filter when 'new' then pending when 'published' then published when 'reviewed' then total-pending else total end,
      'reviews', coalesce((select jsonb_agg(jsonb_build_object('id',r.user_id,'rating',r.rating,
        'message',r.message,'allowPublication',r.publication_allowed,'published',r.published_at is not null,
        'submittedAt',r.submitted_at,'reviewed',r.reviewed_at is not null,
        'artist',coalesce(nullif(left(w.data#>>'{profile,artist}',120),''),nullif(left(u.raw_user_meta_data->>'artist_name',120),''), 'Uniify member'))
        order by r.submitted_at desc, r.user_id desc)
        from selected r join auth.users u on u.id = r.user_id
        left join public.artist_workspaces w on w.user_id = r.user_id),'[]'::jsonb))
    from summary
  );
end
$$;

create or replace function uniify_admin.set_review_state(artist_id uuid, expected_submission timestamptz, mark_reviewed boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform uniify_admin.require_staff_mfa();
  if artist_id is null or expected_submission is null or mark_reviewed is null then
    raise sqlstate 'PT400' using message = 'Invalid review update.';
  end if;
  update uniify_admin.artist_reviews set reviewed_at = case when mark_reviewed then clock_timestamp() end,
    published_at = case when mark_reviewed then published_at end
    where user_id = artist_id and submitted_at = expected_submission;
  if not found then raise sqlstate 'PT409' using message = 'Review changed. Reload and try again.'; end if;
  return jsonb_build_object('ok',true);
end
$$;

create function uniify_admin.publish_review(artist_id uuid, expected_submission timestamptz, make_public boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform uniify_admin.require_staff_mfa();
  if artist_id is null or expected_submission is null or make_public is null then
    raise sqlstate 'PT400' using message = 'Invalid publication request.';
  end if;
  update uniify_admin.artist_reviews
    set published_at = case when make_public then coalesce(published_at, now()) end,
        reviewed_at = coalesce(reviewed_at, now())
    where user_id = artist_id and submitted_at = expected_submission and (not make_public or publication_allowed);
  if not found then
    raise sqlstate 'PT409' using message = 'This review changed or lacks permission to publish.';
  end if;
  return jsonb_build_object('ok',true);
end
$$;

create function uniify_admin.published_reviews() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'rating', rating, 'message', message) order by published_at desc, user_id desc), '[]'::jsonb)
  from (select rating,message,published_at,user_id from uniify_admin.artist_reviews
    where published_at is not null and publication_allowed
    order by published_at desc,user_id desc limit 9) published
$$;

create function public.save_artist_review(review_rating integer, review_message text, allow_publication boolean) returns jsonb
language sql security invoker set search_path = '' as $$
  select uniify_admin.save_review(review_rating, review_message, allow_publication)
$$;
create function public.admin_publish_review(artist_id uuid, expected_submission timestamptz, make_public boolean) returns jsonb
language sql security invoker set search_path = '' as $$
  select uniify_admin.publish_review(artist_id, expected_submission, make_public)
$$;
create function public.published_artist_reviews() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select uniify_admin.published_reviews()
$$;

revoke all on function uniify_admin.save_review(integer,text,boolean), uniify_admin.publish_review(uuid,timestamptz,boolean),
  public.save_artist_review(integer,text,boolean), public.admin_publish_review(uuid,timestamptz,boolean),
  uniify_admin.published_reviews(), public.published_artist_reviews() from public, anon, authenticated;
grant execute on function uniify_admin.save_review(integer,text,boolean), uniify_admin.publish_review(uuid,timestamptz,boolean),
  public.save_artist_review(integer,text,boolean), public.admin_publish_review(uuid,timestamptz,boolean) to authenticated;
grant usage on schema uniify_admin to anon;
grant execute on function uniify_admin.published_reviews(), public.published_artist_reviews() to anon, authenticated;
