(() => {
  const root = document.documentElement;
  const storageKey = 'uniify-appearance';
  const darkIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/></svg>';
  const lightIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 15A8 8 0 0 1 9 4a8 8 0 1 0 11 11Z"/></svg>';

  let saved;
  try { saved = localStorage.getItem(storageKey); } catch {}
  const page = location.pathname;
  const defaultTheme = !/workspace/.test(page) && /onboarding|signin|signup|verify|forgot/.test(page) ? 'light' : 'dark';
  setTheme(saved === 'light' || saved === 'dark' ? saved : defaultTheme);

  function setTheme(theme) {
    root.dataset.appearance = theme;
    root.dataset.theme = theme;
  }

  function sync() {
    const dark = root.dataset.appearance === 'dark';
    const label = dark ? 'Switch to light theme' : 'Switch to dark theme';
    for (const button of document.querySelectorAll('[data-theme-toggle]')) {
      button.innerHTML = dark ? darkIcon : lightIcon;
      button.title = label;
      button.setAttribute('aria-label', label);
      button.setAttribute('aria-pressed', String(dark));
    }
  }

  document.addEventListener('DOMContentLoaded', sync);
  document.addEventListener('click', event => {
    if (!event.target.closest('[data-theme-toggle]')) return;
    event.preventDefault();

    const smoother = window.ScrollSmoother?.get();
    const currentTop = smoother ? smoother.scrollTop() : window.scrollY;
    const section = document.body.classList.contains('uniify-landing')
      ? document.elementFromPoint(innerWidth / 2, innerHeight / 3)?.closest('#smooth-content :is(section, footer)')
      : null;
    const sectionTop = section?.offsetTop;
    const next = root.dataset.appearance === 'dark' ? 'light' : 'dark';
    setTheme(next);
    sync();

    // Keep the visible section anchored even if the new theme changes the page geometry.
    const shift = section ? section.offsetTop - sectionTop : 0;
    const destination = currentTop + shift;
    const scrollTop = smoother ? smoother.scrollTop() : window.scrollY;
    if (Math.abs(destination - scrollTop) >= 1) {
      if (smoother) smoother.scrollTo(destination, false);
      else window.scrollTo({ top: destination, behavior: 'instant' });
    }

    try { localStorage.setItem(storageKey, next); } catch {}
  });
})();
