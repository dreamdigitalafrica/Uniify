(() => {
  const form = document.getElementById('landing-review-form');
  if (!form) return;
  const status = document.getElementById('landing-review-status');
  const signIn = document.getElementById('landing-review-signin');
  const retry = document.getElementById('landing-review-retry');
  const message = form.elements.namedItem('message');
  const button = form.querySelector('[type=submit]');
  const rating = form.elements.namedItem('rating');
  const edit = document.getElementById('landing-review-edit');
  const consent = form.elements.namedItem('allowPublication');
  const publicSection = document.getElementById('artist-reviews');
  const publicList = document.getElementById('artist-reviews-list');
  let savedReview = null;
  const ratingValue = document.getElementById('landing-review-rating');

  function showRating() {
    ratingValue.textContent = rating.value ? rating.value + ' out of 5' : '';
  }
  form.addEventListener('change', showRating);

  async function request(data) {
    const response = await fetch('/api/auth/review', {
      cache: 'no-store',
      ...(data && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
    });
    const result = await response.json().catch(() => ({}));
    if (response.ok) return result.review;
    const error = new Error(result.error || 'Reviews are temporarily unavailable.');
    error.status = response.status;
    throw error;
  }

  function showSignIn() {
    status.textContent = 'Use your Uniify account to share your experience.';
    signIn.hidden = false;
  }

  function showReceipt(review, justSaved = false) {
    savedReview = review;
    form.reset();
    showRating();
    form.hidden = true;
    edit.hidden = false;
    status.textContent = review.published ? 'Your review is published on the homepage.'
      : review.allowPublication ? 'Review received. It can appear on the homepage once approved.'
      : 'Your review was sent privately to the Uniify team.';
    if (justSaved) {
      status.dataset.state = 'saved';
      edit.focus({ preventScroll: true });
    }
  }

  edit.addEventListener('click', () => {
    rating.value = String(savedReview.rating);
    message.value = savedReview.message;
    consent.checked = savedReview.allowPublication === true;
    showRating();
    button.textContent = 'Update review';
    edit.hidden = true;
    form.hidden = false;
    delete status.dataset.state;
    status.textContent = savedReview.published ? 'Changes to a published review need fresh approval.' : '';
    message.focus();
  });

  async function refreshPublished() {
    try {
      const response = await fetch('/api/auth/published-reviews', { cache: 'no-store' });
      if (!response.ok) return;
      const { reviews } = await response.json();
      publicList.replaceChildren(...reviews.map(review => {
        const figure = document.createElement('figure');
        figure.className = 'artist-review-card';
        const stars = document.createElement('span');
        stars.className = 'artist-review-stars';
        stars.setAttribute('role', 'img');
        stars.setAttribute('aria-label', review.rating + ' out of 5 stars');
        stars.textContent = '★'.repeat(review.rating) + '☆'.repeat(5 - review.rating);
        const quote = document.createElement('blockquote');
        quote.textContent = review.message;
        const caption = document.createElement('figcaption');
        caption.textContent = 'Uniify artist';
        figure.append(stars, quote, caption);
        return figure;
      }));
      publicSection.hidden = reviews.length === 0;
      window.ScrollTrigger?.refresh();
    } catch { /* Feedback submission remains available if the public feed is unavailable. */ }
  }

  async function loadReview() {
    retry.hidden = true;
    status.textContent = 'Checking sign-in…';
    try {
      const review = await request();
      if (review) showReceipt(review);
      else {
        form.hidden = false;
        status.textContent = '';
      }
    } catch (error) {
      if (error.status === 401 || error.status === 403) showSignIn();
      else {
        status.textContent = 'Couldn’t load reviews. Please try again.';
        retry.hidden = false;
      }
    }
  }

  retry.addEventListener('click', loadReview);
  message.addEventListener('input', () => message.setCustomValidity(''));
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const text = message.value.trim();
    if (text.length < 10) {
      message.setCustomValidity('Write at least 10 characters.');
      message.reportValidity();
      return;
    }
    button.disabled = true;
    delete status.dataset.state;
    status.textContent = 'Saving your review…';
    try {
      const review = await request({ rating: Number(rating.value), message: text, allowPublication: consent.checked });
      showReceipt(review, true);
      refreshPublished();
    } catch (error) {
      if (error.status === 401 || error.status === 403) {
        showSignIn();
        status.textContent = 'Your session ended. Sign in again to save your review.';
      } else {
        status.textContent = error.message || 'Couldn’t save your review. Please try again.';
      }
    } finally {
      button.disabled = false;
    }
  });
  loadReview();
  refreshPublished();
})();
