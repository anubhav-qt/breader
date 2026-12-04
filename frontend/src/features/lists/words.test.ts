import { describe, expect, it } from 'vitest';
import type { Tracker } from '@breader/shared/manga';
import { askedOf, endRoom, endWords, MOST_ASKED, nameError, siteButton, workingLinks } from './words';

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

const link = (broken: boolean, tracker: Tracker = 'anilist') => ({ tracker, user: 'reader', broken });

describe('the links the switches are for', () => {
  const both = { anilist: 'a-client', mal: 'm-client' };

  it('are the working ones', () => {
    const answer = { links: [link(true), link(false, 'mal')], clients: both, asked: false };
    expect(workingLinks(answer).map((l) => l.tracker)).toEqual(['mal']);
  });

  it('are none on a server that can’t connect to their site, so Import list is alone', () => {
    const answer = { links: [link(false, 'mal')], clients: { anilist: 'a-client', mal: null }, asked: false };
    expect(workingLinks(answer)).toEqual([]);
    expect(workingLinks(null)).toEqual([]);
  });
});

describe('a site’s button in AniList and MAL', () => {
  it('names the site and what pressing it does', () => {
    expect(siteButton('anilist', undefined, null)).toEqual({ label: 'Connect AniList', joined: false });
    expect(siteButton('mal', link(false, 'mal'), null)).toEqual({ label: 'Disconnect MyAnimeList', joined: true });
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
    expect(MOST_ASKED).toBe(200);
  });
});
