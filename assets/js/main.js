
/* NEXORA navigation, reveal effects and subtle cloud parallax */
const menuButton=document.querySelector('.nx-menu');
const nav=document.querySelector('.nx-nav');
if(menuButton&&nav){
  menuButton.addEventListener('click',()=>{
    const open=nav.classList.toggle('open');
    menuButton.setAttribute('aria-expanded',String(open));
  });
  nav.querySelectorAll('a').forEach(link=>link.addEventListener('click',()=>{
    nav.classList.remove('open');
    menuButton.setAttribute('aria-expanded','false');
  }));
}
const revealObserver=new IntersectionObserver(entries=>{
  entries.forEach(entry=>{
    if(entry.isIntersecting){
      entry.target.classList.add('visible');
      revealObserver.unobserve(entry.target);
    }
  });
},{threshold:.12});
document.querySelectorAll('.nx-reveal').forEach(el=>revealObserver.observe(el));
const world=document.querySelector('.ambient-bg');
if(world&&window.matchMedia('(hover:hover) and (pointer:fine)').matches&&!window.matchMedia('(prefers-reduced-motion: reduce)').matches){
  let frame=0;
  window.addEventListener('pointermove',event=>{
    if(frame)return;
    frame=requestAnimationFrame(()=>{
      const x=(event.clientX/window.innerWidth-.5)*-10;
      const y=(event.clientY/window.innerHeight-.5)*-8;
      world.style.setProperty('--nx-pointer-x',x+'px');
      world.style.setProperty('--nx-pointer-y',y+'px');
      frame=0;
    });
  },{passive:true});
}
