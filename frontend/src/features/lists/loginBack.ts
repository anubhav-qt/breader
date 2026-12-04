import type { Tracker } from '@breader/shared/manga';
import { BACK, type Back } from './loginKeys';

/*
 * /anilist and /mal: where AniList's or MyAnimeList's login sends the reader back, with its code
 * (or an error) and the state it was asked with. Kept in this tab for the app to finish
 * (ConnectSync.tsx), then the app opens, the code gone from the address.
 */

let tracker: Tracker = 'anilist';
if (location.pathname.startsWith('/mal')) tracker = 'mal';
const q = new URLSearchParams(location.search);
const back: Back = { tracker, code: q.get('code'), state: q.get('state') };
sessionStorage.setItem(BACK, JSON.stringify(back));
location.replace('/');
