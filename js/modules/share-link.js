/**
 * GigList - Show share links
 * Single place that builds the public URL for sharing a show.
 *
 * When SHARE_BASE is set, links go via the Cloudflare share Worker
 * (giglist-share, kept in the gitignored workers/ folder), which serves show-specific Open Graph tags to link-preview
 * crawlers (WhatsApp, iMessage, Slack…) and redirects people to show.html.
 * When it's empty, links point straight at show.html (generic preview).
 */

// Cloudflare Worker (giglist-share). Set to '' to fall back to direct show.html links.
export const SHARE_BASE = 'https://giglist-share.richard-lipscombe.workers.dev';

const APP_BASE = 'https://slobulike.github.io/GigList/';

/** Pretty, cosmetic slug — not used for lookup. */
export function showSlug(band, venue) {
    return `${band || 'Gig'}-${venue || 'Venue'}`
        .toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
}

/**
 * @param {string} encodedKey - base64 journal key (the `k` param)
 * @param {string} [slug]     - cosmetic `s` param
 */
export function buildShareUrl(encodedKey, slug) {
    const url = new URL(SHARE_BASE ? `${SHARE_BASE}/` : `${APP_BASE}show.html`);
    url.searchParams.set('k', encodedKey);
    if (slug) url.searchParams.set('s', slug);
    return url.toString();
}

/**
 * Shared share action for every "Share" button (gig modal, show.html).
 * Opens the native share sheet where available, otherwise copies the link.
 * A cancelled share sheet is not an error.
 *
 * @param {{title: string, text: string, url: string}} data
 * @param {() => void} [onCopied] - called after the clipboard fallback succeeds
 *                                  (use it to show a "Link copied" toast)
 */
export async function shareShow({ title, text, url }, onCopied) {
    try {
        if (navigator.share) {
            await navigator.share({ title, text, url });
        } else {
            await navigator.clipboard.writeText(url);
            onCopied?.();
        }
    } catch (err) {
        if (err.name !== 'AbortError') console.error('Share failed:', err);
    }
}