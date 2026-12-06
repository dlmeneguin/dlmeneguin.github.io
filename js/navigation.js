document.addEventListener('DOMContentLoaded', () => {
  const header = document.getElementById('header');
  const hamburger = document.getElementById('hamburger');
  const mobileMenu = document.getElementById('mobile-menu');
  const iconMenu = document.getElementById('icon-menu');
  const iconClose = document.getElementById('icon-close');
  const navBtns = document.querySelectorAll('[data-nav]');
  const scrollElements = document.querySelectorAll('[data-scroll-to]');

  let menuOpen = false;
  let headerScrolled = false;

  function toggleMenu(forceState) {
    menuOpen = typeof forceState === 'boolean' ? forceState : !menuOpen;
    if (mobileMenu) mobileMenu.classList.toggle('open', menuOpen);
    if (hamburger) {
      hamburger.setAttribute('aria-expanded', String(menuOpen));
      hamburger.setAttribute('aria-label', menuOpen ? 'Close navigation menu' : 'Open navigation menu');
    }
    if (iconMenu) iconMenu.style.display = menuOpen ? 'none' : 'block';
    if (iconClose) iconClose.style.display = menuOpen ? 'block' : 'none';
  }

  if (hamburger) hamburger.addEventListener('click', () => toggleMenu());

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && menuOpen) {
      toggleMenu(false);
      hamburger?.focus();
    }
  });

  function setActiveNav(id) {
    navBtns.forEach((b) => {
      const active = b.dataset.nav === id;
      b.classList.toggle('active', active);
      if (active) {
        b.setAttribute('aria-current', 'location');
      } else {
        b.removeAttribute('aria-current');
      }
    });
  }

  // Unified smooth navigation (navbar logo, nav links, hero CTAs, and footer)
  scrollElements.forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const targetId = btn.getAttribute('data-scroll-to');
      if (!targetId) return;
      e.preventDefault();
      if (window.PortfolioStage && typeof window.PortfolioStage.scrollToStage === 'function') {
        window.PortfolioStage.scrollToStage(targetId);
      } else if (targetId === 'hero') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } else {
        document.getElementById(targetId)?.scrollIntoView({ behavior: 'smooth' });
      }
      if (menuOpen) toggleMenu(false);
    });
  });

  // Update header scrolled state only when threshold actually changes
  function syncHeaderScrolled() {
    if (!header) return;
    const isScrolled = window.scrollY > 20;
    if (isScrolled !== headerScrolled) {
      headerScrolled = isScrolled;
      header.classList.toggle('scrolled', isScrolled);
    }
  }
  window.addEventListener('scroll', syncHeaderScrolled, { passive: true });
  syncHeaderScrolled();

  // Sync active nav with particle morph engine
  window.addEventListener('portfolio:stage-change', (e) => {
    if (e.detail && e.detail.id) {
      setActiveNav(e.detail.id);
    }
  });

  // Single shared IntersectionObserver fallback (when reduced-motion disables particle morph)
  const spyObserver = new IntersectionObserver((entries) => {
    if (window.PortfolioStage && window.PortfolioStage.isParticleStageEnabled()) return;
    entries.forEach((entry) => {
      if (entry.isIntersecting) {
        setActiveNav(entry.target.id);
      }
    });
  }, { threshold: 0.35 });

  ['hero', 'about', 'projects', 'contact'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) spyObserver.observe(el);
  });
});
