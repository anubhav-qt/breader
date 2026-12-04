import { useEffect, useRef } from 'react';
import { drawDot, finishFrame, finishFrom, finishMs, HOLD_MS, spinFrame, stillFrame, stillWanted, WORD_BOX, WORD_DOTS, type DotAt, type Finish } from './dots';
import './loaders.css';

interface Props {
  /** Loading has ended: the circle closes into the b and "reader" is written after it. */
  done: boolean;
  /** The word is whole and was shown a moment: what was loading can take over. */
  onEnd?: () => void;
}

/**
 * Opening a book or a series: the ring spins while it loads, then becomes the word "breader"
 * (dots.ts). With less motion asked for, it waits still and ends at once.
 */
export function Reveal({ done, onEnd }: Props) {
  const box = useRef<SVGSVGElement>(null);
  const word = useRef<SVGGElement>(null);
  /** Read in the animation frame, so a change never restarts it. */
  const doneNow = useRef(done);
  doneNow.current = done;
  const endNow = useRef(onEnd);
  endNow.current = onEnd;
  const still = useRef(stillWanted());

  useEffect(() => {
    const svg = box.current;
    const g = word.current;
    if (!svg || !g) return;
    const rects = [...svg.querySelectorAll('rect')];
    const draw = (shown: { dots: DotAt[]; shift: number }) => {
      rects.forEach((el, i) => drawDot(el, shown.dots[i]));
      g.setAttribute('transform', `translate(${shown.shift.toFixed(3)}, 0)`);
    };
    if (still.current) {
      draw(stillFrame());
      return;
    }
    let began: number | null = null;
    let finish: Finish | null = null;
    let finishAt = 0;
    let frame = 0;
    const tick = (now: number) => {
      if (began === null) began = now;
      if (finish === null && doneNow.current) {
        finish = finishFrom((now - began) / 1000);
        finishAt = now;
      }
      if (finish === null) {
        draw(spinFrame((now - began) / 1000));
        frame = requestAnimationFrame(tick);
        return;
      }
      const ms = now - finishAt;
      draw(finishFrame(finish, ms));
      // Whole, and shown a moment: the last frame stays as it is.
      if (ms >= finishMs(finish) + HOLD_MS) {
        endNow.current?.();
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  // Still, it ends as soon as loading does.
  useEffect(() => {
    if (still.current && done) endNow.current?.();
  }, [done]);

  const rects = [];
  for (let i = 0; i < WORD_DOTS; i += 1) rects.push(<rect key={i} />);
  return (
    <svg ref={box} className="reveal" width={248} height={47} viewBox={WORD_BOX} fill="currentColor" shapeRendering="geometricPrecision" role="img" aria-label="Opening">
      <g ref={word}>{rects}</g>
    </svg>
  );
}
