import { useEffect, useRef } from 'react';
import { CIRCLE, drawDot, ringAt, RING_BOX, stillWanted } from './dots';
import './loaders.css';

/*
 * The waiting ring: ten Doto dots on a circle, a light going round (dots.ts). Every ring on the
 * page is drawn in one animation frame, all in step.
 */

const drawn = new Set<SVGRectElement[]>();
let frame: number | null = null;

function tick(now: number) {
  const dots = ringAt(now / 1000, false);
  for (const rects of drawn) rects.forEach((el, i) => drawDot(el, dots[i]));
  frame = requestAnimationFrame(tick);
}

function join(rects: SVGRectElement[]) {
  drawn.add(rects);
  if (frame === null) frame = requestAnimationFrame(tick);
}

function leave(rects: SVGRectElement[]) {
  drawn.delete(rects);
  if (drawn.size > 0 || frame === null) return;
  cancelAnimationFrame(frame);
  frame = null;
}

interface Props {
  /** Its width and height in pixels: 14 to 16 beside words, 22 at the foot of a list, 30 in a page. */
  size: number;
  className?: string;
}

/** A ring that waits; the words beside it say what for, so it says nothing itself. */
export function Ring({ size, className }: Props) {
  const box = useRef<SVGSVGElement>(null);

  useEffect(() => {
    const svg = box.current;
    if (!svg) return;
    const rects = [...svg.querySelectorAll('rect')];
    // Less motion: still, half lit, never drawn again.
    if (stillWanted()) {
      const dots = ringAt(0, true);
      rects.forEach((el, i) => drawDot(el, dots[i]));
      return;
    }
    join(rects);
    return () => leave(rects);
  }, []);

  let classes = 'ring';
  if (className) classes += ` ${className}`;
  return (
    <svg ref={box} className={classes} width={size} height={size} viewBox={RING_BOX} fill="currentColor" shapeRendering="geometricPrecision" aria-hidden="true">
      {CIRCLE.map((d) => <rect key={d.ang} />)}
    </svg>
  );
}
