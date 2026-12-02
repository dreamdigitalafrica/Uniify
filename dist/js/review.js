(() => {
  const form = document.getElementById('landing-review-form');
  if (!form) return;
  const status = document.getElementById('landing-review-status');
  const signIn = document.getElementById('landing-review-signin');
  const retry = document.getElementById('landing-review-retry');
  const message = form.elements.namedItem('message');
  const button = form.querySelector('[type=submit]');
  const rating = form.elements.namedItem('rating');
  const consent = form.elements.namedItem('allowPublication');
  const nameField = document.getElementById('landing-review-name-field');
  const reviewerName = form.elements.namedItem('reviewerName');
  const publicSection = document.getElementById('artist-reviews');
  const publicList = document.getElementById('artist-reviews-list');
  const ratingValue = document.getElementById('landing-review-rating');

  function showRating() {
    ratingValue.textContent = rating.value ? rating.value + ' out of 5' : '';
  }
  form.addEventListener('change', showRating);
  function updateNameField() {
    nameField.hidden = !consent.checked;
    reviewerName.disabled = !consent.checked;
    reviewerName.required = consent.checked;
  }
  consent.addEventListener('change', updateNameField);
  updateNameField();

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

  async function refreshPublished() {
    try {
      const response = await fetch('/api/auth/published-reviews', { cache: 'no-store' });
      if (!response.ok) return;
      const { reviews } = await response.json();
      publicList.replaceChildren(...reviews.map(review => {
        const figure = document.createElement('figure');
        figure.className = 'artist-review-card';
        const author = document.createElement('figcaption');
        author.className = 'artist-review-author';
        const name = review.name || 'Uniify artist';
        const avatar = document.createElement('span');
        avatar.className = 'artist-review-avatar';
        avatar.setAttribute('aria-hidden', 'true');
        avatar.textContent = name.trim().split(/\s+/u).slice(0, 2).map(word => [...word][0]).join('').toUpperCase();
        const displayName = document.createElement('span');
        displayName.className = 'artist-review-name';
        displayName.textContent = name;
        author.append(avatar, displayName);
        const stars = document.createElement('span');
        stars.className = 'artist-review-stars';
        stars.setAttribute('role', 'img');
        stars.setAttribute('aria-label', review.rating + ' out of 5 stars');
        stars.textContent = '★'.repeat(review.rating) + '☆'.repeat(5 - review.rating);
        const quote = document.createElement('blockquote');
        quote.textContent = review.message;
        figure.append(stars, quote, author);
        return figure;
      }));
      const reveal = publicSection.hidden && reviews.length > 0;
      publicSection.hidden = reviews.length === 0;
      window.ScrollTrigger?.refresh();
      if (reveal && location.hash === '#artist-reviews') {
        const smoother = window.ScrollSmoother?.get();
        if (smoother) smoother.scrollTo(publicSection, false, 'top 100px');
        else publicSection.scrollIntoView();
      }
    } catch { /* Feedback submission remains available if the public feed is unavailable. */ }
  }

  async function loadReview() {
    retry.hidden = true;
    status.textContent = 'Checking sign-in…';
    try {
      await request();
      form.hidden = false;
      status.textContent = '';
    } catch (error) {
      if (error.status === 401 || error.status === 403) showSignIn();
      else {
        status.textContent = 'Couldn’t load reviews. Please try again.';
        retry.hidden = false;
      }
    }
  }

  retry.addEventListener('click', loadReview);
  reviewerName.addEventListener('input', () => reviewerName.setCustomValidity(''));
  message.addEventListener('input', () => message.setCustomValidity(''));
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const text = message.value.trim();
    if (text.length < 10) {
      message.setCustomValidity('Write at least 10 characters.');
      message.reportValidity();
      return;
    }
    const name = reviewerName.value.trim();
    if (consent.checked && !name) {
      reviewerName.setCustomValidity('Enter the name you want to show with your review.');
      reviewerName.reportValidity();
      return;
    }
    button.disabled = true;
    status.classList.remove('visually-hidden');
    status.textContent = 'Saving your review…';
    try {
      await request({
        rating: Number(rating.value), message: text, allowPublication: consent.checked,
        ...(consent.checked && { reviewerName: name })
      });
      form.reset();
      updateNameField();
      showRating();
      status.classList.add('visually-hidden');
      status.textContent = 'Review sent.';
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
