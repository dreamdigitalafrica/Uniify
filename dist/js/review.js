(() => {
  const form = document.getElementById('landing-review-form');
  if (!form) return;
  const status = document.getElementById('landing-review-status');
  const signIn = document.getElementById('landing-review-signin');
  const retry = document.getElementById('landing-review-retry');
  const message = form.elements.namedItem('message');
  const button = form.querySelector('[type=submit]');
  const rating = form.elements.namedItem('rating');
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

  async function loadReview() {
    retry.hidden = true;
    status.textContent = 'Checking sign-in…';
    try {
      const review = await request();
      if (review) {
        rating.value = String(review.rating);
        showRating();
        message.value = review.message;
        button.textContent = 'Update review';
      }
      form.hidden = false;
      status.textContent = review ? 'You’ve already left a review. You can update it here.' : '';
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
      await request({ rating: Number(rating.value), message: text });
      status.dataset.state = 'saved';
      status.textContent = 'Thanks for sharing your review with the Uniify team.';
      button.textContent = 'Update review';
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
})();
