document.addEventListener('DOMContentLoaded', () => {
  const bgLayer = document.getElementById('bg-layer');
  if (!bgLayer) return;

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const frag = document.createDocumentFragment();
  const animated = [];

  // Ambient drifting cobalt dots
  for (let i = 0; i < 48; i++) {
    const x = (i * 37.3 + 11) % 100;
    const y = (i * 19.7 + 7) % 100;
    const size = (((i * 7 + 3) % 15) / 10 + 0.5) * 3;
    const drift = ((i % 5) - 2) * 0.054;
    const opacity = ((i * 11 + 5) % 35) / 100 + 0.08;

    const el = document.createElement('div');
    el.className = 'particle';
    el.style.cssText = `left:${x}%;top:${y}%;width:${size}px;height:${size}px;opacity:${opacity};`;
    frag.appendChild(el);
    animated.push({ el, drift, rotate: '' });
  }

  // Background vertical hairlines
  [
    { x: 25, drift: 0.036 },
    { x: 75, drift: -0.027 },
    { x: 8,  drift: 0.018 },
    { x: 92, drift: -0.042 }
  ].forEach((l) => {
    const el = document.createElement('div');
    el.className = 'bg-line';
    el.style.left = `${l.x}%`;
    frag.appendChild(el);
    animated.push({ el, drift: l.drift, rotate: '' });
  });

  // Subtle geometric rings
  [
    { w: 600, h: 600, right: -180, top: '5%',  drift: -0.06,  color: 'rgba(65,105,255,0.10)' },
    { w: 900, h: 900, right: -330, top: '2%',  drift: -0.03,  color: 'rgba(255,255,255,0.04)' },
    { w: 500, h: 500, left: -160,  top: '55%', drift: 0.045,  color: 'rgba(65,105,255,0.08)' }
  ].forEach((c) => {
    const el = document.createElement('div');
    el.className = 'bg-circle';
    el.style.cssText = `width:${c.w}px;height:${c.h}px;top:${c.top};border-color:${c.color};`
      + (c.right !== undefined ? `right:${c.right}px;` : '')
      + (c.left !== undefined ? `left:${c.left}px;` : '');
    frag.appendChild(el);
    animated.push({ el, drift: c.drift, rotate: '' });
  });

  // Accent diagonals
  [
    { top: '20%', left: '88%', height: '50vh', opacity: 0.15, rotate: 'rotate(15deg)',  drift: -0.06 },
    { top: '60%', left: '15%', height: '35vh', opacity: 0.10, rotate: 'rotate(-12deg)', drift: 0.054 }
  ].forEach((d) => {
    const el = document.createElement('div');
    el.className = 'bg-diag';
    el.style.cssText = `top:${d.top};left:${d.left};height:${d.height};background:var(--primary);opacity:${d.opacity};transform:${d.rotate};`;
    frag.appendChild(el);
    animated.push({ el, drift: d.drift, rotate: d.rotate });
  });

  // Single batched DOM insertion
  bgLayer.appendChild(frag);

  // Demand-driven animation loop (sleeps at 0% CPU when idle or tab hidden)
  const blob = document.getElementById('blob');
  const rawMouse = { x: -500, y: -500 };
  const smMouse = { x: -500, y: -500 };
  let rawScroll = window.scrollY;
  let smScroll = window.scrollY;
  let rafId = 0;

  function applyScrollTransforms(scrollVal) {
    const scale = document.documentElement.classList.contains('particle-morph-ready') ? 0.58 : 1;
    const scaled = scrollVal * scale;
    for (let i = 0; i < animated.length; i++) {
      const { el, drift, rotate } = animated[i];
      el.style.transform = `translate3d(${(scaled * drift).toFixed(2)}px, 0, 0)${rotate ? ' ' + rotate : ''}`;
    }
  }

  function step() {
    rafId = 0;
    if (document.hidden || reducedMotion.matches) return;

    const dx = rawMouse.x - smMouse.x;
    const dy = rawMouse.y - smMouse.y;
    const ds = rawScroll - smScroll;

    const mouseMoving = Math.abs(dx) > 0.15 || Math.abs(dy) > 0.15;
    const scrollMoving = Math.abs(ds) > 0.15;

    if (mouseMoving) {
      smMouse.x += dx * 0.07;
      smMouse.y += dy * 0.07;
      if (blob) {
        blob.style.transform = `translate3d(${(smMouse.x - 240).toFixed(1)}px, ${(smMouse.y - 240).toFixed(1)}px, 0)`;
      }
    }

    if (scrollMoving) {
      smScroll += ds * 0.08;
      applyScrollTransforms(smScroll);
    }

    if (mouseMoving || scrollMoving) {
      rafId = requestAnimationFrame(step);
    }
  }

  function wake() {
    if (reducedMotion.matches || document.hidden || rafId) return;
    rafId = requestAnimationFrame(step);
  }

  window.addEventListener('mousemove', (e) => {
    rawMouse.x = e.clientX;
    rawMouse.y = e.clientY;
    wake();
  }, { passive: true });

  window.addEventListener('scroll', () => {
    rawScroll = window.scrollY;
    wake();
  }, { passive: true });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) wake();
  });

  // Apply initial parallax position once
  if (!reducedMotion.matches) {
    applyScrollTransforms(smScroll);
  }
});
