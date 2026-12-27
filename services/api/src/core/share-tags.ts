/**
 * What a link to the site looks like in a message: the title and Open Graph tags of its pages. One
 * renderer for the pages the deployment writes (infra/lib/site.ts: the sign-in page and /invite) and for
 * the pages the API answers for share links (core/shares.ts), so that a share link whose preview is over
 * says exactly what the site's own address says. Pure, and with no dependencies: infra imports it.
 */

/** Where the site's card is served (scripts/share-card.ts writes web/dist/share-card.png; dist/ is uploaded as it is). */
export const SHARE_CARD_PATH = 'dist/share-card.png';
/** The size of every preview picture: the site's cards (scripts/share-card.ts) and a share link's (core/images.ts `previewImage`). */
export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 630;
export const SHARE_DESCRIPTION =
  'A private family record: the family tree, stories, photographs and the places they lived. Relatives join by invitation.';

export const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export interface HeadTags {
  pageTitle: string;
  siteTitle: string;
  description: string;
  url: string;
  /** The full address of a picture of CARD_WIDTH×CARD_HEIGHT. Null: no picture tags (a build without the card). */
  image: string | null;
  imageAlt: string;
}

/** `<title>` and the preview tags, one to a line. Every value is escaped here. */
export function headTags(opts: HeadTags): string {
  const t = escapeHtml(opts.pageTitle);
  const d = escapeHtml(opts.description);
  const meta = (attr: string, k: string, v: string): string => `<meta ${attr}="${k}" content="${v}">`;
  const tags = [
    `<title>${t}</title>`,
    meta('name', 'description', d),
    meta('property', 'og:type', 'website'),
    meta('property', 'og:site_name', escapeHtml(opts.siteTitle)),
    meta('property', 'og:title', t),
    meta('property', 'og:description', d),
    meta('property', 'og:url', escapeHtml(opts.url)),
  ];
  if (opts.image) {
    const img = escapeHtml(opts.image);
    tags.push(
      meta('property', 'og:image', img),
      meta('property', 'og:image:width', String(CARD_WIDTH)),
      meta('property', 'og:image:height', String(CARD_HEIGHT)),
      meta('property', 'og:image:alt', escapeHtml(opts.imageAlt)),
      meta('name', 'twitter:card', 'summary_large_image'),
      meta('name', 'twitter:title', t),
      meta('name', 'twitter:description', d),
      meta('name', 'twitter:image', img),
    );
  } else {
    tags.push(meta('name', 'twitter:card', 'summary'), meta('name', 'twitter:title', t), meta('name', 'twitter:description', d));
  }
  return tags.join('\n');
}

export interface SiteCard {
  title: string;
  origin: string;
  /** Whether the deployment has the card (CI has none). */
  withImage: boolean;
  /** The deployment's own line about itself, when it gives one. */
  tagline?: string;
}

/** The site's own title, description, address and card: what every address says that has nothing of its own to say. */
export function siteTags(opts: SiteCard): HeadTags {
  const description = opts.tagline && opts.tagline.trim() ? `${opts.tagline.trim().replace(/\.$/, '')}. Relatives join by invitation.` : SHARE_DESCRIPTION;
  return { pageTitle: opts.title, siteTitle: opts.title, description, url: opts.origin + '/', image: opts.withImage ? `${opts.origin}/${SHARE_CARD_PATH}` : null, imageAlt: opts.title };
}

/** The policy of the pages under /s/: they hold nothing but their tags, a refresh and a link. CloudFront sends the same (infra/lib/site.ts). */
export const SHARE_PAGE_CSP = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
