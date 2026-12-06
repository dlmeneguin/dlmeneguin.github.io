document.addEventListener('DOMContentLoaded', () => {
  const contactForm = document.getElementById('contact-form');
  const successBox = document.getElementById('success-box');
  const btnResetForm = document.getElementById('btn-reset-form');

  if (!contactForm || !successBox) return;

  const titleEl = successBox.querySelector('.title');
  const textEl = successBox.querySelector('p');
  const submitBtn = contactForm.querySelector('button[type="submit"]');
  const inpName = document.getElementById('inp-name');
  const inpEmail = document.getElementById('inp-email');
  const inpMsg = document.getElementById('inp-msg');

  let emailJsReady = false;

  // Load EmailJS lazily without blocking page render
  const script = document.createElement('script');
  script.src = 'https://cdn.jsdelivr.net/npm/@emailjs/browser@3/dist/email.min.js';
  script.async = true;
  script.onload = () => {
    if (typeof emailjs !== 'undefined') {
      emailjs.init('OjFuqLsTf8livxHig');
      emailJsReady = true;
    }
  };
  document.head.appendChild(script);

  function resetSuccessCopy() {
    if (titleEl) titleEl.textContent = 'Message sent.';
    if (textEl) textEl.textContent = "I'll get back to you within 48 hours.";
    if (btnResetForm) btnResetForm.textContent = 'Send another →';
  }

  function sendEmail() {
    const templateParams = {
      from_email: inpEmail ? inpEmail.value.trim() : '',
      from_name: inpName ? inpName.value.trim() : '',
      message: inpMsg ? inpMsg.value.trim() : ''
    };

    resetSuccessCopy();
    contactForm.style.display = 'none';
    successBox.classList.add('show');

    if (!emailJsReady || typeof emailjs === 'undefined') {
      if (titleEl) titleEl.textContent = 'Email service unavailable';
      if (textEl) {
        textEl.textContent = 'Please try again in a moment, or email dl.meneguin@gmail.com directly.';
      }
      if (btnResetForm) btnResetForm.textContent = 'Try again';
      return;
    }

    if (submitBtn) submitBtn.disabled = true;
    if (titleEl) titleEl.textContent = 'Sending…';

    emailjs.send('service_dlmeneguin', 'template_t7qir5v', templateParams)
      .then(() => {
        if (submitBtn) submitBtn.disabled = false;
        resetSuccessCopy();
      }, (error) => {
        if (submitBtn) submitBtn.disabled = false;
        if (titleEl) titleEl.textContent = 'Email failed';
        const errorMessage = (error && (error.text || error.message)) || 'Unknown error';
        if (textEl) {
          textEl.textContent = `(${errorMessage}) If the error persists, send an email directly to dl.meneguin@gmail.com`;
        }
        if (btnResetForm) btnResetForm.textContent = 'Try again';
      });
  }

  contactForm.addEventListener('submit', (e) => {
    e.preventDefault();
    sendEmail();
  });

  if (btnResetForm) {
    btnResetForm.addEventListener('click', () => {
      contactForm.reset();
      contactForm.style.display = 'block';
      successBox.classList.remove('show');
    });
  }
});
