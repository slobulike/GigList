/**
 * GigList - Utilities Module
 */

/**
 * Cleans artist names to match filenames produced by the Python script.
 * e.g. "Frank Turner" -> "frank_turner", "AC/DC" -> "ac_dc"
 */
export const cleanNameForFile = (name) => {
    if (!name) return 'default';
    return name.toLowerCase()
               .replace(/\s+/g, '_')
               .replace(/'/g, '')
               .replace(/\//g, '_');
};

/**
 * Parses DD/MM/YYYY strings into JS Date objects.
 * Returns null for missing or "nan" values.
 * Falls back to native Date parsing for ISO-format strings (YYYY-MM-DD).
 */
export const parseDate = (dateStr) => {
    if (!dateStr || dateStr === "nan") return null;
    const parts = dateStr.split('/');
    if (parts.length !== 3) return new Date(dateStr);
    return new Date(parts[2], parts[1] - 1, parts[0]);
};

/**
 * Formats a date string for display, e.g. "5 Mar 2024"
 */
export const formatDate = (dateStr) => {
    const d = parseDate(dateStr);
    if (!d || isNaN(d)) return "Date TBC";
    return d.toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric'
    });
};

/**
 * Converts an artist name to an underscore slug for asset filenames.
 * e.g. "Frank Turner" -> "frank_turner"
 */
export const slugifyArtist = (text) => {
    return text.toString().toLowerCase()
        .replace(/\s+/g, '_')
        .replace(/[^\w]+/g, '')
        .replace(/__+/g, '_')
        .replace(/^_|_$/g, '');
};

/**
 * Converts a venue name to a hyphen slug for asset filenames.
 * e.g. "O2 Academy Leeds" -> "o2-academy-leeds"
 */
export const slugify = (text) => {
    return text.toString().toLowerCase()
        .replace(/\s+/g, '-')
        .replace(/[^\w-]+/g, '')
        .replace(/--+/g, '-')
        .replace(/^-+|-+$/g, '');
};

/**
 * Escapes HTML special characters so untrusted strings (item titles,
 * usernames, band names, anything that came from a user, not just "the
 * current user") can be safely interpolated into innerHTML template text.
 *
 * This is the ONE canonical HTML escaper for the app — collection.js,
 * collection-editor.js, and onboarding.js each used to define their own
 * local `_esc()`, and two of the three only escaped quote characters
 * (fine for JS-string-literal contexts, not safe for HTML text/attributes).
 * Import this instead of writing a new one.
 *
 * NOT sufficient by itself inside inline event-handler attributes like
 * onclick="fn('${...}')" — that's a JS string literal nested inside an
 * HTML attribute, and needs escaping for both layers. Prefer the
 * data-attribute + delegated-listener pattern (see collection.js) over
 * inline onclick handlers so this doesn't come up.
 */
export const escapeHtml = (val) => {
    if (val == null) return '';
    return String(val)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
};

/**
 * Returns the URL as an absolute string if it's http(s) or blob: (relative
 * URLs are resolved against the current page), or '' for anything else —
 * most importantly `javascript:` and `data:` URLs, which run code or load
 * arbitrary content when used in href/src. blob: is allowed because only
 * this page's own scripts can create one (e.g. local photo previews).
 *
 * Use for every href/src built from data (avatar_url, review_url,
 * setlist_url, photo links, anything a user or an external API supplied),
 * and still escape the result for the attribute:
 *     `<a href="${escapeHtml(safeUrl(row.review_url))}">`
 * Callers should skip rendering the link/image when this returns ''.
 */
export const safeUrl = (val) => {
    if (val == null || val === '') return '';
    try {
        const u = new URL(String(val).trim(), window.location.href);
        return ['https:', 'http:', 'blob:'].includes(u.protocol) ? u.href : '';
    } catch {
        return '';
    }
};

/**
 * Normalizes an artist name for case/whitespace-insensitive comparison.
 */
export const normalizeArtist = (s) => (s || '').toLowerCase().trim().replace(/\s+/g, ' ');

/**
 * True if a journal row is a festival show. Accepts either the raw
 * Supabase boolean (`row.festival`) or the CSV/export-style 'Y'/'N' string
 * (`row['Festival?']`).
 */
export const isFestivalRow = (row) => {
    const raw = row?.['Festival?'] ?? row?.festival;
    return typeof raw === 'boolean' ? raw : (raw || '').toString().trim().toUpperCase().startsWith('Y');
};

// ─── ACT LISTS (notable_support / festival_lineups) ──────────────────────────
// Both columns hold several artists in ONE text field. The editor writes them
// as "A / B / C" (spaces around the slash), but older/imported rows may use
// bare slashes, pipes or semicolons. Commas are NOT separators: old comma
// splits were cleaned up to "/" (Oct 2026), so a comma is part of a name
// ("Black Country, New Road"). Everything that reads these
// fields should go through parseActList() rather than splitting by hand —
// that's what stops "A / B / C" being counted as a single band.

// Real act names that contain the delimiter characters. Anything that appears
// in the artists table is protected too (pass it via the `known` option).
const PROTECTED_ACT_NAMES = new Set([
    'ac/dc',
    'earth, wind & fire',
    'tyler, the creator',
    'crosby, stills & nash',
    'crosby, stills, nash & young',
    'blood, sweat & tears',
    'emerson, lake & palmer',
].map(normalizeArtist));

export const ACT_SEPARATOR = ' / ';

/**
 * Splits a stored act list into clean, de-duplicated artist names.
 *
 * Always splits on: | ; newline, and a slash with whitespace on either side.
 * Then, for each piece that isn't a known name, also splits a bare slash
 * ("A/B") and — only if `splitCommas` is true — commas.
 *
 * @param raw          the stored string
 * @param opts.known   Set of normalizeArtist()'d names that must never be split
 * @param opts.splitCommas  default false: stored data uses "/" only, so a
 *                     comma is part of a name, not a separator
 */
export const parseActList = (raw, { known = null, splitCommas = false } = {}) => {
    if (raw == null) return [];
    const text = String(raw).trim();
    if (!text || text.toLowerCase() === 'nan') return [];

    const isProtected = (s) => {
        const n = normalizeArtist(s);
        return PROTECTED_ACT_NAMES.has(n) || (known ? known.has(n) : false);
    };

    const out = [];
    const seen = new Set();
    const push = (s) => {
        const name = (s || '').trim();
        const key = normalizeArtist(name);
        if (!name || key === 'nan' || seen.has(key)) return;
        seen.add(key);
        out.push(name);
    };

    if (isProtected(text)) { push(text); return out; }

    for (const chunk of text.split(/\s*[|;\n]\s*|\s+\/\s*|\s*\/\s+/)) {
        if (isProtected(chunk)) { push(chunk); continue; }
        // A comma straight before a digit is a number ("10,000 Maniacs"), not a separator
        chunk.split(splitCommas ? /\s*(?:\/|,(?!\d))\s*/ : /\s*\/\s*/).forEach(push);
    }
    return out;
};

/** Joins acts into the canonical stored form: "A / B / C". */
export const joinActList = (acts) => (acts || []).map(a => (a || '').trim()).filter(Boolean).join(ACT_SEPARATOR);

/**
 * Looks at ONE typed artist name and says whether it probably contains
 * several acts. Returns null when it looks fine (or is a protected/known
 * name — "AC/DC" never warns), otherwise { level, parts }:
 *   level 'error' — unambiguous separator ( " / ", |, ; ) — almost certainly a mistake
 *   level 'warn'  — ambiguous ( A/B, comma, &, and, +, w/, with, feat. ) — could be a real name
 */
export const detectMultipleActs = (name, known = null) => {
    const text = (name || '').trim();
    if (!text) return null;
    const n = normalizeArtist(text);
    if (PROTECTED_ACT_NAMES.has(n) || (known && known.has(n))) return null;

    if (/\s\/|\/\s|[|;\n]/.test(text)) {
        const parts = parseActList(text, { known });
        if (parts.length > 1) return { level: 'error', parts };
    }

    if (/[\/,]|\s&\s|\s\+\s|\sand\s|\sw\/\s|\swith\s|\sfeat\.?\s|\sft\.?\s/i.test(text)) {
        const parts = text
            .split(/\s*(?:[\/,&+]|\band\b|\bw\/|\bwith\b|\bfeat\.?(?=\s)|\bft\.?(?=\s))\s*/i)
            .map(s => s.trim())
            .filter(Boolean);
        const unique = [...new Map(parts.map(p => [normalizeArtist(p), p])).values()];
        if (unique.length > 1) return { level: 'warn', parts: unique };
    }
    return null;
};

/**
 * The set of artists a festival row's own attendee logged as seeing, from
 * its 'Festival Lineups' field (bands joined with ' / ', see editor.js).
 * Also tolerates '|' as a separator for older/imported rows. Commas are NOT
 * separators here — the editor never writes them as one.
 */
export const getOwnFestivalLineup = (row) => {
    const raw = row?.['Festival Lineups'] || row?.FestivalLineups || '';
    return new Set(parseActList(raw, { splitCommas: false }).map(normalizeArtist));
};

/**
 * Scopes a shared pool of synced performances down to a festival journal
 * row's own lineup. `performanceData` is pooled across every user who
 * logged the same festival Journal Key (see loadPerformances in data.js) —
 * without this, every attendee sees the union of everyone's logged
 * festival bands, not just the ones they personally recorded seeing.
 *
 * Non-festival rows are returned unfiltered (the headline/support acts are
 * the same fact for every attendee, so there's nothing to scope). A
 * festival row with no recorded lineup (e.g. a legacy row) also falls back
 * to unfiltered, rather than silently filtering everything out.
 *
 * @param row    the journal row the performances are being scoped to
 * @param perfs  array of performance-like objects to filter
 * @param getArtist  extracts the artist name from one entry of `perfs`
 */
export const scopeFestivalPerformances = (row, perfs, getArtist = (p) => p.Artist || p.artist) => {
    if (!isFestivalRow(row)) return perfs;
    const ownLineup = getOwnFestivalLineup(row);
    if (ownLineup.size === 0) return perfs;
    return perfs.filter(p => ownLineup.has(normalizeArtist(getArtist(p))));
};

/**
 * Same scoping as scopeFestivalPerformances, but for a Map<normalizedArtist,
 * displayName> (the shape charts.js builds its per-show artist lookups in).
 */
export const scopeFestivalArtistMap = (row, artistMap) => {
    if (!isFestivalRow(row)) return artistMap;
    const ownLineup = getOwnFestivalLineup(row);
    if (ownLineup.size === 0) return artistMap;
    const scoped = new Map();
    artistMap.forEach((display, key) => {
        if (ownLineup.has(key)) scoped.set(key, display);
    });
    return scoped;
};

/**
 * Counts how many times a band appears in a dataset.
 * Note: ui.js filters to past-only before calling this for future carousel cards.
 */
export const getGlobalSeenCount = (bandName, data) => {
    if (!bandName || !data) return 0;
    return data.filter(g => (g.Band || "").toLowerCase() === bandName.toLowerCase()).length;
};

/**
 * Maps a country name, ISO 3166-1 alpha-2 code, or UK home nation
 * ("England" / "Scotland" / "Wales" / "Northern Ireland") to its flag
 * emoji. Home nations use their own literal flag glyphs (England/Scotland/
 * Wales have dedicated Unicode tag-sequence flags; Northern Ireland has no
 * standard flag emoji, so it falls back to the Union Jack) — these can't be
 * derived from a 2-letter code the way ordinary country flags can.
 * Falls back to '' if unrecognised, so callers can skip the flag rather
 * than render a broken glyph.
 */
const HOME_NATION_FLAGS = {
    'england':          '🏴󠁧󠁢󠁥󠁮󠁧󠁿',
    'scotland':         '🏴󠁧󠁢󠁳󠁣󠁴󠁿',
    'wales':            '🏴󠁧󠁢󠁷󠁬󠁳󠁿',
    'northern ireland': '🇬🇧',
};

const COUNTRY_NAME_TO_ISO2 = {
    'united states': 'US', 'usa': 'US', 'united states of america': 'US',
    'united kingdom': 'GB', 'uk': 'GB', 'great britain': 'GB',
    'canada': 'CA',
    'ireland': 'IE', 'republic of ireland': 'IE',
    'france': 'FR', 'germany': 'DE', 'spain': 'ES', 'italy': 'IT',
    'netherlands': 'NL', 'belgium': 'BE', 'australia': 'AU',
    'new zealand': 'NZ', 'japan': 'JP', 'sweden': 'SE', 'norway': 'NO',
    'denmark': 'DK', 'portugal': 'PT', 'switzerland': 'CH', 'austria': 'AT',
    'poland': 'PL', 'czech republic': 'CZ', 'czechia': 'CZ',
    'india': 'IN',
    'mexico': 'MX', 'méxico': 'MX',
    'brazil': 'BR',
    'argentina': 'AR',
    'chile': 'CL',
    'peru': 'PE',
    'colombia': 'CO',
    'finland': 'FI',
    'greece': 'GR',
    'south africa': 'ZA',
    'hungary': 'HU',
    'romania': 'RO',
    'singapore': 'SG',
    'south korea': 'KR',
    'china': 'CN',
};

export const countryToFlag = (country) => {
    if (!country) return '';
    const trimmed = country.trim();
    const homeNation = HOME_NATION_FLAGS[trimmed.toLowerCase()];
    if (homeNation) return homeNation;
    const iso2 = /^[A-Za-z]{2}$/.test(trimmed)
        ? trimmed.toUpperCase()
        : COUNTRY_NAME_TO_ISO2[trimmed.toLowerCase()];
    if (!iso2) return '';
    return String.fromCodePoint(...[...iso2].map(c => 0x1F1E6 + c.charCodeAt(0) - 65));
};

/**
 * Builds the image fallback chain for a gig:
 * 1. Personal scrapbook photo  2. Artist stock photo  3. Unsplash default
 */
export const getGigImage = (gig) => {
    const venueSafe  = gig.OfficialVenue
        ? gig.OfficialVenue.replace(/[^a-z0-9]/gi, '_').toLowerCase()
        : 'unknown';
    const date       = gig.Date || '0000-00-00';
    const artistSafe = cleanNameForFile(gig.Band || gig.Artist);

    const scrapbookPath = `assets/scrapbook/${date}-${venueSafe}.jpg`;
    const stockPath     = `assets/scrapbook/artists/${artistSafe}_stock_photo.jpg`;

    const defaultImages = [
        'https://images.unsplash.com/photo-1470229722913-7c0e2dbbafd3?auto=format&fit=crop&w=800&q=75',
        'https://images.unsplash.com/photo-1459749411177-042180ce673c?auto=format&fit=crop&w=800&q=75',
        'https://images.unsplash.com/photo-1501612780327-45045538702b?auto=format&fit=crop&w=800&q=75'
    ];
    const hash          = (gig.Band || gig.Artist || "").length;
    const fallbackImage = defaultImages[hash % defaultImages.length];

    return { scrapbookPath, stockPath, fallbackImage };
};
