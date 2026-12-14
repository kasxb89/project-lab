import { useEffect, useRef } from 'react';
import useReducedMotion from './useReducedMotion.js';

// One panoramic landscape; reading surfaces never move with the scenery.
export default function GlobalBackdrop({ paused }) {
  const canvasRef = useRef(null);
  const timeRef = useRef(8400);
  const camera = useRef({ x: 0, y: 0, vx: 0, vy: 0, tx: 0, ty: 0 });
  const reduced = useReducedMotion();
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) { canvas.dataset.state = 'static'; return; }
    const still = paused || reduced;
    const finePointer = matchMedia('(hover: hover) and (pointer: fine)').matches;
    let width = innerWidth, height = innerHeight, frame = 0, previous = 0;
    const position = (x, depth, time) => {
      const relief = Math.sin(x * .33 + depth * .17 + time * .24) * .92
        + Math.sin(x * .64 - depth * .23 + time * .18) * .38
        + Math.cos(x * .12 + depth * .31 - time * .1) * .32;
      const perspective = 1 / (.48 + depth * .22);
      return [width * .55 + (x + camera.current.x * .65) * width * .055 * perspective,
        height * .34 + (2.7 - relief + camera.current.y * .2) * height * .18 * perspective];
    };
    const draw = (now = 0) => {
      if (!still && now - previous < 1000 / 24) { frame = requestAnimationFrame(draw); return; }
      const elapsed = Math.min(now - previous || 42, 64);
      previous = now;
      if (!still) {
        timeRef.current += elapsed;
        const dt = elapsed / 1000;
        const p = camera.current;
        // Spring: mass 1, stiffness 100, damping 10; interruptions carry velocity.
        p.vx += ((p.tx - p.x) * 100 - p.vx * 10) * dt;
        p.vy += ((p.ty - p.y) * 100 - p.vy * 10) * dt;
        p.x += p.vx * dt; p.y += p.vy * dt;
      }
      const time = timeRef.current / 1000;
      const sky = ctx.createLinearGradient(0, 0, 0, height);
      sky.addColorStop(0, '#14110f'); sky.addColorStop(.43, '#2b1a13'); sky.addColorStop(1, '#17110e');
      ctx.fillStyle = sky; ctx.fillRect(0, 0, width, height);
      const sunX = width * .85 + camera.current.x * 18;
      const sunY = height * .24 + Math.sin(time * .06) * height * .025;
      const sunR = Math.max(width * .31, height * .46);
      const sun = ctx.createRadialGradient(sunX, sunY, 0, sunX, sunY, sunR);
      sun.addColorStop(0, '#f5ae6f85'); sun.addColorStop(.23, '#e577484d');
      sun.addColorStop(.65, '#bb4d2b25'); sun.addColorStop(1, '#a2442300');
      ctx.fillStyle = sun; ctx.fillRect(0, 0, width, height);
      const dawn = ctx.createRadialGradient(width * .08, height * .83, 0, width * .08, height * .83, width * .65);
      dawn.addColorStop(0, '#c4593430'); dawn.addColorStop(1, '#c4593400');
      ctx.fillStyle = dawn; ctx.fillRect(0, 0, width, height);
      for (let ring = 0; ring < 4; ring++) {
        ctx.beginPath();
        ctx.ellipse(sunX, sunY, sunR * (.36 + ring * .15), sunR * (.19 + ring * .065), -.36 + Math.sin(time * .025) * .04, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(240,176,109,${.12 - ring * .018})`;
        ctx.lineWidth = ring === 0 ? 1.2 : .7; ctx.stroke();
      }
      const columns = width < 680 ? 54 : 92;
      const rows = width < 680 ? 23 : 34;
      for (let band = 3; band >= 0; band--) {
        const depth = 2.4 + band * 4.6;
        ctx.beginPath();
        for (let column = 0; column <= columns; column++) {
          const [x, y] = position((column / columns - .5) * 58, depth, time);
          if (!column) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        for (let column = columns; column >= 0; column--) {
          const [x, y] = position((column / columns - .5) * 58, depth + 2.2, time);
          ctx.lineTo(x, y);
        }
        ctx.closePath();
        const ribbon = ctx.createLinearGradient(0, 0, width, 0);
        ribbon.addColorStop(0, '#da663612'); ribbon.addColorStop(.6, '#f29b4f20'); ribbon.addColorStop(1, '#f4bb5b32');
        ctx.fillStyle = ribbon; ctx.fill();
      }
      for (let row = rows; row >= 0; row--) {
        const depth = .6 + row / rows * 32;
        ctx.beginPath();
        for (let column = 0; column <= columns; column++) {
          const [x, y] = position((column / columns - .5) * 58, depth, time);
          if (!column) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        const brightness = 1 - row / rows;
        ctx.strokeStyle = row % 5 === 0 ? `rgba(255,159,95,${.17 + brightness * .26})` : `rgba(208,123,74,${.08 + brightness * .15})`;
        ctx.lineWidth = row % 5 === 0 ? 1.1 : .65; ctx.stroke();
      }
      for (let column = 0; column <= columns; column++) {
        ctx.beginPath();
        for (let row = 0; row <= rows; row++) {
          const [x, y] = position((column / columns - .5) * 58, .6 + row / rows * 32, time);
          if (!row) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = column % 7 === 0 ? '#e9ac6b38' : '#c77c4d19';
        ctx.lineWidth = column % 7 === 0 ? .9 : .55; ctx.stroke();
      }
      for (let index = 0; index < 32; index++) {
        const depth = .6 + ((index * .618 + time * .022) % 1) * 32;
        const [px, py] = position(Math.sin(index * 7.13) * 23, depth, time);
        const radius = Math.max(.8, 2.8 - depth * .075);
        ctx.beginPath(); ctx.arc(px, py, radius * 3, 0, Math.PI * 2);
        ctx.fillStyle = '#ffb96c0d'; ctx.fill();
        ctx.beginPath(); ctx.arc(px, py, radius, 0, Math.PI * 2);
        ctx.fillStyle = index % 3 === 0 ? '#ffd59bb0' : '#ed9a6b75'; ctx.fill();
      }
      const shade = ctx.createLinearGradient(0, 0, width, 0);
      shade.addColorStop(0, '#14110f50'); shade.addColorStop(.45, '#14110f00'); shade.addColorStop(1, '#14110f12');
      ctx.fillStyle = shade; ctx.fillRect(0, 0, width, height);
      if (!still && !document.hidden) frame = requestAnimationFrame(draw);
    };
    const resize = () => {
      width = innerWidth; height = innerHeight;
      const ratio = Math.min(devicePixelRatio || 1, 1.25, 1800 / width);
      canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      if (still) draw();
    };
    const move = event => {
      if (!still && finePointer) { camera.current.tx = event.clientX / width - .5; camera.current.ty = event.clientY / height - .5; }
    };
    const visibility = () => {
      cancelAnimationFrame(frame);
      canvas.dataset.state = document.hidden ? 'hidden' : reduced ? 'reduced' : paused ? 'paused' : 'running';
      if (!document.hidden) { previous = 0; draw(); }
    };
    resize(); visibility();
    addEventListener('resize', resize); addEventListener('pointermove', move, { passive: true });
    document.addEventListener('visibilitychange', visibility);
    return () => { cancelAnimationFrame(frame); removeEventListener('resize', resize); removeEventListener('pointermove', move); document.removeEventListener('visibilitychange', visibility); };
  }, [paused, reduced]);
  return <canvas ref={canvasRef} className="global-backdrop" aria-hidden="true" />;
}
