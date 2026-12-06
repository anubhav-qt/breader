import type { SyncTracker } from '@breader/shared/trackers';
import { BACK, type Back } from './loginKeys';

/*
 * /anilist, /mal and /mangabaka: where AniList's, MyAnimeList's or MangaBaka's login sends the
 * reader back, with its code (or an error) and the state it was asked with. Kept in this tab for
 * the app to finish (ConnectSync.tsx), then the app opens, the code gone from the address.
 */

let tracker: SyncTracker = 'anilist';
if (location.pathname.startsWith('/mal')) tracker = 'mal';
if (location.pathname.startsWith('/mangabaka')) tracker = 'mangabaka';
const q = new URLSearchParams(location.search);
const back: Back = { tracker, code: q.get('code'), state: q.get('state') };
sessionStorage.setItem(BACK, JSON.stringify(back));
location.replace('/');
