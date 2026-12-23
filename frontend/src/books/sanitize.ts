import DOMPurify from 'dompurify';

/** The book's own pictures: taken out of its file, or written into its page. */
const OWN_PICTURE = /^(?:blob:|data:image\/)/i;
/** A picture kept on a web site, by its address there. */
export const WEB_PICTURE = /^(?:https?:)?\/\//i;
/** What a reader can tap to: a web page, or a letter to write. */
const WEB_LINK = /^(?:https?:\/\/|mailto:)/i;
/** Where a link goes inside the book, as epub.ts writes it: a section, and maybe a place in it. */
const PLACE_IN_BOOK = /^\d+(?:#.*)?$/;
/** An id epub.ts gave: its section first, so no id of a book's is one of the app's. */
const ID_IN_BOOK = /^s\d+-/;
/** A colour that names a file somewhere, or hides one behind an escape. */
const COLOUR_ELSEWHERE = /[\\:/]/;

/** Attributes the page fetches from as it's drawn. */
const FETCHED = new Set(['src', 'href', 'xlink:href', 'poster', 'background']);

const isPicture = (el: Element) => el.localName === 'img' || el.localName === 'image';
const isLink = (el: Element) => el.localName === 'a' || el.localName === 'area';

/** Whether a book may keep this attribute. Only pictures are fetched from other sites, and nothing is one of the app's. */
function mayKeep(el: Element, name: string, value: string): boolean {
  if (name === 'id') return ID_IN_BOOK.test(value);
  if (name === 'data-href') return PLACE_IN_BOOK.test(value);
  if (name === 'fill' || name === 'stroke') return !COLOUR_ELSEWHERE.test(value);
  if (!FETCHED.has(name)) return true;
  if (isLink(el)) return WEB_LINK.test(value);
  if (isPicture(el) && WEB_PICTURE.test(value)) return true;
  return OWN_PICTURE.test(value);
}

DOMPurify.addHook('uponSanitizeAttribute', (el, attr) => {
  if (mayKeep(el, attr.attrName, attr.attrValue)) return;
  // A link that can't leave the book stays one, going nowhere by itself: FlowView reads its data-href.
  if (isLink(el) && attr.attrName === 'href') attr.attrValue = '#';
  else attr.keepAttr = false;
});

// A web link opens in a tab of its own.
DOMPurify.addHook('afterSanitizeAttributes', (el) => {
  if (!isLink(el)) return;
  const href = el.getAttribute('href') ?? el.getAttribute('xlink:href') ?? '';
  if (WEB_LINK.test(href)) {
    el.setAttribute('target', '_blank');
    el.setAttribute('rel', 'noopener noreferrer');
  } else {
    el.removeAttribute('target');
  }
});

/**
 * Book HTML comes from files people upload, so it is always sanitised. Publisher styling is
 * set aside so every book gets Breader's typography. A picture it keeps on a web site is fetched
 * from there, and nothing else is. It has none of the app's classes, so it can't look like a part
 * of the app.
 */
export function sanitize(html: string): string {
  return DOMPurify.sanitize(html, {
    FORBID_TAGS: ['style', 'link', 'script', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'meta', 'base', 'font', 'dialog'],
    FORBID_ATTR: [
      'style', 'class', 'align', 'bgcolor', 'color', 'width', 'height', 'srcset', 'for',
      // A drawing's: each may name a file elsewhere, or paint outside its own box.
      'filter', 'mask', 'clip-path', 'marker-start', 'marker-mid', 'marker-end', 'overflow',
    ],
    ALLOW_DATA_ATTR: false,
    ADD_ATTR: ['target', 'data-href', 'data-reading'],
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|blob):|#|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
  });
}
