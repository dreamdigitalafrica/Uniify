alter table uniify_admin.artist_reviews
  add column public_name text,
  add constraint artist_reviews_public_name check (
    public_name is null or (publication_allowed and char_length(public_name) between 1 and 80)
  );

create function uniify_admin.save_review(review_rating integer, review_message text, allow_publication boolean, reviewer_name text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare actor uuid := auth.uid();
declare saved uniify_admin.artist_reviews;
declare display_name text := nullif(btrim(reviewer_name),'');
begin
  if actor is null or not exists (select 1 from auth.users u where u.id = actor
      and u.email_confirmed_at is not null and u.deleted_at is null and u.is_anonymous is not true) then
    raise sqlstate 'PT403' using message = 'A verified account is required.';
  end if;
  if review_rating is not null or review_message is not null then
    if allow_publication is null or review_rating is null or review_rating not between 1 and 5
        or length(coalesce(btrim(review_message),'')) not between 10 and 1500 or (display_name is not null and (not allow_publication or length(display_name) > 80
            or display_name ~ '[[:cntrl:]]')) then
      raise sqlstate 'PT400' using message = 'Invalid review.';
    end if;
    insert into uniify_admin.artist_reviews (user_id,rating,message,publication_allowed,public_name)
    values (actor,review_rating,btrim(review_message),allow_publication,display_name)
    on conflict (user_id) do nothing;
  end if;
  select * into saved from uniify_admin.artist_reviews where user_id = actor;
  if not found then return 'null'::jsonb; end if;
  -- Retrying the exact same submission is safe, including after staff approval.
  if review_rating is not null and (saved.rating,saved.message,saved.publication_allowed,saved.public_name)
      is distinct from (review_rating,btrim(review_message),allow_publication,display_name) then
    raise sqlstate 'PT409' using message = 'This account already submitted a review.';
  end if;
  return jsonb_build_object('rating',saved.rating,'message',saved.message,'allowPublication',saved.publication_allowed,'publicName',saved.public_name,'published',saved.published_at is not null);
end
$$;

create or replace function uniify_admin.save_review(review_rating integer, review_message text, allow_publication boolean) returns jsonb
language sql security definer set search_path = '' as $$
  select uniify_admin.save_review(review_rating,review_message,allow_publication,null)
$$;

create function public.save_named_artist_review(review_rating integer, review_message text, allow_publication boolean, reviewer_name text)
returns jsonb language sql security invoker set search_path = '' as $$
  select uniify_admin.save_review(review_rating,review_message,allow_publication,reviewer_name)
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
        'message',r.message,'publicName',r.public_name,'allowPublication',r.publication_allowed,'published',r.published_at is not null,
        'submittedAt',r.submitted_at,'reviewed',r.reviewed_at is not null,
        'artist',coalesce(nullif(left(w.data#>>'{profile,artist}',120),''),nullif(left(u.raw_user_meta_data->>'artist_name',120),''), 'Uniify member'))
        order by r.submitted_at desc, r.user_id desc)
        from selected r join auth.users u on u.id = r.user_id
        left join public.artist_workspaces w on w.user_id = r.user_id),'[]'::jsonb))
    from summary
  );
end
$$;

create or replace function uniify_admin.published_reviews() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'rating', rating, 'message', message, 'name', public_name) order by published_at desc, user_id desc), '[]'::jsonb)
  from (select rating,message,public_name,published_at,user_id from uniify_admin.artist_reviews
    where published_at is not null and publication_allowed
    order by published_at desc,user_id desc limit 9) published
$$;

revoke all on function uniify_admin.save_review(integer,text,boolean,text),
  public.save_named_artist_review(integer,text,boolean,text) from public, anon, authenticated;
grant execute on function uniify_admin.save_review(integer,text,boolean,text),
  public.save_named_artist_review(integer,text,boolean,text) to authenticated;
