// Previous / Next buttons for a sideways row of cards. Phones swipe; a mouse
// wheel only scrolls down the page, so on desktop these buttons are the way
// to see the rest of a row. They show only while there is more to that side,
// and only on devices with a mouse or trackpad (see .rail-arrow in globals.css).
import * as React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

type RailRef = React.RefObject<HTMLElement | null>;

export function useRailArrows(railRef: RailRef, contentKey: unknown) {
  const [edges, setEdges] = React.useState({ previous: false, next: false });

  const update = React.useCallback(() => {
    const rail = railRef.current;
    if (!rail) return;
    const previous = rail.scrollLeft > 2;
    const next = rail.scrollWidth - rail.clientWidth - rail.scrollLeft > 2;
    setEdges((current) => (current.previous === previous && current.next === next ? current : { previous, next }));
  }, [railRef]);

  React.useEffect(() => {
    const rail = railRef.current;
    if (!rail) return;
    const frame = window.requestAnimationFrame(update);
    rail.addEventListener('scroll', update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(rail);
    return () => {
      window.cancelAnimationFrame(frame);
      rail.removeEventListener('scroll', update);
      observer.disconnect();
    };
  }, [railRef, update, contentKey]);

  const move = React.useCallback((direction: -1 | 1) => {
    const rail = railRef.current;
    if (!rail) return;
    // Most of a screen at a time, so the card cut off at the edge comes back
    // into full view; rows that snap settle on a card edge anyway.
    rail.scrollBy({ left: direction * Math.max(rail.clientWidth * 0.85, 1), behavior: 'smooth' });
  }, [railRef]);

  return { ...edges, move };
}

/**
 * Render inside a `position: relative` box that holds the row. `contentKey`
 * changes when the row's cards change (e.g. their count), so the buttons
 * re-check how far the row reaches.
 */
export function RailArrows({ railRef, label, contentKey }: { railRef: RailRef; label: string; contentKey: unknown }) {
  const { previous, next, move } = useRailArrows(railRef, contentKey);
  return (
    <>
      {previous ? (
        <button type="button" onClick={() => move(-1)} className="rail-arrow rail-arrow--previous" aria-label={`Previous ${label}`}>
          <ChevronLeft className="h-6 w-6" aria-hidden="true" />
        </button>
      ) : null}
      {next ? (
        <button type="button" onClick={() => move(1)} className="rail-arrow rail-arrow--next" aria-label={`Next ${label}`}>
          <ChevronRight className="h-6 w-6" aria-hidden="true" />
        </button>
      ) : null}
    </>
  );
}
