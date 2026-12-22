import { describe, expect, it, vi } from 'vitest';
import { isOfferedTracker, trackerAskKey, type SyncTracker } from '@breader/shared/trackers';
import { OfflineError } from '../../lib/api';

// The app's server picking needs a browser; only its offline error is used here.
vi.mock('../../lib/api', () => ({ OfflineError: class OfflineError extends Error {} }));
import { askedOf, endRoom, endWords, failedWords, MOST_ASKED, nameError, siteButton, workingLinks } from './words';

describe('a user name as it’s typed', () => {
  it('says nothing while it’s empty, fine, or only one letter so far', () => {
    expect(nameError('')).toBeNull();
    expect(nameError('   ')).toBeNull();
    expect(nameError('a')).toBeNull();
    expect(nameError('Reader_1')).toBeNull();
    expect(nameError('  some-one  ')).toBeNull();
    expect(nameError('a'.repeat(20))).toBeNull();
  });

  it('says what’s wrong with odd letters, spaces inside, or one too long', () => {
    expect(nameError('@')).toBe('A user name has only letters, numbers, _ and -.');
    expect(nameError('two words')).toBe('A user name has only letters, numbers, _ and -.');
    expect(nameError('anilist.co/user/x')).toBe('A user name has only letters, numbers, _ and -.');
    expect(nameError('ünïcode')).toBe('A user name has only letters, numbers, _ and -.');
    expect(nameError('a'.repeat(21))).toBe('Too long for a user name.');
  });
});

describe('what an import says at its end', () => {
  it('says nothing when every series went in surely', () => {
    expect(endWords(0, 0)).toBeNull();
  });

  it('counts those to check and those not found', () => {
    expect(endWords(3, 0)).toBe('3 to check');
    expect(endWords(0, 2)).toBe('2 not found');
    expect(endWords(3, 2)).toBe('3 to check · 2 not found');
  });
});

describe('the room the end words keep', () => {
  it('is the same words with each count at 3 digits', () => {
    expect(endRoom(1, 0)).toBe('999 to check');
    expect(endRoom(0, 7)).toBe('999 not found');
    expect(endRoom(12, 3)).toBe('999 to check · 999 not found');
  });

  it('is none when there is nothing to say', () => {
    expect(endRoom(0, 0)).toBeUndefined();
  });
});

const link = (broken: boolean, tracker: SyncTracker = 'anilist') => ({ tracker, user: 'reader', broken });

describe('the links the switches are for', () => {
  const both = { anilist: 'a-client', mal: 'm-client', mangabaka: 'b-client' };

  it('are the working ones', () => {
    const answer = { links: [link(true), link(false, 'mal'), link(false, 'mangabaka')], clients: both, asked: false, requested: [] };
    expect(workingLinks(answer).map((l) => l.tracker)).toEqual(['mal', 'mangabaka']);
  });

  it('are none on a server that can’t connect to their site, so Import list is alone', () => {
    const answer = { links: [link(false, 'mal')], clients: { anilist: 'a-client', mal: null, mangabaka: null }, asked: false, requested: [] };
    expect(workingLinks(answer)).toEqual([]);
    expect(workingLinks(null)).toEqual([]);
  });
});

describe('a site’s button in Connect Trackers', () => {
  it('names the site and what pressing it does', () => {
    expect(siteButton('anilist', undefined, null)).toEqual({ label: 'Connect AniList', joined: false });
    expect(siteButton('mal', link(false, 'mal'), null)).toEqual({ label: 'Disconnect MyAnimeList', joined: true });
    expect(siteButton('mangabaka', undefined, null)).toEqual({ label: 'Connect MangaBaka', joined: false });
  });

  it('shows a link the site took back as unlinked, and pressing it drops the link', () => {
    expect(siteButton('anilist', link(true), null)).toEqual({ label: 'Disconnect AniList', joined: false });
  });

  it('says what it’s doing while it does it, on its own site only', () => {
    expect(siteButton('anilist', undefined, { tracker: 'anilist', act: 'connect' }).label).toBe('Connecting AniList…');
    expect(siteButton('mal', link(false, 'mal'), { tracker: 'mal', act: 'drop' }).label).toBe('Disconnecting MyAnimeList…');
    expect(siteButton('mal', undefined, { tracker: 'anilist', act: 'connect' }).label).toBe('Connect MyAnimeList');
  });
});

describe('what Not it looks for', () => {
  it('is the list’s title, trimmed', () => {
    expect(askedOf('  Yuuna  ')).toBe('Yuuna');
  });

  it('is never longer than a search takes', () => {
    const long = 'x'.repeat(5000);
    expect(askedOf(long)).toHaveLength(MOST_ASKED);
    expect(askedOf(`${'x'.repeat(MOST_ASKED - 1)}😀`)).toBe('x'.repeat(MOST_ASKED - 1));
    expect(MOST_ASKED).toBe(200);
  });
});

describe('a tracker typed in Request a Tracker', () => {
  it('knows the ones offered already, however they’re typed', () => {
    expect(isOfferedTracker('AniList')).toBe(true);
    expect(isOfferedTracker('  manga   BAKA ')).toBe(true);
    expect(isOfferedTracker('My Anime List')).toBe(true);
    expect(isOfferedTracker('MAL')).toBe(true);
  });

  it('lets any other name through', () => {
    expect(isOfferedTracker('Kitsu')).toBe(false);
    expect(isOfferedTracker('')).toBe(false);
    expect(isOfferedTracker('AniList 2')).toBe(false);
  });

  it('keeps one ask for the same name in any case or spacing', () => {
    expect(trackerAskKey('  Manga  Updates ')).toBe(trackerAskKey('manga updates'));
  });
});

describe('what Connect Trackers says when something fails', () => {
  it('never promises an offline ask or login syncs later', () => {
    expect(failedWords(new OfflineError())).toBe('Breader can’t be reached right now. Try again.');
  });

  it('says the server’s own words, else a plain try again', () => {
    expect(failedWords(new Error('That one is here already.'))).toBe('That one is here already.');
    expect(failedWords('odd')).toBe('That didn’t work. Try again.');
  });
});
