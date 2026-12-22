import { useCallback, useEffect, useEffectEvent, useState } from 'react';
import type { Tab } from '../components/Header';
import { keepHere, keptNow, libraryNow, PERSONAL, routeNow, sameRoute, seriesId, seriesNow, stepTo, swapFor, type Kept, type LibraryPlace, type Route, type SeriesAt } from './route';

export interface Places {
  route: Route;
  /** The library's place: the one showing, or the one under a book or a series' page. */
  library: LibraryPlace;
  /** A series' page, over the library, and under the reader while a chapter read from it is open. */
  sheet: SeriesAt | null;
  /** To one of the app's places, a step on in the browser's history, so Back comes back. */
  goTo: (next: Route, series: SeriesAt | null) => void;
  /**
   * Back to the place this one was gone to from: the browser's own step back, when that's where it
   * came from; otherwise (an address opened as it is) there, in this one's place.
   */
  goBack: (to: Route, series: SeriesAt | null) => void;
  /** Another place in this one's stead, with no step to come back to. */
  swap: (next: Route, series: SeriesAt | null) => void;
  /** To one of the library's tabs; under a book or a series' page it only waits there. */
  openTab: (tab: Tab, tag?: string) => void;
}

const samePage = (a: SeriesAt | null, b: SeriesAt | null) => !!a && !!b && seriesId(a) === seriesId(b) && a.from === b.from;

/**
 * Where the app is, kept in step with the browser's address and history (lib/route.ts). `onMove`
 * hears of each Back, Forward and address typed in, with what the history kept of the place.
 */
export function useRoute(onMove: (route: Route, kept: Kept) => void): Places {
  const [route, setRoute] = useState<Route>(routeNow);
  const [library, setLibrary] = useState<LibraryPlace>(() => libraryNow(routeNow()) ?? PERSONAL);
  const [sheet, setSheet] = useState<SeriesAt | null>(() => seriesNow(routeNow()));

  /** The app at a place, once the browser's there. What's the same stays the same object, so nothing is made again. */
  const show = useCallback((next: Route, series: SeriesAt | null, under: LibraryPlace | null) => {
    setRoute((r) => (sameRoute(r, next) ? r : next));
    setSheet((s) => (samePage(s, series) ? s : series));
    if (under) setLibrary((l) => (sameRoute(l, under) ? l : under));
  }, []);

  const moved = useEffectEvent(() => {
    const next = routeNow();
    onMove(next, keptNow());
    show(next, seriesNow(next), libraryNow(next));
  });
  useEffect(() => {
    const onPop = () => moved();
    window.addEventListener('popstate', onPop);
    window.addEventListener('hashchange', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('hashchange', onPop);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const goTo = useCallback((next: Route, series: SeriesAt | null) => {
    stepTo(next, series);
    show(next, series, libraryNow(next));
  }, [show]);

  const swap = useCallback((next: Route, series: SeriesAt | null) => {
    swapFor(next, series);
    show(next, series, libraryNow(next));
  }, [show]);

  const goBack = useCallback((to: Route, series: SeriesAt | null) => {
    if (!keptNow().inApp) {
      swap(to, series);
      return;
    }
    let under: LibraryPlace | null = null;
    if (to.name === 'library') under = to;
    show(to, series, under);
    window.history.back();
  }, [show, swap]);

  const openTab = useCallback((tab: Tab, tag?: string) => {
    const next: LibraryPlace = { name: 'library', tab };
    if (tag) next.tag = tag;
    const at = routeNow();
    if (at.name !== 'library') {
      keepHere({ library: next });
      setLibrary(next);
      return;
    }
    if (!sameRoute(at, next)) goTo(next, null);
  }, [goTo]);

  return { route, library, sheet, goTo, goBack, swap, openTab };
}
