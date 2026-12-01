create or replace function uniify_admin.save_review(review_rating integer, review_message text, allow_publication boolean) returns jsonb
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
    on conflict (user_id) do nothing;
  end if;
  select * into saved from uniify_admin.artist_reviews where user_id = actor;
  if not found then return 'null'::jsonb; end if;
  -- Retrying the exact same submission is safe, including after staff approval.
  if review_rating is not null and (saved.rating,saved.message,saved.publication_allowed)
      is distinct from (review_rating,btrim(review_message),allow_publication) then
    raise sqlstate 'PT409' using message = 'This account already submitted a review.';
  end if;
  return jsonb_build_object('rating',saved.rating,'message',saved.message,'allowPublication',saved.publication_allowed,'published',saved.published_at is not null);
end
$$;
