const motion=document.createElement('button');motion.className='motion-control';motion.textContent='Pause motion';motion.setAttribute('aria-pressed','false');const motionItem=document.createElement('li');motionItem.append(motion);document.querySelector('.footer-menu').append(motionItem);const heroVideo = document.querySelector('.hero-video');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
function syncHeroVideo(paused) {
  if (!heroVideo) return;
  if (paused) {
    heroVideo.pause();
    if (heroVideo.hasAttribute('src')) {
      heroVideo.removeAttribute('src');
      heroVideo.load();
    }
    return;
  }
  if (!heroVideo.hasAttribute('src')) {
    const { mobileSrc, src } = heroVideo.dataset;
    heroVideo.src = matchMedia('(max-width: 767.98px)').matches ? mobileSrc : src;
  }
  heroVideo.play().catch(() => {});
}
let paused=false;function setMotion(value){paused=value;syncHeroVideo(value);document.documentElement.classList.toggle('no-motion',value);motion.textContent=value?'Enable motion':'Pause motion';motion.setAttribute('aria-pressed',String(value));if(value){window.ScrollSmoother?.get()?.kill();window.ScrollTrigger?.getAll().forEach(t=>{t.animation?.progress(1);t.kill()});window.gsap?.globalTimeline.getChildren().forEach(t=>{if(t.repeat?.()===-1)t.pause();else t.progress?.(1)});}else if (!reducedMotion.matches) location.reload();}motion.addEventListener('click',()=>setMotion(!paused));if (reducedMotion.matches) setMotion(true);
else syncHeroVideo(false);
reducedMotion.addEventListener('change', event => { if (event.matches) setMotion(true); });
// FAQ interaction is handled once by faq.js.
// Complete the template's mobile navigation with keyboard/focus support.
const mobileNav=document.querySelector('.mobile-menu');
const menuButtons=[...document.querySelectorAll('.mobile-nav-toggler')];
let menuReturnFocus=null;
function syncMenu(){const open=document.body.classList.contains('mobile-menu-visible');menuButtons.forEach(b=>b.setAttribute('aria-expanded',String(open)));mobileNav.inert=!open;mobileNav.setAttribute('aria-hidden',String(!open));}
syncMenu();
new MutationObserver(syncMenu).observe(document.body,{attributes:true,attributeFilter:['class']});
menuButtons.forEach(button=>button.addEventListener('click',()=>{menuReturnFocus=button;syncMenu();setTimeout(()=>{if(document.body.classList.contains('mobile-menu-visible'))mobileNav.querySelector('.close-btn').focus({preventScroll:true});},paused?0:650);}));
function closeMobileMenu(){document.body.classList.remove('mobile-menu-visible');syncMenu();menuReturnFocus?.focus();}
mobileNav.querySelector('.close-btn').addEventListener('click',closeMobileMenu);
document.addEventListener('keydown',event=>{if(!document.body.classList.contains('mobile-menu-visible'))return;if(event.key==='Escape'){event.preventDefault();closeMobileMenu();}if(event.key==='Tab'){const items=[...mobileNav.querySelectorAll('a[href],button')].filter(el=>el.getClientRects().length);const first=items[0],last=items.at(-1);if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}}});

const footerBottom = document.querySelector('.footer-bottom');
const backToTop = document.querySelector('.back-to-top-wrapper');
if (footerBottom && backToTop && 'IntersectionObserver' in window) {
  const observer = new IntersectionObserver(([entry]) => {
    backToTop.classList.toggle('footer-links-visible', entry.isIntersecting);
  });
  observer.observe(footerBottom);
}
