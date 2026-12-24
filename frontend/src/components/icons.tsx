import type { SVGProps } from 'react';

type P = SVGProps<SVGSVGElement>;
const base = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const;

export const IconBack = (p: P) => (<svg {...base} {...p}><path d="M14.5 5.5 8 12l6.5 6.5" /></svg>);
export const IconList = (p: P) => (
  <svg {...base} {...p}><path d="M9 6.5h10.5M9 12h10.5M9 17.5h10.5" /><g fill="currentColor" stroke="none"><circle cx="4.8" cy="6.5" r="1.4" /><circle cx="4.8" cy="12" r="1.4" /><circle cx="4.8" cy="17.5" r="1.4" /></g></svg>
);
export const IconChat = (p: P) => (<svg {...base} strokeWidth={1.9} {...p}><path d="M5 5.5h14a1.5 1.5 0 0 1 1.5 1.5v8.5A1.5 1.5 0 0 1 19 17h-8l-4.5 3.5V17H5a1.5 1.5 0 0 1-1.5-1.5V7A1.5 1.5 0 0 1 5 5.5z" /><path d="M8 10h8M8 13h5" /></svg>);
export const IconCamera = (p: P) => (<svg {...base} strokeWidth={1.8} {...p}><path d="M4.5 7.5h2.8L9 5h6l1.7 2.5h2.8A1.5 1.5 0 0 1 21 9v8.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5V9a1.5 1.5 0 0 1 1.5-1.5z" /><circle cx="12" cy="13" r="3.4" /></svg>);
export const IconSidebar = (p: P) => (<svg {...base} strokeWidth={1.9} {...p}><rect x="3.5" y="5" width="17" height="14" rx="3" /><path d="M9.5 5v14" /></svg>);
export const IconSpeaker = (p: P) => (<svg {...base} strokeWidth={1.9} {...p}><path d="M4.5 9.5h3l4.5-4v13l-4.5-4h-3z" /><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" /></svg>);
export const IconUpload = (p: P) => (<svg {...base} strokeWidth={1.9} {...p}><path d="M12 15V4.5M7.5 9 12 4.5 16.5 9" /><path d="M4.5 14.5v3a2.5 2.5 0 0 0 2.5 2.5h10a2.5 2.5 0 0 0 2.5-2.5v-3" /></svg>);
export const IconDownload = (p: P) => (<svg {...base} strokeWidth={1.9} {...p}><path d="M12 4.5V15M7.5 10.5 12 15l4.5-4.5" /><path d="M4.5 14.5v3a2.5 2.5 0 0 0 2.5 2.5h10a2.5 2.5 0 0 0 2.5-2.5v-3" /></svg>);
export const IconPaste = (p: P) => (<svg {...base} strokeWidth={1.9} {...p}><rect x="5" y="5" width="14" height="16" rx="2.5" /><rect x="9" y="3" width="6" height="4" rx="1.2" /><path d="M8.5 12h7M8.5 16h4.5" /></svg>);
export const IconKey = (p: P) => (<svg {...base} strokeWidth={1.9} {...p}><circle cx="8" cy="14" r="4.5" /><path d="m11.3 10.8 8.2-8.2M16.5 5.5l2.5 2.5M14 8l2 2" /></svg>);
/** Two chain links: linked to another site. */
export const IconLink = (p: P) => (<svg {...base} strokeWidth={1.9} {...p}><path d="M10 13.5a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7l-1.6 1.6" /><path d="M14 10.5a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7l1.6-1.6" /></svg>);
/**
 * A chain in two halves, for a site to connect: apart and broken (`ic-chain-*` drawn apart,
 * features/lists/lists.css), or joined when a parent says so.
 */
export const IconChain = (p: P) => (
  <svg {...base} strokeWidth={1.9} {...p}>
    <path className="ic-chain-a" d="M10 13.5a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7l-1.6 1.6" />
    <path className="ic-chain-b" d="M14 10.5a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7l1.6-1.6" />
    <path className="ic-chain-cut" d="M8 2.5v2.5M2.5 8H5M16 19v2.5M19 16h2.5" />
  </svg>
);
/** A keyboard: its keys. */
export const IconKeyboard = (p: P) => (<svg {...base} strokeWidth={1.9} {...p}><rect x="2.5" y="6" width="19" height="12" rx="2.5" /><path d="M6.5 10h.01M10 10h.01M14 10h.01M17.5 10h.01M8 14h8" /></svg>);
/** A thumb up: good. Turned over, a thumb down. */
export const IconThumb = (p: P) => (<svg {...base} strokeWidth={1.9} {...p}><path d="M7.5 10.5v9H5a1.5 1.5 0 0 1-1.5-1.5v-6A1.5 1.5 0 0 1 5 10.5z" /><path d="M7.5 10.5 11 3.5a2.3 2.3 0 0 1 2.5 2.4l-.5 3.6h5.2a2 2 0 0 1 2 2.4l-1.3 6a2 2 0 0 1-2 1.6H7.5" /></svg>);
/** A page cut into panels: what's beside it is on the page whole. */
export const IconPagePanels = (p: P) => (<svg {...base} strokeWidth={1.9} {...p}><rect x="5" y="3.5" width="14" height="17" rx="2" /><path d="M5 10.5h14M12 10.5v10" /></svg>);
/** A bare page: one the panel model found no panels on. */
export const IconPage = (p: P) => (<svg {...base} strokeWidth={1.9} {...p}><path d="M7 3.5h7l4 4v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2z" /><path d="M14 3.5v4h4" /></svg>);
export const IconClose = (p: P) => (<svg {...base} {...p}><path d="M6 6l12 12M18 6 6 18" /></svg>);
export const IconCheck = (p: P) => (<svg {...base} strokeWidth={2.4} {...p}><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>);
export const IconDash = (p: P) => (<svg {...base} strokeWidth={2.4} {...p}><path d="M6.5 12h11" /></svg>);
export const IconPlus = (p: P) => (<svg {...base} strokeWidth={2.3} {...p}><path d="M12 5v14M5 12h14" /></svg>);
export const IconLock = (p: P) => (<svg {...base} strokeWidth={1.9} {...p}><rect x="5" y="10.5" width="14" height="10" rx="2.5" /><path d="M8.2 10.5V8a3.8 3.8 0 0 1 7.6 0v2.5" /></svg>);
export const IconPeople = (p: P) => (<svg {...base} strokeWidth={1.9} {...p}><circle cx="9" cy="8.5" r="3.3" /><path d="M3.5 19.5c.6-3.3 2.8-5 5.5-5s4.9 1.7 5.5 5" /><circle cx="16.8" cy="9.3" r="2.6" /><path d="M16.5 14.4c2.2.1 3.7 1.6 4.1 4.3" /></svg>);
export const IconRetry = (p: P) => (<svg {...base} strokeWidth={1.9} {...p}><path d="M19 12a7 7 0 1 1-2.05-4.95" /><path d="M19 4.5V8h-3.5" /></svg>);
export const IconTrash = (p: P) => (
  <svg {...base} strokeWidth={1.9} {...p}><path d="M4.5 7h15M9.5 7V5.3c0-.7.6-1.3 1.3-1.3h2.4c.7 0 1.3.6 1.3 1.3V7" /><path d="m6.5 7 .8 11.2a2 2 0 0 0 2 1.8h5.4a2 2 0 0 0 2-1.8L17.5 7M10 11v5M14 11v5" /></svg>
);
export const IconChevron = (p: P) => (<svg {...base} {...p}><path d="m9.5 5.5 6.5 6.5-6.5 6.5" /></svg>);
export const IconPencil = (p: P) => (<svg {...base} strokeWidth={1.9} {...p}><path d="M14.5 5.5l4 4L9 19H5v-4z" /><path d="m12.5 7.5 4 4" /></svg>);
export const IconCaret = (p: P) => (<svg {...base} strokeWidth={2.2} {...p}><path d="m7 10 5 5 5-5" /></svg>);
/** An arrow up and one down: an order, turned round. */
export const IconOrder = (p: P) => (<svg {...base} strokeWidth={1.9} {...p}><path d="M8 19V5M4.5 8.5 8 5l3.5 3.5" /><path d="M16 5v14M12.5 15.5 16 19l3.5-3.5" /></svg>);
/** A book with a plus: into the reader's own library. */
export const IconAddBook = (p: P) => (<svg {...base} strokeWidth={1.9} {...p}><path d="M5 18.5V6a2 2 0 0 1 2-2h10v11" /><path d="M5 18.5A1.5 1.5 0 0 0 6.5 20H12" /><path d="M5 18.5A1.5 1.5 0 0 1 6.5 17H12" /><path d="M18 15v6M15 18h6" /></svg>);
export const IconMore = (p: P) => (
  <svg {...base} {...p}><g fill="currentColor" stroke="none"><circle cx="6" cy="12" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="18" cy="12" r="1.7" /></g></svg>
);
export const IconStar = (p: P) => (
  <svg {...base} strokeWidth={1.8} {...p}><path d="m12 3.8 2.5 5.1 5.6.8-4 3.9.9 5.6-5-2.6-5 2.6.9-5.6-4-3.9 5.6-.8Z" /></svg>
);
export const IconGlobe = (p: P) => (<svg {...base} strokeWidth={2} {...p}><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z" /></svg>);
export const IconSearch = (p: P) => (<svg {...base} strokeWidth={2.1} {...p}><circle cx="10.5" cy="10.5" r="6" /><path d="m15 15 5 5" /></svg>);
export const IconEye = (p: P) => (<svg {...base} strokeWidth={1.9} {...p}><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="3" /></svg>);
export const IconSettings = (p: P) => (<svg {...base} strokeWidth={1.8} {...p}><path d="M9.96 4.89L10.33 2.55A9.6 9.6 0 0 1 13.67 2.55L14.04 4.89A7.4 7.4 0 0 1 15.59 5.53L17.51 4.14A9.6 9.6 0 0 1 19.86 6.49L18.47 8.41A7.4 7.4 0 0 1 19.11 9.96L21.45 10.33A9.6 9.6 0 0 1 21.45 13.67L19.11 14.04A7.4 7.4 0 0 1 18.47 15.59L19.86 17.51A9.6 9.6 0 0 1 17.51 19.86L15.59 18.47A7.4 7.4 0 0 1 14.04 19.11L13.67 21.45A9.6 9.6 0 0 1 10.33 21.45L9.96 19.11A7.4 7.4 0 0 1 8.41 18.47L6.49 19.86A9.6 9.6 0 0 1 4.14 17.51L5.53 15.59A7.4 7.4 0 0 1 4.89 14.04L2.55 13.67A9.6 9.6 0 0 1 2.55 10.33L4.89 9.96A7.4 7.4 0 0 1 5.53 8.41L4.14 6.49A9.6 9.6 0 0 1 6.49 4.14L8.41 5.53A7.4 7.4 0 0 1 9.96 4.89Z" /><circle cx="12" cy="12" r="3" /></svg>);
/** A ticked circle, like the corner a card shows while picking: Select. */
export const IconSelect = (p: P) => (<svg {...base} strokeWidth={1.8} {...p}><circle cx="12" cy="12" r="8.75" /><path d="m8.4 12.3 2.5 2.5 4.8-5.1" /></svg>);
export const IconOut = (p: P) => (<svg {...base} strokeWidth={2} {...p}><path d="M9 6H6.5A2.5 2.5 0 0 0 4 8.5v9A2.5 2.5 0 0 0 6.5 20h9a2.5 2.5 0 0 0 2.5-2.5V15" /><path d="M13 4h7v7M20 4l-9 9" /></svg>);
/** Three sliders: where a list's sources are picked. */
export const IconSliders = (p: P) => (<svg {...base} strokeWidth={2.1} {...p}><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12" /><circle cx="16" cy="6" r="2" /><circle cx="10" cy="12" r="2" /><circle cx="18" cy="18" r="2" /></svg>);
