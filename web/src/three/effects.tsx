import { useEffect, useState, type PointerEvent, type ReactNode } from 'react';

const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Tips a card toward the pointer. */
export function Tilt({ children, className = '', delay = 0 }: { children: ReactNode; className?: string; delay?: number }) {
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (reduced() || e.pointerType === 'touch') return;
    const el = e.currentTarget, r = el.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
    el.style.setProperty('--rx', `${-y * 9}deg`);
    el.style.setProperty('--ry', `${x * 11}deg`);
    el.style.setProperty('--gx', `${(x + 0.5) * 100}%`);
    el.style.setProperty('--gy', `${(y + 0.5) * 100}%`);
  };
  const leave = (e: PointerEvent<HTMLDivElement>) => { for (const p of ['--rx', '--ry', '--gx', '--gy']) e.currentTarget.style.removeProperty(p); };
  return <div className={`tilt-wrap ${className}`} style={{ animationDelay: `${delay}ms` }}><div className="tilt" onPointerMove={move} onPointerLeave={leave}>{children}</div></div>;
}

/** Counts up to the value on first show. */
export function useCountUp(value: number, ms = 900) {
  const [shown, setShown] = useState(reduced() ? value : 0);
  useEffect(() => {
    if (reduced()) { setShown(value); return; }
    let frame = 0;
    const from = shown, start = performance.now();
    const step = (now: number) => {
      const p = Math.min(1, (now - start) / ms);
      setShown(p === 1 ? value : from + (value - from) * (1 - (1 - p) ** 3));
      if (p < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [value]);
  return shown;
}
