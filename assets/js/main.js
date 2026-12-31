// NEXORA interface interactions
const menuButton = document.querySelector('.menu-toggle');
const nav = document.querySelector('.nav');
if (menuButton && nav) {
  menuButton.addEventListener('click', () => {
    const opened = nav.classList.toggle('open');
    menuButton.setAttribute('aria-expanded', String(opened));
  });
  nav.querySelectorAll('a').forEach(link => link.addEventListener('click', () => {
    nav.classList.remove('open');
    menuButton.setAttribute('aria-expanded', 'false');
  }));
}
const observer = new IntersectionObserver(entries => {
  entries.forEach(entry => {
    if (entry.isIntersecting) {
      entry.target.classList.add('visible');
      observer.unobserve(entry.target);
    }
  });
}, {threshold: 0.12});
document.querySelectorAll('.reveal').forEach(el => observer.observe(el));
const glow = document.querySelector('.cursor-glow');
if (glow && window.matchMedia('(hover: hover)').matches) {
  window.addEventListener('pointermove', e => {
    glow.style.left = e.clientX + 'px';
    glow.style.top = e.clientY + 'px';
  });
}
const form = document.querySelector('#contact-form');
if (form) form.addEventListener('submit', e => {
  e.preventDefault();
  const note = document.querySelector('#form-note');
  note.textContent = 'THANK YOU — THIS IS A DEMO. CONNECT A FORM SERVICE TO RECEIVE MESSAGES.';
  note.style.color = '#d8dde3';
  form.reset();
});
