/**
 * GigList Wrapped — a tap-through year-in-review story.
 *
 * Self-contained: injects its own home banner and full-screen overlay.
 * Reads window.journalData (gigs); fetches the year's collection additions
 * itself (collection_items.acquired_date is "YYYY-MM" or "YYYY").
 *
 * Entry points
 *   initWrappedBanner(journalData)  — call from refreshUI(); idempotent
 *   openWrapped(year)               — open the story for any year (also on window)
 *
 * Testing: add ?wrapped=2025 to the URL to force the banner for that year,
 * or run window.openWrapped(2025) in the console.
 */

import { escapeHtml, parseDate, parseActList, normalizeArtist, isFestivalRow, countryToFlag } from './utils.js';
import { supabase } from './supabase.js';
import { getCompanionsForGig, loadPerformances, deriveType } from './data.js';
import { deepSlides, bandPayload, setsFor, yearSlides } from './wrapped-band-share.js';
import { personalFromSnapshot, bandFromSnapshot } from './wrapped-snapshot.js';
import { SHARE_BASE } from './share-link.js';

const MIN_SHOWS  = 5;                 // shows needed in the year to unlock Wrapped
const MIN_FIRST_TIMERS_SLIDE = 3;     // "fresh faces" slide needs at least this many
const BANNER_ID  = 'wrapped-banner';
const OVERLAY_ID = 'wrapped-overlay';
const MONTHS      = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const MONTHS_FULL = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const REDUCED_MOTION = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// ─── SEASON ──────────────────────────────────────────────────────────────────
// Wrapped season runs 1 Dec – 31 Jan. In January it covers the year just ended.
function seasonYear(now = new Date()) {
    const forced = Number(new URLSearchParams(window.location.search).get('wrapped'));
    if (forced) return forced;
    if (now.getMonth() === 11) return now.getFullYear();
    if (now.getMonth() === 0)  return now.getFullYear() - 1;
    return null;
}

const seenKey  = (year) => `giglist_wrapped_seen_${year}`;
const hasSeen  = (year) => { try { return !!localStorage.getItem(seenKey(year)); } catch { return false; } };
const markSeen = (year) => { try { localStorage.setItem(seenKey(year), '1'); } catch { /* storage unavailable */ } };

// ─── IMAGES ──────────────────────────────────────────────────────────────────
// Gig rows carry ArtistImages[] (all known images) and SpotifyImageUrl (current),
// the same fields the gig modal uses. Different slides pick different images
// for the same artist via a stable seed, so the story doesn't repeat itself.
const cleanUrl = (u) => (typeof u === 'string' && /^https?:\/\//i.test(u)) ? u : '';
const hash = (s) => {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
};
const imgList = (g) => {
    const own = (g?.ArtistImages?.length ? g.ArtistImages : [g?.SpotifyImageUrl]).map(cleanUrl).filter(Boolean);
    if (own.length) return own;
    // Festivals have no artist image: borrow photos from the lineup (row.LineupImages = [{ name, url }], built in data.js)
    return (g?.LineupImages || []).map(i => cleanUrl(i?.url)).filter(Boolean);
};
const pickImg = (g, seed) => {
    const l = imgList(g);
    return l.length ? l[hash(`${seed}:${g.Band || ''}`) % l.length] : null;
};

// ─── LEAFLET (same loader/URLs as feed.js and ui.js) ─────────────────────────
let _leafletPromise = null;
function ensureLeaflet() {
    if (window.L) return Promise.resolve();
    if (_leafletPromise) return _leafletPromise;
    _leafletPromise = new Promise((resolve, reject) => {
        const fail = () => reject(new Error('Leaflet failed to load'));
        if (!document.querySelector('link[href*="leaflet.css"]')) {
            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = 'https://unpkg.com/leaflet/dist/leaflet.css';
            document.head.appendChild(link);
        }
        const existing = document.querySelector('script[src*="leaflet"]');
        const script = existing || Object.assign(document.createElement('script'), {
            src: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
        });
        script.addEventListener('load',  () => (window.L ? resolve() : fail()), { once: true });
        script.addEventListener('error', fail, { once: true });
        if (!existing) document.head.appendChild(script);
    }).catch((err) => { _leafletPromise = null; throw err; });
    return _leafletPromise;
}

// ─── DATA ────────────────────────────────────────────────────────────────────
// Accepts DD/MM/YYYY (the app's format) and YYYY-MM-DD (imported / legacy rows)
function parseDateParts(raw) {
    const s = String(raw ?? '').trim();
    let m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (m) return { day: Number(m[1]), month: Number(m[2]), year: Number(m[3]) };
    m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? { day: Number(m[3]), month: Number(m[2]), year: Number(m[1]) } : null;
}
const yearOf = (g) => parseDateParts(g?.Date)?.year || null;
const monthIdx = (g) => (parseDateParts(g?.Date)?.month || 0) - 1;     // 0–11, or -1 if unreadable
const formatDayMonth = (date) => {
    const p = parseDateParts(date);
    return p ? `${p.day} ${MONTHS[p.month - 1] || ''}`.trim() : '';
};
const venueKeyOf = (g) => (window.venueKey ? window.venueKey(g) : g.OfficialVenue) || g.OfficialVenue || '';

// ─── ACTS (headliner + notable supports + festival lineup) ───────────────────
// "How many artists did you see" counts everyone on the bill, not just journals.band
// (for a festival that is the festival's name, not an artist). Parsing and name
// normalising reuse the app's own helpers from utils.js so this agrees with the
// rest of GigList (data.js builds LineupImages the same way).
const _acts = (text, opts) => (text ? Array.from(parseActList(text, opts) || []) : []);
const actsOf = (g) => {
    const lineup  = _acts(g['Festival Lineups'] || g.festival_lineups, { splitCommas: false });
    const support = _acts(g['Notable Support']  || g.notable_support,  { splitCommas: true });
    const fest    = isFestivalRow(g);
    const head    = g.Band && !(fest && lineup.length) ? [{ name: g.Band, head: true }] : [];   // festival name isn't an artist
    return [...head,
        ...support.map(name => ({ name, head: false })),
        ...(fest ? lineup : []).map(name => ({ name, head: false }))];
};
const countActs = (gigs) => {
    const seen = new Set();
    gigs.forEach(g => actsOf(g).forEach(({ name }) => { const k = normalizeArtist(name); if (k) seen.add(k); }));
    return seen.size;
};

// Images for acts we only know by name (supports, lineup acts with no row of their own).
// Filled by loadActImages from the artists table; read synchronously by computeWrapped.
const _actImg = new Map();         // normalised name -> image url ('' = looked up, none found)
const _actImgCache = new Map();    // year -> in-flight/finished promise
function loadActImages(year, all) {
    if (_actImgCache.has(year)) return _actImgCache.get(year);
    const p = (async () => {
        try {
            const names = new Map();
            (all || []).filter(g => g.Date && yearOf(g) === year).forEach(g =>
                actsOf(g).forEach(({ name }) => { const k = normalizeArtist(name); if (k && !_actImg.has(k) && !names.has(k)) names.set(k, name); }));
            const todo = [...names.values()];
            for (let i = 0; i < todo.length; i += 80) {
                const { data } = await supabase.from('artists').select('name, spotify_image_url').in('name', todo.slice(i, i + 80));
                (data || []).forEach(a => {
                    const k = normalizeArtist(a.name);
                    if (k && !_actImg.get(k)) _actImg.set(k, cleanUrl(a.spotify_image_url));
                });
            }
            names.forEach((_, k) => { if (!_actImg.has(k)) _actImg.set(k, ''); });   // don't re-ask for misses
        } catch (e) {
            console.warn('[Wrapped] artist image lookup failed:', e?.message || e);
            _actImgCache.delete(year);   // allow a retry next time
        }
    })();
    _actImgCache.set(year, p);
    return p;
}

function computeWrapped(year, all) {
    const endOfToday = new Date(); endOfToday.setHours(23, 59, 59, 999);

    // Past-dated shows only — future-dated entries must never count.
    const done = (all || []).filter(g => g.Date && parseDate(g.Date) <= endOfToday);
    const gigs = done.filter(g => yearOf(g) === year);
    const prev = done.filter(g => yearOf(g) === year - 1);

    // Per-artist rollup for the year (with a gig row to take images from)
    const byArtist = new Map();
    gigs.forEach(g => {
        if (!g.Band) return;
        const a = byArtist.get(g.Band) || { name: g.Band, count: 0, gig: g };
        a.count++;
        if (!imgList(a.gig).length && imgList(g).length) a.gig = g;
        byArtist.set(g.Band, a);
    });
    byArtist.forEach(a => {
        if (!imgList(a.gig).length) a.gig = done.find(x => x.Band === a.name && imgList(x).length) || a.gig;
    });
    const artistList = [...byArtist.values()].sort((x, y) => y.count - x.count || x.name.localeCompare(y.name));
    const hasImg = (a) => imgList(a.gig).length > 0;

    // Everyone on the bill this year: headliners + notable supports + festival acts.
    // Headliners keep their real gig row. Other acts get a stand-in row carrying
    // whatever image we can find (another show they headlined, a festival lineup
    // photo, or the artists-table lookup), so avatar slides can treat them alike.
    const imgByKey = new Map();
    const keepImgs = (k, urls) => { if (k && urls.length && !imgByKey.has(k)) imgByKey.set(k, urls); };
    done.forEach(g => {
        if (g.Band && !isFestivalRow(g)) keepImgs(normalizeArtist(g.Band), imgList(g));
        (g.LineupImages || []).forEach(i => { const u = cleanUrl(i?.url); if (u) keepImgs(normalizeArtist(i.name), [u]); });
    });
    const actMap = new Map();
    gigs.forEach(g => {
        const rowKeys = new Set();
        actsOf(g).forEach(({ name, head }) => {
            const key = normalizeArtist(name);
            if (!key || rowKeys.has(key)) return;
            rowKeys.add(key);
            const a = actMap.get(key) || { key, name, count: 0, gig: null, headliner: false };
            a.count++;
            if (head) {
                a.headliner = true;
                if (!a.gig || (!imgList(a.gig).length && imgList(g).length)) a.gig = g;
            }
            actMap.set(key, a);
        });
    });
    actMap.forEach(a => {
        if (a.gig && imgList(a.gig).length) return;                     // headliner with its own images
        const urls = imgByKey.get(a.key) || (_actImg.get(a.key) ? [_actImg.get(a.key)] : []);
        if (urls.length || !a.gig) a.gig = { Band: a.name, ArtistImages: urls, SpotifyImageUrl: urls[0] || null };
    });
    const hasImgAct = (a) => imgList(a.gig).length > 0;
    const actList = [...actMap.values()].sort((x, y) =>
        y.count - x.count || Number(y.headliner) - Number(x.headliner) || x.name.localeCompare(y.name));

    // First-timers across everyone on the bill: acts whose earliest appearance (any role) is this year
    const actFirstYear = {};
    done.forEach(g => {
        const y = yearOf(g);
        if (!y) return;
        actsOf(g).forEach(({ name }) => {
            const k = normalizeArtist(name);
            if (k && (actFirstYear[k] === undefined || y < actFirstYear[k])) actFirstYear[k] = y;
        });
    });
    const actFirstTimers = actList.filter(a => actFirstYear[a.key] === year)
        .sort((x, y) => Number(hasImgAct(y)) - Number(hasImgAct(x)));

    // First-timers: artists whose earliest logged show is this year
    const firstYear = {};
    done.forEach(g => {
        const y = yearOf(g);
        if (g.Band && y && (firstYear[g.Band] === undefined || y < firstYear[g.Band])) firstYear[g.Band] = y;
    });
    // "Top artist" = the artist seen this year that you've seen most overall.
    // (Most people see an artist once a year, so most-this-year feels arbitrary.)
    const allTimeCount = {};
    done.forEach(g => { if (g.Band) allTimeCount[g.Band] = (allTimeCount[g.Band] || 0) + 1; });
    artistList.forEach(a => { a.allTime = allTimeCount[a.name] || a.count; a.firstYear = firstYear[a.name] || year; });
    const top = [...artistList].sort((x, y) => y.allTime - x.allTime || y.count - x.count || x.name.localeCompare(y.name))[0] || null;

    // Months
    const months = Array(12).fill(0);
    gigs.forEach(g => { const m = monthIdx(g); if (m >= 0 && m < 12) months[m]++; });
    const busiestIdx = months.indexOf(Math.max(...months));
    const monthKeys = new Set();
    gigs.filter(g => monthIdx(g) === busiestIdx)
        .forEach(g => actsOf(g).forEach(({ name }) => monthKeys.add(normalizeArtist(name))));
    const monthArtists = actList.filter(a => monthKeys.has(a.key))
        .sort((x, y) => Number(hasImgAct(y)) - Number(hasImgAct(x)));

    // Buddies: everyone tagged as a companion on this year's shows. Uses the app's merged source
    // (structured gig_companions tags first, legacy 'Went With' text as fallback) and resolves
    // names to accepted buddies (window._following) so legacy text and tags merge into one person.
    const lc = (v) => String(v || '').toLowerCase().trim();
    const following = (() => { const f = window._following; return Array.isArray(f) ? f : Array.from(f?.values?.() || []); })();
    const followBy = new Map();
    following.forEach(b => {
        if (b?.id != null) followBy.set(`id:${b.id}`, b);
        [b?.display_name, b?.username].forEach(nm => { const k = lc(nm); if (k && !followBy.has(`n:${k}`)) followBy.set(`n:${k}`, b); });
    });
    const buddiesOf = (g) => {
        const out = new Map();
        getCompanionsForGig(g).forEach(c => {
            const f = (c.userId != null && followBy.get(`id:${c.userId}`)) || followBy.get(`n:${lc(c.name)}`) || null;
            const id = c.userId ?? f?.id ?? null;
            const key = id != null ? `u:${id}` : `n:${lc(c.name)}`;
            if (key === 'n:' || out.has(key)) return;
            out.set(key, { key, name: f?.display_name || f?.username || c.name, avatar: cleanUrl(f?.avatar_url) });
        });
        return out;
    };
    const buddyMap = new Map();
    gigs.forEach(g => buddiesOf(g).forEach((b, key) => {
        const e = buddyMap.get(key) || { ...b, count: 0, allTime: 0, gigs: [] };
        e.count++; e.gigs.push(g); buddyMap.set(key, e);
    }));
    if (buddyMap.size) done.forEach(g => buddiesOf(g).forEach((_, key) => { const e = buddyMap.get(key); if (e) e.allTime++; }));
    const buddies = [...buddyMap.values()].sort((x, y) => y.count - x.count || y.allTime - x.allTime || x.name.localeCompare(y.name));

    // Top venue of the year (ties: most visits all-time)
    const vm = new Map();
    gigs.forEach(g => {
        const k = venueKeyOf(g);
        if (!k || !g.OfficialVenue) return;
        const e = vm.get(k) || { key: k, name: g.OfficialVenue, shows: 0, gig: g };
        e.shows++; vm.set(k, e);
    });
    vm.forEach(e => {
        const hist = done.filter(g => venueKeyOf(g) === e.key);
        e.allTime = hist.length;
        e.firstYear = Math.min(...hist.map(yearOf).filter(Boolean));
    });
    const venue = [...vm.values()].sort((a, b) => b.shows - a.shows || b.allTime - a.allTime)[0] || null;

    // Next show (future-dated)
    const upcoming = (all || [])
        .filter(g => g.Date && parseDate(g.Date) > endOfToday)
        .sort((a, b) => parseDate(a.Date) - parseDate(b.Date))[0] || null;

    return {
        year,
        shows: gigs.length,
        artists: actList.length,    // everyone on the bill
        venues: new Set(gigs.map(g => g.OfficialVenue).filter(Boolean)).size,
        buddies,
        artistList, firstTimerList: actFirstTimers, actList,   // artistList = headliners only (top artist, intro mosaic)
        top,
        months, busiestIdx, busiestCount: months[busiestIdx] || 0, monthArtists,
        venue,
        prevArtists: countActs(prev),
        upcoming,
    };
}

// Collection additions for the year. acquired_date is "YYYY-MM" or "YYYY".
// Fetched here (the app's eager collection fetch doesn't include acquired_date)
// and cached per year, so the banner can prefetch it.
const _colCache = new Map();
function loadCollection(year) {
    if (_colCache.has(year)) return _colCache.get(year);
    const p = (async () => {
        try {
            let uid = window.currentUser?.id;
            if (!uid) uid = (await supabase.auth.getSession()).data.session?.user?.id;
            if (!uid) return null;
            const { data, error } = await supabase
                .from('collection_items')
                .select('id, type, subtype, title, band_id, band_name, artist_id, item_date, acquired_date, photos, hero_color')
                .eq('user_id', uid);
            if (error) throw error;
            const items = (data || []).filter(i => String(i.acquired_date || '').slice(0, 4) === String(year));
            if (!items.length) return null;

            // Sign each item's hero photo (the collage reads window._colSignedUrlCache)
            const urls = {};
            const cache = window._colSignedUrlCache instanceof Map ? window._colSignedUrlCache : null;
            const paths = [...new Set(items.map(i => i.photos?.[0]).filter(Boolean))];
            paths.forEach(p2 => { if (cache?.has(p2)) urls[p2] = cache.get(p2); });
            const todo = paths.filter(p2 => !urls[p2]);
            for (let i = 0; i < todo.length; i += 100) {
                const { data: signed } = await supabase.storage.from('collection-photos').createSignedUrls(todo.slice(i, i + 100), 3600);
                (signed || []).forEach(s => {
                    if (s.signedUrl) { urls[s.path] = s.signedUrl; if (cache && !cache.has(s.path)) cache.set(s.path, s.signedUrl); }
                });
            }
            return { items, urls };
        } catch (e) {
            console.warn('[Wrapped] collection load failed:', e?.message || e);
            return null;
        }
    })();
    _colCache.set(year, p);
    return p;
}

// ─── SLIDE HELPERS ───────────────────────────────────────────────────────────
const eyebrow  = (t) => `<p class="w-in" style="--d:0s;font-size:11px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;opacity:.75;margin:0 0 14px">${escapeHtml(t)}</p>`;
const headline = (t, d = .1) => `<h2 class="w-in" style="--d:${d}s;font-size:clamp(26px,7vw,40px);font-weight:900;line-height:1.1;letter-spacing:-.02em;margin:0 0 16px">${t}</h2>`;
const bigNum   = (n, d = .15) => `<p class="w-in" data-count="${n}" style="--d:${d}s;font-size:clamp(84px,28vw,150px);font-weight:900;line-height:.95;letter-spacing:-.05em;margin:0 0 12px">0</p>`;
const sub      = (t, d = .3) => `<p class="w-in" style="--d:${d}s;font-size:16px;font-weight:600;opacity:.85;margin:0 0 8px">${t}</p>`;
const pill     = (label, attrs = '') => `<button type="button" ${attrs} style="background:#fff;color:#111827;border:0;border-radius:999px;padding:14px 26px;font-size:14px;font-weight:900;letter-spacing:.04em;text-transform:uppercase;cursor:pointer;margin:6px 8px 0 0">${label}</button>`;
const plural   = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const monthsLabel = (months) => 'Shows by month: ' + months.map((c, i) => c ? `${MONTHS_FULL[i]} ${c}` : '').filter(Boolean).join(', ');
const chip     = (t) => `<span style="background:rgba(255,255,255,.14);border-radius:999px;padding:6px 12px;font-size:12px;font-weight:700">${escapeHtml(t)}</span>`;

// hero_color goes into a style attribute: allow only a plain colour, so it can't carry extra CSS
const safeHeroColor = (v) => {
    const c = String(v ?? '').trim();
    return /^(#[0-9a-f]{3,8}|(rgb|hsl)a?\([\d\s.,%/]+\)|[a-z]+)$/i.test(c) ? c : '#1e293b';
};

// Circular artist image (falls back to an initial)
const avatar = (g, seed, px) => {
    const u = pickImg(g, seed);
    const base = `width:${px}px;height:${px}px;border-radius:50%;border:2px solid #fff;box-sizing:border-box;flex-shrink:0`;
    return u
        ? `<img src="${escapeHtml(u)}" alt="" width="${px}" height="${px}" style="${base};object-fit:cover;background:rgba(255,255,255,.2)">`
        : `<span aria-hidden="true" style="${base};display:inline-flex;align-items:center;justify-content:center;background:rgba(255,255,255,.2);font-weight:900;font-size:${Math.round(px / 2.4)}px">${escapeHtml((g?.Band || '?')[0].toUpperCase())}</span>`;
};
const avatarRow = (list, seed, px, max) =>
    `<div class="w-in" role="img" aria-label="${escapeHtml(list.slice(0, max).map(a => a.name).join(', '))}" style="--d:.3s;display:flex;margin:6px 0 16px">` +
    list.slice(0, max).map((a, i) => `<span title="${escapeHtml(a.name)}" style="margin-left:${i ? -Math.round(px * .3) : 0}px">${avatar(a.gig, seed, px)}</span>`).join('') + `</div>`;

// Dense, wrapping cloud of avatars (for slides where the point is "lots of them").
// Past `max` the last tile becomes a "+N" chip rather than silently dropping the rest.
const avatarCloud = (list, seed, px, max) => {
    const shown = list.slice(0, max), rest = list.length - shown.length;
    return `<div role="img" aria-label="${escapeHtml(shown.map(a => a.name).join(', ') + (rest > 0 ? ` and ${rest} more` : ''))}" style="display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 14px">` +
        shown.map((a, i) => `<span class="w-in" title="${escapeHtml(a.name)}" style="--d:${(.25 + i * .025).toFixed(3)}s">${avatar(a.gig, seed, px)}</span>`).join('') +
        (rest > 0 ? `<span class="w-in" style="--d:${(.25 + shown.length * .025).toFixed(3)}s;width:${px}px;height:${px}px;border-radius:50%;border:2px solid rgba(255,255,255,.6);box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;font-weight:900;font-size:${Math.round(px / 3)}px">+${rest}</span>` : '') +
        `</div>`;
};

// A buddy's circle: their profile photo over an initial (the overlay hides a broken <img>, leaving the initial)
const buddyAvatar = (b, size, fontSize, gold = false) =>
    `<div style="position:relative;width:${size};height:${size};border-radius:50%;border:${gold ? '3px solid #fbbf24' : '2px solid #fff'};box-sizing:border-box;overflow:hidden;background:rgba(255,255,255,.22);display:flex;align-items:center;justify-content:center;font-weight:900;font-size:${fontSize}">` +
    `<span aria-hidden="true">${escapeHtml((b.name || '?')[0].toUpperCase())}</span>` +
    (b.avatar ? `<img src="${escapeHtml(b.avatar)}" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover">` : '') + `</div>`;

// "Connected" view of the crew: you at the centre, buddies on rings around you (closest ring = most shows
// together, node size = shows together), a line from you to each, and a fainter dashed line between any two
// buddies who were at the same show. Positions are percentages of a square box, so it scales to any screen.
function buddyNetwork(list) {
    const n = list.length;
    const maxC = Math.max(...list.map(b => b.count)), minC = Math.min(...list.map(b => b.count));
    const dia = (b) => 9 + (maxC === minC ? 3 : 6 * (b.count - minC) / (maxC - minC));
    const inner = n <= 6 ? 0 : Math.min(5, Math.ceil(n * 0.4));
    const pos = list.map((b, i) => {
        let r, idx, cnt, off = 0;
        if (!inner)          { r = 32; idx = i;         cnt = n; }
        else if (i < inner)  { r = 21; idx = i;         cnt = inner; }
        else                 { r = 37; idx = i - inner; cnt = n - inner; off = Math.PI / cnt; }
        const a = -Math.PI / 2 + off + (idx / cnt) * Math.PI * 2;
        return { b, x: 50 + r * Math.cos(a), y: 50 + r * Math.sin(a), d: dia(b) };
    });
    const f1 = (v) => v.toFixed(1);
    const lines = [];
    for (let i = 0; i < n; i++) {
        const gi = new Set(pos[i].b.gigs);
        for (let j = i + 1; j < n; j++) {
            if (pos[j].b.gigs.some(g => gi.has(g)))
                lines.push(`<line x1="${f1(pos[i].x)}" y1="${f1(pos[i].y)}" x2="${f1(pos[j].x)}" y2="${f1(pos[j].y)}" stroke="#fff" stroke-opacity=".22" stroke-width=".35" stroke-dasharray="1 1.2" stroke-linecap="round"/>`);
        }
    }
    pos.forEach(p => lines.push(`<line x1="50" y1="50" x2="${f1(p.x)}" y2="${f1(p.y)}" stroke="#fff" stroke-opacity=".4" stroke-width="${(0.35 + 0.9 * p.b.count / maxC).toFixed(2)}" stroke-linecap="round"/>`));
    const node = (x, y, d, inside, delay, label = '') =>
        `<div class="w-in" style="--d:${delay}s;position:absolute;left:${f1(x - d / 2)}%;top:${f1(y - d / 2)}%;width:${d}%;aspect-ratio:1">${inside}` +
        (label ? `<span style="position:absolute;top:100%;left:-60%;width:220%;margin-top:2px;text-align:center;font-size:10px;font-weight:800;line-height:1.1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-shadow:0 1px 3px rgba(0,0,0,.55)">${escapeHtml(label)}</span>` : '') + `</div>`;
    return `<div style="position:relative;width:min(100%,46vh,380px);aspect-ratio:1;margin:8px auto 4px">` +
        `<svg class="w-in" style="--d:.15s;position:absolute;inset:0;width:100%;height:100%" viewBox="0 0 100 100" aria-hidden="true">${lines.join('')}</svg>` +
        node(50, 50, 15, `<div style="width:100%;height:100%;border-radius:50%;background:#fff;color:#312e81;display:flex;align-items:center;justify-content:center;font-weight:900;font-size:clamp(11px,3.4vw,16px)">You</div>`, .1) +
        pos.map((p, i) => node(p.x, p.y, p.d, buddyAvatar(p.b, '100%', 'clamp(10px,3.4vw,18px)', i === 0), (.25 + i * .06).toFixed(2), p.b.name.split(/\s+/)[0])).join('') +
        `</div>`;
}

// Full-bleed artist image behind the slide, set from JS (see setBg)
const bgLayer = (id, opacity = .5) =>
    `<div id="${id}" style="position:absolute;inset:0;background-size:cover;background-position:center;opacity:${opacity}"></div>` +
    `<div id="${id}-mosaic" style="position:absolute;inset:0;display:none;opacity:${opacity}"></div>` +
    `<div style="position:absolute;inset:0;background:linear-gradient(to top,rgba(0,0,0,.85),rgba(0,0,0,.2) 65%)"></div>`;
const setBg = (stage, id, url) => {
    const el = stage.querySelector('#' + id);
    if (el && url) el.style.backgroundImage = `url("${url.replace(/["\\\n\r]/g, encodeURIComponent)}")`;
};

// Preload check so a dead URL never leaves a black tile (same idea as ui.js _loadableLineupImages)
const preloadOk = (url, ms = 4000) => new Promise(resolve => {
    const img = new Image();
    const t = setTimeout(() => resolve(false), ms);
    img.onload  = () => { clearTimeout(t); resolve(true); };
    img.onerror = () => { clearTimeout(t); resolve(false); };
    img.src = url;
});

/**
 * Paint a slide's full-bleed background for a gig. Festivals (no artist image of
 * their own) get a 2-column mosaic of lineup photos; everything else gets one image.
 */
async function paintBg(stage, id, gig, seed, isStale) {
    if (!gig) return;
    const lineup = (gig.LineupImages || []).filter(i => i && cleanUrl(i.url)).slice(0, 9);
    const own = (gig.ArtistImages?.length ? gig.ArtistImages : [gig.SpotifyImageUrl]).some(cleanUrl);
    if (lineup.length >= 2 && !own) {
        const ok = await Promise.all(lineup.map(i => preloadOk(i.url)));
        if (isStale()) return;
        const loaded = lineup.filter((_, i) => ok[i]);
        const n = Math.min(6, loaded.length - (loaded.length % 2));   // even count → no empty cell
        const el = stage.querySelector(`#${id}-mosaic`);
        if (n >= 2 && el) {
            el.style.display = 'grid';
            el.style.gridTemplateColumns = 'repeat(2,1fr)';
            el.style.gridTemplateRows = `repeat(${n / 2},1fr)`;
            el.style.gap = '2px';
            el.innerHTML = loaded.slice(0, n).map(im =>
                `<img src="${escapeHtml(cleanUrl(im.url))}" alt="" style="width:100%;height:100%;min-width:0;min-height:0;object-fit:cover;object-position:center top">`).join('');
            return;
        }
        if (loaded.length === 1) setBg(stage, id, cleanUrl(loaded[0].url));
        return;
    }
    setBg(stage, id, pickImg(gig, seed));
}

let _map = null;   // the venue slide's Leaflet instance
const removeMap = () => { try { _map?.remove(); } catch { /* already gone */ } _map = null; };

const formatCapacity = (raw) => {
    const s = String(raw ?? '').trim();
    if (!s) return '';
    const n = Number(s.replace(/,/g, ''));
    return (Number.isFinite(n) && n > 0) ? n.toLocaleString('en-GB') : s;
};

// Whose year a shared link is. Stored as `owner` in the payload (a string; older payloads may hold an object).
const ownerName = (d) => { const o = d?.owner; return String((typeof o === 'string' ? o : (o?.name || o?.display_name || o?.username)) || '').trim(); };

// ─── SLIDES ──────────────────────────────────────────────────────────────────
function buildSlides(d, col) {
    const slides = [];
    // Voice: "you" in the app; the owner's name (or "they") in a shared link
    const sh = !!d.shared, nm = ownerName(d), nmH = escapeHtml(nm);
    const possRaw = sh ? (nm ? `${nm}’s` : 'Their') : 'Your';            // eyebrow() escapes for itself
    const possLH  = sh ? (nm ? `${nmH}’s` : 'their') : 'your';
    const subjL   = sh ? (nm ? nmH : 'they') : 'you';
    const subjS   = sh ? (nm ? nmH : 'They') : 'You';
    const objL    = sh ? (nm ? nmH : 'them') : 'you';

    // 1. Intro — a faint mosaic of the year's artists behind the number
    const mosaic = d.artistList.slice(0, 12).map(a => pickImg(a.gig, 'mosaic')).filter(Boolean);
    slides.push({
        bg: 'linear-gradient(160deg,#4338ca,#7c3aed 60%,#db2777)',
        html: () => (mosaic.length >= 4
            ? `<div style="position:absolute;inset:0;display:grid;grid-template-columns:repeat(3,1fr);grid-auto-rows:1fr;opacity:.28">` +
              mosaic.map(u => `<img src="${escapeHtml(u)}" alt="" style="width:100%;height:100%;object-fit:cover">`).join('') + `</div>` +
              `<div style="position:absolute;inset:0;background:linear-gradient(to top,rgba(30,10,80,.75),rgba(30,10,80,.1) 70%)"></div>`
            : '') +
            `<div style="position:relative">` + eyebrow(sh ? `${possRaw} ${d.year} in gigs` : `${d.year} in gigs`) + headline(`${subjS} went to`, .05) + bigNum(d.shows) +
            sub(`show${d.shows === 1 ? '' : 's'} this year.`) + `</div>`,
    });

    // 2. Throwback: more / fewer / same guess — sits before 'The spread' so that slide can't give the answer away (only when there is a previous year to compare)
    if (d.prevArtists > 0) {
        slides.push({
            bg: 'linear-gradient(160deg,#92400e,#d97706 70%,#f59e0b)',
            gate: (ctx) => ctx.state.guess !== undefined,
            html: () => eyebrow('Throwback') +
                headline(`In ${d.year - 1} ${subjL} saw <u style="text-decoration-thickness:3px">${d.prevArtists}</u> different artist${d.prevArtists === 1 ? '' : 's'}.`) +
                `<div id="w-guess-box">` +
                sub(sh ? `This year… do you think ${subjL} saw more, fewer or the same?` : 'This year… did you see more, fewer or the same?', .3) +
                `<div class="w-in" style="--d:.45s">${pill('More', 'data-guess="more"')}${pill('Same', 'data-guess="same"')}${pill('Fewer', 'data-guess="fewer"')}</div></div>`,
            after: (stage, ctx) => {
                const box = stage.querySelector('#w-guess-box');
                const reveal = (guess) => {
                    const diff = d.artists - d.prevArtists;
                    const actual = diff > 0 ? 'more' : diff < 0 ? 'fewer' : 'same';
                    const title = guess === actual ? (actual === 'same' ? 'Dead heat — called it.' : 'Called it.') : (actual === 'same' ? 'Not quite — a dead heat!' : 'Not quite.');
                    const note  = actual === 'same' ? `Exactly ${d.artists} both years.` : `${diff > 0 ? '+' : ''}${diff} vs ${d.year - 1}`;
                    box.innerHTML =
                        `<p class="w-in" style="--d:0s;font-size:22px;font-weight:900;margin:0 0 4px">${title}</p>` +
                        `<p class="w-in" data-count="${d.artists}" style="--d:.1s;font-size:clamp(72px,24vw,120px);font-weight:900;line-height:1;letter-spacing:-.04em;margin:0">0</p>` +
                        sub(`artists in ${d.year} · ${note}`, .25) +
                        `<p class="w-in" style="--d:.8s;font-size:12px;opacity:.7;margin-top:18px">Tap to continue</p>`;
                    countUp(box);
                };
                if (ctx.state.guess !== undefined) { reveal(ctx.state.guess); return; }
                stage.querySelectorAll('[data-guess]').forEach(b => {
                    b.onclick = () => {
                        ctx.state.guess = b.dataset.guess;
                        reveal(ctx.state.guess);
                        announce(spokenText(box));
                        document.getElementById('w-next')?.focus();   // the guess buttons have just gone
                    };
                });
            },
        });
    }

    // 3. The spread — artist count with a row of faces
    const showFresh = (d.firstTimerCount ?? d.firstTimerList.length) >= MIN_FIRST_TIMERS_SLIDE;
    slides.push({
        bg: 'linear-gradient(160deg,#065f46,#0d9488)',
        html: () => eyebrow('The spread') + headline(`${plural(d.artists, 'different artist')}.`) +
            avatarCloud(d.actList.filter(a => imgList(a.gig).length), 'spread', 40, 24) +
            sub(`across <b>${plural(d.venues, 'venue')}</b>.`, .4) +
            (!showFresh && (d.firstTimerCount ?? d.firstTimerList.length) ? sub(`<b>${(d.firstTimerCount ?? d.firstTimerList.length)}</b> first-timer${(d.firstTimerCount ?? d.firstTimerList.length) === 1 ? '' : 's'} for ${objL}.`, .5) : ''),
    });

    // 4. Fresh faces — artists seen for the first time this year
    if (showFresh) {
        slides.push({
            bg: 'linear-gradient(160deg,#6d28d9,#a21caf)',
            html: () => eyebrow('Fresh faces') + headline(`${(d.firstTimerCount ?? d.firstTimerList.length)} artists new to ${objL}.`) +
                `<div class="w-in" style="--d:.25s;display:grid;grid-template-columns:repeat(4,1fr);gap:12px 8px;margin-top:4px">` +
                d.firstTimerList.slice(0, 12).map(a =>
                    `<div style="display:flex;flex-direction:column;align-items:center;gap:6px;min-width:0">${avatar(a.gig, 'fresh', 64)}` +
                    `<span style="font-size:10px;font-weight:700;opacity:.9;text-align:center;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(a.name)}</span></div>`).join('') + `</div>` +
                ((d.firstTimerCount ?? d.firstTimerList.length) > 12 ? sub(`+${(d.firstTimerCount ?? d.firstTimerList.length) - 12} more`, .5) : ''),
        });
    }

    // 5. Top artist
    if (d.top) {
        slides.push({
            bg: 'linear-gradient(160deg,#111827,#0b1220)',
            html: () => bgLayer('w-bgimg', .6) + `<div style="position:relative">` + eyebrow(d.top.allTime > d.top.count ? 'An old favourite' : `${possRaw} top artist`) +
                `<h2 class="w-in" style="--d:.1s;font-size:clamp(40px,12vw,72px);font-weight:900;line-height:1;letter-spacing:-.03em;margin:0 0 14px">${escapeHtml(d.top.name)}</h2>` +
                sub(`Seen <b>${d.top.count === 1 ? 'once' : plural(d.top.count, 'time')}</b> this year.`) +
                (d.top.allTime > d.top.count ? sub(`<b>${d.top.allTime} times</b> altogether since ${d.top.firstYear}.`, .45) : '') + `</div>`,
            after: (stage, ctx, idx) => paintBg(stage, 'w-bgimg', d.top.gig, 'top', () => !_ctx || _ctx.index !== idx),
        });
    }

    // 6. Venue of the year — map + facts (same OSM/Leaflet setup as the feed's venue modal)
    if (d.venue) {
        const v = d.venue;
        slides.push({
            bg: 'linear-gradient(160deg,#0f172a,#1e3a8a)',
            html: () => eyebrow(`${possRaw} room of the year`) +
                `<h2 class="w-in" style="--d:.1s;font-size:clamp(28px,8vw,44px);font-weight:900;line-height:1.05;letter-spacing:-.02em;margin:0 0 10px">${escapeHtml(v.name)}</h2>` +
                sub(v.shows > 1 ? `${plural(v.shows, 'show')} here in ${d.year}.` : `${plural(v.allTime, 'visit')} since ${v.firstYear}.`, .25) +
                `<div id="w-venue-map" class="w-in" style="--d:.35s;height:190px;border-radius:20px;overflow:hidden;background:rgba(255,255,255,.08);margin:14px 0;position:relative;isolation:isolate;pointer-events:none"></div>` +
                `<div id="w-venue-facts" aria-live="polite" class="w-in" style="--d:.45s;display:flex;flex-wrap:wrap;gap:8px"></div>`,
            after: async (stage, ctx, idx) => {
                const mapEl = stage.querySelector('#w-venue-map');
                const factsEl = stage.querySelector('#w-venue-facts');
                const stale = () => !_ctx || _ctx.index !== idx || !mapEl.isConnected;

                let row = v.info || window.resolveVenue?.(v.gig) || null;
                const id = row?.id ?? v.gig.venue_id ?? null;
                if ((!row || row.latitude == null) && id != null) {
                    try {
                        const { data } = await supabase.from('venues')
                            .select('id, official_name, city, country, latitude, longitude, capacity')
                            .eq('id', Number(id)).maybeSingle();
                        if (data) row = data;
                    } catch { /* facts are optional */ }
                }
                if (stale()) return;

                const place = [row?.city, row?.country].filter(Boolean).join(', ');
                const cap = formatCapacity(row?.capacity);
                const chips = [place, cap ? `${cap} cap.` : '', v.allTime > v.shows ? `${v.allTime} visits all-time` : '', v.firstYear ? `first visit ${v.firstYear}` : '']
                    .filter(Boolean).map(chip).join('');
                factsEl.innerHTML = chips;

                const lat = parseFloat(row?.latitude), lng = parseFloat(row?.longitude);
                if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) { mapEl.remove(); return; }
                try { await ensureLeaflet(); } catch { mapEl.remove(); return; }
                if (stale()) return;

                removeMap();
                _map = L.map(mapEl, { zoomControl: false, dragging: false, scrollWheelZoom: false, touchZoom: false,
                                      doubleClickZoom: false, boxZoom: false, keyboard: false, tap: false }).setView([lat, lng], 14);
                L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(_map);
                L.circleMarker([lat, lng], { radius: 9, color: '#fff', weight: 3, fillColor: '#e11d48', fillOpacity: 1 }).addTo(_map);
                setTimeout(() => { try { _map?.invalidateSize(); } catch { /* removed */ } }, 350);
            },
        });
    }

    // 7. Busiest month — who you saw, then the chart
    if (d.busiestCount > 0) {
        const max = Math.max(...d.months, 1);
        slides.push({
            bg: 'linear-gradient(160deg,#9f1239,#e11d48)',
            html: () => eyebrow(`${possRaw} busiest month`) + headline(`${MONTHS_FULL[d.busiestIdx]}.`) +
                sub(`${plural(d.busiestCount, 'show')} in one month.`, .2) +
                (d.monthArtists.some(a => imgList(a.gig).length) ? avatarRow(d.monthArtists.filter(a => imgList(a.gig).length), 'month', 48, 6) : '') +
                `<div class="w-in" role="img" aria-label="${monthsLabel(d.months)}" style="--d:.45s;display:flex;align-items:flex-end;gap:6px;height:110px;margin-top:10px">` +
                d.months.map((c, i) => `<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;height:100%;justify-content:flex-end">` +
                    `<div style="width:100%;height:${Math.round((c / max) * 100)}%;min-height:${c ? 4 : 0}px;background:${i === d.busiestIdx ? '#fff' : 'rgba(255,255,255,.35)'};border-radius:4px"></div>` +
                    `<span style="font-size:9px;font-weight:800;opacity:.8">${MONTHS[i][0]}</span></div>`).join('') + `</div>`,
        });
    }

    // 7b. Buddies — your top buddy, then everyone you went with as a connected web
    if (d.buddies.length) {
        const top = d.buddies[0];
        const seenBands = new Set();
        const together = top.gigs.map(g => ({ name: g.Band, gig: g }))
            .filter(x => imgList(x.gig).length && !seenBands.has(x.name) && seenBands.add(x.name));
        slides.push({
            bg: 'linear-gradient(160deg,#1e3a8a,#4f46e5 60%,#7c3aed)',
            html: () => eyebrow('Your gig buddy') +
                `<div class="w-in" style="--d:.1s;margin:0 0 14px">${buddyAvatar(top, '112px', '44px', true)}</div>` +
                headline(escapeHtml(top.name), .2) +
                sub(`${top.count === 1 ? 'One show' : plural(top.count, 'show')} together this year.`, .35) +
                (top.allTime > top.count ? sub(`<b>${top.allTime}</b> altogether.`, .45) : '') +
                (together.length ? sub('You saw…', .55) + avatarRow(together, 'buddy', 44, 6) : ''),
        });
    }
    if (d.buddies.length >= 3) {
        const crew = d.buddies.slice(0, 12), extra = d.buddies.length - crew.length;
        slides.push({
            bg: 'linear-gradient(160deg,#312e81,#6d28d9 60%,#be185d)',
            html: () => eyebrow('Your gig crew') + headline(`${d.buddies.length} gig buddies.`) +
                buddyNetwork(crew) +
                sub(`Lines join people who were at the same shows${extra > 0 ? ` · +${extra} more` : ''}.`, .9),
        });
    }

    // 8. Collection — covers grid + hand-off to the collage maker
    if (col?.items?.length) {
        const items = col.items, n = items.length;
        // Show as many covers as fit (photos first); past CAP the last tile becomes "+N"
        const CAP = 20;
        const sorted = [...items].sort((a, b) => Number(!!col.urls[b.photos?.[0]]) - Number(!!col.urls[a.photos?.[0]]));
        const covers = n <= CAP ? sorted : sorted.slice(0, CAP - 1);
        const overflow = n <= CAP ? 0 : n - covers.length;
        const tiles = covers.length + (overflow ? 1 : 0);
        const cols = tiles <= 6 ? 3 : tiles <= 12 ? 4 : 5;
        const freq = {};
        items.forEach(i => { if (i.band_name) freq[i.band_name] = (freq[i.band_name] || 0) + 1; });
        const [topArtist, topCount] = Object.entries(freq).sort((a, b) => b[1] - a[1])[0] || [null, 0];
        slides.push({
            bg: 'linear-gradient(160deg,#1e3a8a,#0369a1)',
            html: () => eyebrow('On the shelf') + headline(`${plural(n, 'item')} joined ${possLH} collection.`) +
                `<div class="w-in" style="--d:.2s;display:grid;grid-template-columns:repeat(${cols},1fr);gap:6px;max-width:${cols === 5 ? 330 : 300}px;margin:4px 0 14px">` +
                covers.map(i => {
                    const u = cleanUrl(col.urls[i.photos?.[0]]);
                    return `<div style="aspect-ratio:1;border-radius:10px;overflow:hidden;background:${safeHeroColor(i.hero_color)}">` +
                           (u ? `<img src="${escapeHtml(u)}" alt="" style="width:100%;height:100%;object-fit:cover">` : '') + `</div>`;
                }).join('') +
                (overflow ? `<div style="aspect-ratio:1;border-radius:10px;background:rgba(255,255,255,.18);display:flex;align-items:center;justify-content:center;font-weight:900;font-size:18px">+${overflow}</div>` : '') +
                `</div>` +
                (topArtist && topCount > 1 ? sub(`Most added: <b>${escapeHtml(topArtist)}</b> (${topCount}).`, .4) : '') +
                (typeof window._colOpenCollage === 'function'
                    ? `<div class="w-in" style="--d:.5s">${pill('Make a collage', 'data-act="collage"')}</div>` : ''),
            after: (stage) => {
                stage.querySelector('[data-act="collage"]')?.addEventListener('click', async () => {
                    // The collage modal sits under this overlay by default — lift it above.
                    const p = window._colOpenCollage(items, `${d.year} additions`);
                    document.getElementById('col-collage-modal')?.style.setProperty('z-index', '10001', 'important');
                    await p;
                });
            },
        });
    }

    // 9. Finale — next show (shareable, show-specific link) or a nudge to log one
    slides.push({
        bg: 'linear-gradient(160deg,#4338ca,#7c3aed 60%,#db2777)',
        html: () => {
            if (d.shared) return eyebrow('Made with GigList') + headline('Track your own year in gigs.') +
                `<div class="w-in" style="--d:.4s;margin-top:14px">${pill('Open GigList', 'data-act="open"')}</div>`;
            const up = d.upcoming;
            const next = up
                ? headline('Next up.') + sub(`<b>${escapeHtml(up.Band || '')}</b><br>${escapeHtml(up.OfficialVenue || '')} · ${escapeHtml(up.Date)}`, .25)
                : headline(`${d.year + 1} is a blank page.`) + sub('Go and fill it.', .25);
            return (up && (pickImg(up, 'next') || up.LineupImages?.length) ? bgLayer('w-bgimg', .45) : '') +
                `<div style="position:relative">` + eyebrow('Here’s to the next one') + next +
                `<div class="w-in" style="--d:.5s;margin-top:14px">` +
                (up ? pill('View show', 'data-act="view"') + pill('Share show', 'data-act="share"')
                    : pill('Log a show', 'data-act="add"')) +
                pill('Share my year', 'data-act="share-year"') +
                pillGhost('Publish to Wrapped page', 'data-act="publish" hidden') +
                `</div></div>`;
        },
        after: (stage, ctx, idx) => {
            stage.querySelector('[data-act="open"]')?.addEventListener('click', () => { location.href = new URL('./', document.baseURI).href; });
            if (d.shared) return;
            revealAdminButton(stage);
            paintBg(stage, 'w-bgimg', d.upcoming, 'next', () => !_ctx || _ctx.index !== idx);
            // Show-specific link via the share Worker (same path as the gig modal's Share button)
            stage.querySelector('[data-act="share"]')?.addEventListener('click', () => {
                if (typeof window.shareGig === 'function') window.shareGig(d.upcoming);
                else shareSummary(d);
            });
            // The fixed share artefact: wrapped-card.js owns the canvas, preview modal, Share and Save buttons
            stage.querySelector('[data-act="share-year"]')?.addEventListener('click', async () => {
                try {
                    const { openWrappedCard } = await import('./wrapped-card.js');
                    await openWrappedCard(d, col);
                } catch (e) {
                    console.warn('[Wrapped] card module failed:', e?.message || e);
                    shareSummary(d);   // text-only fallback
                }
            });
            // Admin: publish a viewer link (wrapped.html?t=<guid>). Placeholder until the create-share call is wired in.
            const pub = stage.querySelector('[data-act="publish"]');
            let shareUrl = null;
            pub?.addEventListener('click', async () => {
                if (shareUrl) { await copyShareLink(shareUrl); return; }
                shareUrl = await publishToWrappedPage(
                    async () => ({ year: d.year, payload: await personalPayload(d, col) }), pub, () => { shareUrl = null; });
            });
            stage.querySelector('[data-act="view"]')?.addEventListener('click', () => {
                const key = d.upcoming?.['Journal Key']?.toString().trim();
                closeWrapped();
                if (key) window.viewGigDetails?.(key);
            });
            stage.querySelector('[data-act="add"]')?.addEventListener('click', () => {
                closeWrapped();
                window.openAddGigModal?.();
            });
        },
    });

    return slides;
}

// ─── BEHAVIOUR ───────────────────────────────────────────────────────────────
function countUp(root) {
    root.querySelectorAll('[data-count]').forEach(el => {
        const target = Number(el.dataset.count) || 0;
        if (REDUCED_MOTION() || target < 2) { el.textContent = target; return; }
        const start = performance.now(), dur = 900;
        const tick = (now) => {
            const t = Math.min(1, (now - start) / dur);
            el.textContent = Math.round(target * (1 - Math.pow(1 - t, 3)));
            if (t < 1 && el.isConnected) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
    });
}

// Year-level share (only used when there's no upcoming show to share)
async function shareSummary(d) {
    const text = `My ${d.year} in gigs: ${plural(d.shows, 'show')}, ${plural(d.artists, 'artist')}, ${plural(d.venues, 'venue')}` +
                 (d.top ? `. Most-seen artist: ${d.top.name}.` : '.') + ' #GigList';
    const url = window.location.href.split('?')[0];
    try {
        if (navigator.share) { await navigator.share({ title: `My ${d.year} in gigs`, text, url }); return; }
        await navigator.clipboard.writeText(`${text} ${url}`);
        window.showToast?.('Copied to clipboard!', 'success');
    } catch (e) {
        if (e?.name !== 'AbortError') window.showToast?.('Couldn’t share — try again', 'error');
    }
}


// ─── SHARE CARD ──────────────────────────────────────────────────────────────
// Band-mode recap card only (personal mode uses wrapped-card.js): a 1080×1920 PNG drawn on a canvas, shared as a
// file where the browser allows it (mobile share sheet) and downloaded otherwise.
const CARD_W = 1080, CARD_H = 1920;
const CARD_FONT = 'system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif';
const _cardCache = new Map();   // key -> Promise<Blob|null>, so the PNG is ready before the tap (share sheets need a fresh gesture)

const loadCardImg = (url) => new Promise((res) => {
    if (!url) return res(null);
    const im = new Image();
    im.crossOrigin = 'anonymous';
    const t = setTimeout(() => res(null), 6000);   // a stalled image must not leave the Share button doing nothing
    im.onload = () => { clearTimeout(t); res(im); };
    im.onerror = () => { clearTimeout(t); res(null); };
    im.src = url;
});

function drawFit(ctx, text, x, y, maxW, size, { weight = 900, min = 36, align = 'center' } = {}) {
    let s = size, t = String(text);
    ctx.font = `${weight} ${s}px ${CARD_FONT}`;
    while (ctx.measureText(t).width > maxW && s > min) { s -= 2; ctx.font = `${weight} ${s}px ${CARD_FONT}`; }
    while (ctx.measureText(t).width > maxW && t.length > 1) t = t.slice(0, -1);
    if (t !== String(text)) t = t.replace(/\s+$/, '') + '…';
    ctx.textAlign = align;
    ctx.fillText(t, x, y);
}

async function renderRecapCard(spec, withImages = true) {
    const canvas = document.createElement('canvas');
    canvas.width = CARD_W; canvas.height = CARD_H;
    const ctx = canvas.getContext('2d');
    const cx = CARD_W / 2;

    const g = ctx.createLinearGradient(0, 0, CARD_W * 0.45, CARD_H);
    g.addColorStop(0, '#4338ca'); g.addColorStop(0.6, '#7c3aed'); g.addColorStop(1, '#db2777');
    ctx.fillStyle = g; ctx.fillRect(0, 0, CARD_W, CARD_H);

    const heroImg = withImages ? await loadCardImg(spec.hero?.img) : null;
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#fff';

    // Eyebrow + title
    ctx.globalAlpha = 0.75;
    if ('letterSpacing' in ctx) ctx.letterSpacing = '6px';
    drawFit(ctx, String(spec.eyebrow).toUpperCase(), cx, 170, CARD_W - 160, 34, { weight: 800, min: 24 });
    if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
    ctx.globalAlpha = 1;
    drawFit(ctx, spec.title, cx, 300, CARD_W - 140, 104, { min: 56 });

    // Stat row
    const stats = spec.stats.slice(0, 3), colW = (CARD_W - 120) / stats.length;
    stats.forEach((st, i) => {
        const x = 60 + colW * i + colW / 2;
        ctx.fillStyle = '#fff';
        drawFit(ctx, String(st.n), x, 570, colW - 20, 190, { min: 90 });
        ctx.globalAlpha = 0.8;
        drawFit(ctx, st.label, x, 630, colW - 20, 38, { weight: 700, min: 24 });
        ctx.globalAlpha = 1;
    });

    // Hero (artist / band)
    if (spec.hero) {
        const r = 190, hy = 1010;
        ctx.globalAlpha = 0.75;
        if ('letterSpacing' in ctx) ctx.letterSpacing = '5px';
        drawFit(ctx, String(spec.hero.label).toUpperCase(), cx, hy - r - 60, CARD_W - 160, 30, { weight: 800, min: 22 });
        if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
        ctx.globalAlpha = 1;
        ctx.save();
        ctx.beginPath(); ctx.arc(cx, hy, r, 0, Math.PI * 2); ctx.closePath(); ctx.clip();
        if (heroImg) {
            const k = Math.max(2 * r / heroImg.width, 2 * r / heroImg.height);
            const w = heroImg.width * k, h = heroImg.height * k;
            ctx.drawImage(heroImg, cx - w / 2, hy - h / 2, w, h);
        } else { ctx.fillStyle = 'rgba(255,255,255,.16)'; ctx.fillRect(cx - r, hy - r, 2 * r, 2 * r); }
        ctx.restore();
        ctx.lineWidth = 8; ctx.strokeStyle = '#fff';
        ctx.beginPath(); ctx.arc(cx, hy, r, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = '#fff';
        drawFit(ctx, spec.hero.name, cx, hy + r + 100, CARD_W - 140, 76, { min: 40 });
        if (spec.hero.sub) {
            ctx.globalAlpha = 0.85;
            drawFit(ctx, spec.hero.sub, cx, hy + r + 160, CARD_W - 160, 40, { weight: 700, min: 26 });
            ctx.globalAlpha = 1;
        }
    }

    // Detail lines
    ctx.fillStyle = '#fff';
    (spec.lines || []).slice(0, 3).forEach((ln, i) => {
        const y = 1500 + i * 90;
        ctx.globalAlpha = 0.14; ctx.fillRect(110, y - 58, CARD_W - 220, 76); ctx.globalAlpha = 1;
        drawFit(ctx, ln, cx, y, CARD_W - 280, 38, { weight: 700, min: 24 });
    });

    // Footer
    ctx.globalAlpha = 0.85;
    drawFit(ctx, 'GigList', cx, 1820, CARD_W - 160, 52, { min: 40 });
    ctx.globalAlpha = 1;

    return new Promise((res, rej) => {
        try { canvas.toBlob(b => (b ? res(b) : rej(new Error('toBlob returned null'))), 'image/png'); }
        catch (e) { rej(e); }   // SecurityError if an image without CORS headers tainted the canvas
    });
}

// Render ahead of the tap. If an image taints the canvas, redraw without images rather than fail.
function prepareCard(key, spec) {
    if (_cardCache.has(key)) return _cardCache.get(key);
    const p = renderRecapCard(spec, true).catch(() => renderRecapCard(spec, false)).catch((e) => {
        console.warn('[Wrapped] card render failed:', e?.message || e);
        _cardCache.delete(key);   // so "try again" does try again
        return null;
    });
    _cardCache.set(key, p);
    return p;
}

async function shareCard(cardPromise, { title, text, filename }) {
    const blob = await cardPromise;
    if (!blob) { window.showToast?.('Couldn’t make the card — try again', 'error'); return; }
    const file = new File([blob], filename, { type: 'image/png' });
    try {
        if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title, text }); return; }
    } catch (e) {
        if (e?.name === 'AbortError') return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    window.showToast?.('Card saved to your device', 'success');
}

// ─── PUBLISH (admin) + SHARED VIEWER ─────────────────────────────────────────
// Admin taps "Publish to Wrapped page" → save_wrapped_share(year, payload) upserts this year's snapshot and returns the
// guid → the link is <share Worker>/w/<guid> → wrapped.html?t=<guid>, which calls openSharedWrapped() → get_wrapped_share (no journal reads).
// One live link per user per year (re-publishing updates it); revoke_wrapped_share(year) takes it down.
// The server enforces profiles.is_admin; the client check only decides whether the button is shown.
let _adminP = null;
const checkAdmin = () => (_adminP ||= (async () => {
    try {
        const uid = window.currentUser?.id || (await supabase.auth.getSession()).data.session?.user?.id;
        if (!uid) return false;
        const { data } = await supabase.from('profiles').select('is_admin').eq('id', uid).maybeSingle();
        return !!data?.is_admin;
    } catch { return false; }
})());
const revealAdminButton = (stage) => {
    const btn = stage.querySelector('[data-act="publish"]');
    if (btn) checkAdmin().then(ok => { if (ok && btn.isConnected) btn.hidden = false; });
};

// Only what the slides read. Gig rows are cut down to display fields; per-buddy gig lists are dropped.
// save_wrapped_share rejects payloads over 256 KB, so lists are capped and the true counts travel separately
// (artists / spreadTotal, firstTimerCount); the cap tightens until the payload fits.
const SNAP_GIG_KEYS = ['Journal Key', 'Band', 'Date', 'OfficialVenue', 'Venue', 'venue_id', 'Country', 'ArtistImages', 'SpotifyImageUrl', 'LineupImages'];
const SNAP_MAX_BYTES = 250000;
function snapshotOf(obj) {
    return JSON.parse(JSON.stringify(obj, (k, v) => {
        if (k === 'gigs') return undefined;
        if (k === 'ArtistImages' && Array.isArray(v)) return v.slice(0, 3);
        if (k === 'LineupImages' && Array.isArray(v)) return v.slice(0, 9);
        if (v && typeof v === 'object' && !Array.isArray(v) && ('Journal Key' in v || 'OfficialVenue' in v)) {
            const o = {};
            SNAP_GIG_KEYS.forEach(key => { if (v[key] != null) o[key] = v[key]; });
            return o;
        }
        return v;
    }));
}

// Collection photos are private storage paths; re-sign them for 30 days so the shared story can show them.
async function signCollectionForShare(col) {
    if (!col?.items?.length) return null;
    const items = col.items.slice(0, 60);
    const paths = [...new Set(items.map(i => i.photos?.[0]).filter(Boolean))];
    const urls = {};
    try {
        for (let i = 0; i < paths.length; i += 100) {
            const { data } = await supabase.storage.from('collection-photos').createSignedUrls(paths.slice(i, i + 100), 60 * 60 * 24 * 30);
            (data || []).forEach(x => { if (x.signedUrl) urls[x.path] = x.signedUrl; });
        }
    } catch (e) { console.warn('[Wrapped] share signing failed:', e?.message || e); }
    return {
        count: col.items.length,
        items: items.map(({ id, type, subtype, title, band_name, photos, hero_color }) => ({ id, type, subtype, title, band_name, photos: (photos || []).slice(0, 1), hero_color })),
        urls,
    };
}

async function ownerNameForShare() {
    try {
        const uid = window.currentUser?.id || (await supabase.auth.getSession()).data.session?.user?.id;
        if (!uid) return null;
        const { data, error } = await supabase.from('profiles').select('display_name, username').eq('id', uid).maybeSingle();
        if (error) console.warn('[Wrapped] owner name lookup failed:', error.message);
        return String(data?.display_name || data?.username || '').trim() || null;
    } catch (e) { console.warn('[Wrapped] owner name lookup failed:', e?.message || e); return null; }
}

// Left out on purpose (as in wrapped-card.js): buddies and the next show.
async function personalPayload(d, col) {
    const v = d.venue;
    const row = v ? (window.resolveVenue?.(v.gig) || null) : null;
    const info = row ? { city: row.city, country: row.country || row.nation, capacity: row.capacity, latitude: row.latitude ?? row.lat, longitude: row.longitude ?? row.lng } : null;
    const collection = await signCollectionForShare(col);
    const owner = await ownerNameForShare();
    const build = (caps) => snapshotOf({
        v: 2, owner, year: d.year, shows: d.shows, artists: d.artists, venues: d.venues, prevArtists: d.prevArtists,
        top: d.top, venue: v ? { ...v, info } : null,
        months: d.months, busiestIdx: d.busiestIdx, busiestCount: d.busiestCount,
        monthArtists: d.monthArtists.slice(0, caps.month),
        artistList: d.artistList.slice(0, caps.headliners),
        actList: d.actList.filter(a => imgList(a.gig).length).slice(0, caps.acts),
        firstTimerList: d.firstTimerList.slice(0, caps.fresh), firstTimerCount: (d.firstTimerCount ?? d.firstTimerList.length),
        spreadTotal: d.artists,
        collection: collection ? { ...collection, items: collection.items.slice(0, caps.items) } : null,
    });
    let out;
    for (const caps of [{ month: 12, headliners: 40, acts: 80, fresh: 24, items: 60 }, { month: 8, headliners: 24, acts: 40, fresh: 12, items: 30 }, { month: 6, headliners: 12, acts: 20, fresh: 6, items: 20 }]) {
        out = build(caps);
        if (new TextEncoder().encode(JSON.stringify(out)).length <= SNAP_MAX_BYTES) break;
    }
    return out;
}

async function tryCopy(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}
async function copyShareLink(url) {
    if (await tryCopy(url)) window.showToast?.('Link copied', 'success');
    else window.prompt('Copy this link', url);
}

// Returns the share URL (or null). The button turns into "Copy link" with a "Revoke" beside it.
async function publishToWrappedPage(build, btn, onRevoked, band) {
    const label = btn?.textContent;
    if (btn) { btn.disabled = true; btn.textContent = 'Publishing…'; }
    try {
        const { year, payload } = await build();
        const { data: token, error } = await supabase.rpc(band ? 'save_wrapped_band_share' : 'save_wrapped_share', { ...(band && { p_band: band }), p_year: year, p_payload: payload });
        if (error || !token) throw error || new Error('no token returned');
        // Via the share Worker, which gives chat apps a preview of this story and sends people on to wrapped.html
        const url = SHARE_BASE ? `${SHARE_BASE}/w/${token}` : new URL(`wrapped.html?t=${token}`, document.baseURI).href;
        window.showToast?.((await tryCopy(url)) ? 'Published — link copied' : 'Published — tap Copy link', 'success');
        if (btn) {
            btn.disabled = false; btn.textContent = 'Copy link';
            btn.insertAdjacentHTML('afterend', pillGhost('Revoke', 'data-act="revoke"'));
            const rb = btn.nextElementSibling;
            rb.addEventListener('click', async () => {
                rb.disabled = true;
                const { error: rerr } = await supabase.rpc(band ? 'revoke_wrapped_band_share' : 'revoke_wrapped_share', { ...(band && { p_band: band }), p_year: year });
                if (rerr) { rb.disabled = false; window.showToast?.('Couldn’t revoke — try again', 'error'); return; }
                rb.remove(); btn.textContent = label;
                window.showToast?.('Link revoked', 'success');
                onRevoked?.();
            });
        }
        window.track?.('wrapped_published', { year });
        return url;
    } catch (e) {
        console.warn('[Wrapped] publish failed:', e?.message || e);
        const m = e?.message || '';
        window.showToast?.(/not allowed|not signed in/i.test(m) ? 'Admins only' : /bad payload/i.test(m) ? 'Snapshot too large to publish' : 'Couldn’t publish — try again', 'error');
        if (btn) { btn.disabled = false; btn.textContent = label; }
        return null;
    }
}
const pillGhost = (label, attrs = '') => `<button type="button" ${attrs} style="background:transparent;color:#fff;border:2px solid rgba(255,255,255,.8);border-radius:999px;padding:12px 24px;font-size:14px;font-weight:900;letter-spacing:.04em;text-transform:uppercase;cursor:pointer;margin:6px 8px 0 0">${label}</button>`;

// How many songs share the top play count. Common: a band's staples are often all played at every show.
// topTied counts the whole year; older shared links don't have it, so fall back to the top five we do have.
const tiedAtTop = (sg) => Math.max(Number(sg.topTied) || 0, sg.top.filter(s => s.n === sg.top[0].n).length);

function bandCardSpec(d) {
    const lines = [];
    if (d.busiestCount > 0) lines.push(`Busiest month: ${MONTHS_FULL[d.busiestIdx]} · ${plural(d.busiestCount, 'show')}`);
    if (d.songs?.top?.[0]) lines.push(`Most played: ${tiedAtTop(d.songs) > 1 ? `${tiedAtTop(d.songs)} songs tied` : d.songs.top[0].name} · ${d.songs.top[0].n}×`);
    if (d.releases?.length) lines.push(plural(d.releases.length, 'new release') + ` in ${d.year}`);
    const third = d.fans?.visits > 0 ? { n: d.fans.visits, label: d.fans.visits === 1 ? 'fan visit' : 'fan visits' } : d.countries > 1 ? { n: d.countries, label: 'countries' } : { n: d.cities, label: d.cities === 1 ? 'city' : 'cities' };
    return {
        eyebrow: `${d.year} Wrapped`, title: `${d.band} live`,
        stats: [{ n: d.shows, label: d.shows === 1 ? 'show' : 'shows' }, { n: d.venues, label: d.venues === 1 ? 'venue' : 'venues' }, third],
        hero: { label: 'On the road', name: d.band, sub: '', img: d.image },
        lines,
    };
}

let _ctx = null;
let _prevFocus = null;
let _opening = false;

function injectStyles() {
    if (document.getElementById('wrapped-styles')) return;
    const s = document.createElement('style');
    s.id = 'wrapped-styles';
    s.textContent = `
      @keyframes wFadeUp{from{opacity:0;transform:translateY(18px)}to{opacity:1;transform:none}}
      @keyframes wNudge{0%,100%{transform:translateX(0)}25%{transform:translateX(-6px)}75%{transform:translateX(6px)}}
      #${OVERLAY_ID} .w-sr,#${OVERLAY_ID} .w-sr-btn:not(:focus-visible){position:absolute;width:1px;height:1px;padding:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
      #${OVERLAY_ID} .w-sr-btn:focus-visible{position:absolute;bottom:max(12px,env(safe-area-inset-bottom));z-index:3;background:#fff;color:#111827;border:0;border-radius:999px;padding:10px 16px;font-weight:800}
      #${OVERLAY_ID} .w-in{animation:wFadeUp .5s ease both;animation-delay:var(--d,0s)}
      #${OVERLAY_ID} .w-nudge{animation:wNudge .3s ease}
      #${OVERLAY_ID} button:focus-visible{outline:3px solid #fff;outline-offset:2px}
      @media (prefers-reduced-motion:reduce){#${OVERLAY_ID} .w-in,#${OVERLAY_ID} .w-nudge{animation:none}}`;
    document.head.appendChild(s);
}

// What a screen reader should hear for a piece of a slide: final numbers, image labels, no controls or decoration
function spokenText(node) {
    const read = (n) => {
        if (n.nodeType === 3) return n.textContent;
        if (n.nodeType !== 1 || n.hidden || n.tagName === 'BUTTON' || n.getAttribute('aria-hidden') === 'true' || n.hasAttribute('data-grid')) return '';
        if (n.hasAttribute('data-count')) return `${n.getAttribute('data-count')} `;
        if (n.getAttribute('role') === 'img') return `${n.getAttribute('aria-label') || ''}. `;
        if (n.tagName === 'IMG') return n.getAttribute('alt') ? `${n.getAttribute('alt')}. ` : '';
        const text = Array.from(n.childNodes, read).join('');
        if (/^(P|H2|DIV|TR)$/.test(n.tagName)) return `${text}. `;
        return /^(SPAN|TH|TD)$/.test(n.tagName) ? `${text} ` : text;
    };
    return read(node).replace(/\s+/g, ' ').replace(/ ([.,])/g, '$1').replace(/([.!?…:,])( ?\.)+/g, '$1').replace(/^[. ]+/, '').trim();
}

let _sayTimer = null;
function announce(text) {
    const live = document.getElementById('w-sr-live');
    if (!live) return;
    clearTimeout(_sayTimer);
    live.textContent = '';
    _sayTimer = setTimeout(() => { live.textContent = text; }, 150);   // rapid taps only announce the last slide
}

function renderSlide() {
    const { slides, index } = _ctx;
    const slide = slides[index];
    const overlay = document.getElementById(OVERLAY_ID);
    const stage = overlay.querySelector('#w-stage');
    removeMap();
    overlay.style.background = slide.bg;
    stage.innerHTML = slide.html(_ctx);
    stage.querySelectorAll('img').forEach(im => im.addEventListener('error', () => { im.style.visibility = 'hidden'; }));
    overlay.querySelectorAll('.w-seg').forEach((seg, i) => { seg.style.width = i <= index ? '100%' : '0%'; });
    countUp(stage);
    slide.after?.(stage, _ctx, index);
    noteProgress(index);
    overlay.querySelector('#w-prev').setAttribute('aria-disabled', String(index === 0));
    overlay.querySelector('#w-next').setAttribute('aria-disabled', String(index === slides.length - 1));
    announce(`Slide ${index + 1} of ${slides.length}. ${spokenText(stage)}`);
}

function go(dir) {
    const slide = _ctx.slides[_ctx.index];
    if (dir > 0 && slide.gate && !slide.gate(_ctx)) {
        const stage = document.getElementById('w-stage');
        stage.classList.remove('w-nudge'); void stage.offsetWidth; stage.classList.add('w-nudge');
        announce('Choose an answer before moving on.');
        return;
    }
    const next = _ctx.index + dir;
    if (next < 0 || next >= _ctx.slides.length) return;
    _ctx.index = next;
    renderSlide();
}

function onKey(e) {
    if (!_ctx) return;
    if (e.key === 'Tab' && !document.getElementById('col-collage-modal')?.offsetParent) {
        const els = [...document.getElementById(OVERLAY_ID).querySelectorAll('button:not([hidden])')];
        const i = els.indexOf(document.activeElement);
        e.preventDefault();
        els[(i + (e.shiftKey ? (i < 0 ? 0 : -1) : 1) + els.length) % els.length]?.focus();
        return;
    }
    if (e.key === 'Escape') closeWrapped();
    else if (e.key === 'ArrowRight') go(1);
    else if (e.key === 'ArrowLeft') go(-1);
}

// ─── COMPLETION TRACKING ─────────────────────────────────────────────────────
// Two events per story, not one per slide (track() writes a row to the events table):
//   wrapped_finish — the first time the viewer reaches the last slide
//   wrapped_close  — when they close it: the furthest slide reached, out of how many
// Opens are already logged (wrapped_open / wrapped_band_open), so finish ÷ open = completion rate, and
// wrapped_close.reached shows where people drop off. Closing the tab sends nothing, so treat
// wrapped_close as a sample. track() only logs signed-in users; anonymous shared-link viewers aren't counted.
const storyMeta = (ctx) => ({ kind: ctx.band || ctx.data?.kind === 'band' ? 'band' : 'personal', year: ctx.year,
                              ...(ctx.data?.band ? { band: ctx.data.band } : {}), shared: !!ctx.shared, total: ctx.slides.length });
function noteProgress(index) {
    if (!_ctx) return;
    _ctx.furthest = Math.max(_ctx.furthest || 0, index);
    if (index === _ctx.slides.length - 1 && !_ctx.finished) {
        _ctx.finished = true;
        window.track?.('wrapped_finish', storyMeta(_ctx));
    }
}

export function closeWrapped() {
    if (_ctx) window.track?.('wrapped_close', { ...storyMeta(_ctx), reached: (_ctx.furthest || 0) + 1, finished: !!_ctx.finished });
    removeMap();
    document.getElementById(OVERLAY_ID)?.remove();
    document.removeEventListener('keydown', onKey);
    document.body.style.overflow = '';
    _prevFocus?.focus?.();
    const bandRows = _ctx?.band ? _ctx.all : null;
    const wasShared = !!_ctx?.shared;
    _ctx = null;
    if (wasShared) { sharedEndScreen(); return; }
    // Re-render the banner so its copy switches to "watch again"
    if (bandRows) initBandWrappedBanner(bandRows);
    else if (window.journalData) initWrappedBanner(window.journalData);
}

const SWIPE_MIN_PX = 56;

// Swipe left = forward, right = back. Ignores pinches and anything starting in a scrollable grid or list.
function addSwipe(overlay) {
    let start = null;
    overlay.addEventListener('touchstart', (e) => {
        const t = e.touches[0];
        start = e.touches.length === 1 && !e.target.closest?.('[data-grid], [data-list]')
            ? { x: t.clientX, y: t.clientY } : null;
    }, { passive: true });
    overlay.addEventListener('touchcancel', () => { start = null; }, { passive: true });
    overlay.addEventListener('touchend', (e) => {
        const t = e.changedTouches[0];
        if (!start || !t) return;
        const dx = t.clientX - start.x, dy = t.clientY - start.y;
        start = null;
        if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) <= Math.abs(dy) * 1.2) return;
        e.preventDefault();   // stops the swipe also registering as a tap
        go(dx < 0 ? 1 : -1);
    }, { passive: false });
}

function mountStory(ctx, label) {
    document.getElementById(OVERLAY_ID)?.remove();
    _prevFocus = document.activeElement;
    _cardCache.clear();
    _ctx = ctx;

    const overlay = document.createElement('div');
    overlay.id = OVERLAY_ID;
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', label);
    overlay.style.cssText = 'position:fixed;inset:0;z-index:9999;color:#fff;overflow:hidden;font-family:inherit;user-select:none;-webkit-tap-highlight-color:transparent';
    overlay.innerHTML =
        `<div aria-hidden="true" style="position:absolute;top:max(12px,env(safe-area-inset-top));left:16px;right:16px;display:flex;gap:4px;z-index:2">` +
        _ctx.slides.map(() => `<div style="flex:1;height:3px;background:rgba(255,255,255,.3);border-radius:2px;overflow:hidden"><div class="w-seg" style="height:100%;width:0;background:#fff;transition:width .3s"></div></div>`).join('') + `</div>` +
        `<button id="w-close" type="button" aria-label="Close Wrapped" style="position:absolute;top:calc(max(12px,env(safe-area-inset-top)) + 14px);right:12px;z-index:3;background:rgba(0,0,0,.3);color:#fff;border:0;border-radius:999px;width:36px;height:36px;font-size:18px;cursor:pointer">✕</button>` +
        `<div id="w-stage" style="position:absolute;inset:0;display:flex;flex-direction:column;justify-content:center;padding:84px 28px 48px;max-width:560px;margin:0 auto;box-sizing:border-box"></div>` +
        `<button id="w-prev" type="button" class="w-sr-btn" style="left:16px">Previous slide</button>` +
        `<button id="w-next" type="button" class="w-sr-btn" style="right:16px">Next slide</button>` +
        `<div id="w-sr-live" class="w-sr" aria-live="polite" aria-atomic="true"></div>`;

    // Tap zones: left 30% = back, rest = forward. Buttons handle themselves.
    overlay.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        go(e.clientX / window.innerWidth < 0.3 ? -1 : 1);
    });
    overlay.querySelector('#w-close').addEventListener('click', closeWrapped);
    addSwipe(overlay);
    overlay.querySelector('#w-prev').addEventListener('click', () => go(-1));
    overlay.querySelector('#w-next').addEventListener('click', () => go(1));

    document.body.appendChild(overlay);
    document.body.style.overflow = 'hidden';
    // Toasts (e.g. "Link copied") must show above the story
    const tc = document.getElementById('toast-container');
    if (tc) tc.style.zIndex = '10002';
    document.addEventListener('keydown', onKey);
    renderSlide();
    overlay.querySelector('#w-close').focus();
}

export async function openWrapped(year, all = window.journalData) {
    if (_opening) return;
    year = year || seasonYear() || new Date().getFullYear();
    // Support/lineup act photos come from the artists table; usually prefetched by the banner, never hold the story up
    await Promise.race([loadActImages(year, all), new Promise(r => setTimeout(r, 2500))]);
    const data = computeWrapped(year, all);
    if (data.shows < MIN_SHOWS) {
        window.showToast?.(`Wrapped unlocks at ${MIN_SHOWS} shows in a year`, 'info');
        return;
    }
    _opening = true;
    try {
        // Usually already resolved (the banner prefetches); never hold the story up for long
        const col = await Promise.race([loadCollection(year), new Promise(r => setTimeout(() => r(null), 2500))]);

        injectStyles();
        markSeen(year);
        window.track?.('wrapped_open', { year });

        mountStory({ year, data, slides: buildSlides(data, col), index: 0, state: {} }, `${year} Wrapped`);
    } finally {
        _opening = false;
    }
}

// ═════════════════════════════════════════════════════════════════════════════
// BAND MODE WRAPPED
// A band's year in review for anyone viewing a band page. Built from what band mode
// already has: shows played (journalData), setlists (performances), GigList fan
// attendance (get_band_attendance), and releases (discogs_masters). Fans are counts
// only; named people (buddies) follow the same privacy rules as the Fans tab.
// ═════════════════════════════════════════════════════════════════════════════
const BAND_MIN_SHOWS    = 3;   // shows the band needs in the year to unlock its Wrapped…
const BAND_MIN_SETLISTS = 3;   // …and how many of them need a setlist (TV/radio don't count). Below this the story is too thin.
// Setlist count for the year, once loadBandExtras has the performances (null = not known yet)
const bandSetlistCount = (year, all, ex) => (Array.isArray(ex?.perfs) ? (computeBandWrapped(year, all, ex).songs?.shows || 0) : null);
// Same static-map Worker the Explorer share card uses (stats-share.js MAP_WORKER_URL) — keep the two in step
const MAP_WORKER_URL = 'https://static-map-worker.richard-lipscombe.workers.dev/';
// Cap the pins sent to the Worker (URL length) while keeping country spread: one venue per country per pass
function bandMarkers(points, max = 80) {
    if (!points.length) return '';
    let chosen = points;
    if (points.length > max) {
        const byCountry = new Map();
        points.forEach(p => { if (!byCountry.has(p.country)) byCountry.set(p.country, []); byCountry.get(p.country).push(p); });
        const buckets = [...byCountry.values()];
        chosen = [];
        for (let round = 0; chosen.length < max; round++) {
            const before = chosen.length;
            for (const b of buckets) { if (round < b.length) { chosen.push(b[round]); if (chosen.length >= max) break; } }
            if (chosen.length === before) break;
        }
    }
    return chosen.map(p => `${p.lat},${p.lng}`).join('|');
}
const bandSlug     = (band) => String(band).toLowerCase().replace(/[^a-z0-9]/g, '-');
const hasSeenBand  = (band, year) => { try { return !!localStorage.getItem(`giglist_wrapped_band_${bandSlug(band)}_${year}`); } catch { return false; } };
const markSeenBand = (band, year) => { try { localStorage.setItem(`giglist_wrapped_band_${bandSlug(band)}_${year}`, '1'); } catch { /* storage unavailable */ } };
const pastShows    = (all) => { const end = new Date(); end.setHours(23, 59, 59, 999); return (all || []).filter(g => g.Date && parseDate(g.Date) <= end); };

// Attendance: band.js already loads this (window._bandAttendance); fetch it ourselves if it hasn't landed yet.
async function bandAttendance(band) {
    const w = window._bandAttendance;
    if (w?.byKey?.size) return w;
    try {
        const { data, error } = await supabase.rpc('get_band_attendance', { p_band: band });
        if (error || !data) return null;
        const att = { byKey: new Map(), people: {}, canTag: !!w?.canTag };
        data.forEach(r => att.byKey.set(r.journal_key, { count: r.attendee_count || 0, buddyIds: r.buddy_ids || [], mine: !!r.i_was_there }));
        const ids = [...new Set(data.flatMap(r => r.buddy_ids || []))];
        if (ids.length) {
            const { data: profiles } = await supabase.rpc('get_profiles_by_ids', { user_ids: ids });
            (profiles || []).forEach(p => { att.people[p.id] = p; });
        }
        return att;
    } catch (e) {
        console.warn('[Wrapped] band attendance failed:', e?.message || e);
        return null;
    }
}

// window.performanceData may have been loaded for other shows: reuse it only if it covers every show we need
function hasPerfsFor(keys) {
    const have = new Set((Array.isArray(window.performanceData) ? window.performanceData : []).map(p => p?.['Journal Key']));
    return keys.every(k => have.has(k));
}

// Band image, releases, setlists and attendance, fetched together and cached per band + year.
const _bandExtras = new Map();
function loadBandExtras(band, year, all) {
    const keys = pastShows(all).filter(g => [year, year - 1].includes(yearOf(g))).map(g => g['Journal Key']).filter(Boolean);
    // The shows are part of the key: band mode paints from cache first, then swaps in fresh rows
    const k = `${band}|${year}|${keys.length}|${hash([...keys].sort().join('|'))}`;
    if (_bandExtras.has(k)) return _bandExtras.get(k);
    const p = (async () => {
        const out = { image: '', masters: [], perfs: [], att: null };
        await Promise.all([
            (async () => {
                try {
                    const { data: artist } = await supabase.from('artists').select('id, name, spotify_image_url').eq('name', band).maybeSingle();
                    out.image = cleanUrl(artist?.spotify_image_url);
                    if (artist?.id != null) {
                        const { data: ms } = await supabase.from('discogs_masters')
                            .select('discogs_master_id, title, year, thumb, cover_url, kind, promo, hidden')
                            .eq('artist_id', artist.id);
                        out.masters = (ms || []).filter(m => !m.hidden && !m.promo && Number(m.year) > 0);
                    }
                } catch (e) { console.warn('[Wrapped] band artist/releases failed:', e?.message || e); }
            })(),
            (async () => {
                try {
                    if (!keys.length) return;
                    out.perfs = hasPerfsFor(keys)
                        ? window.performanceData
                        : await loadPerformances(keys, window.allVenues || {});
                } catch (e) {
                    console.warn('[Wrapped] band setlists failed:', e?.message || e);
                    out.perfs = null;          // "couldn't load", not "this band has no setlists"
                    _bandExtras.delete(k);     // allow a retry next time
                }
            })(),
            (async () => { out.att = await bandAttendance(band); })(),
        ]);
        return out;
    })();
    _bandExtras.set(k, p);
    p.catch(() => _bandExtras.delete(k));
    return p;
}

// ─── SAME-DAY DUPLICATES (band mode) ─────────────────────────────────────────
// setlist.fm often lists ONE real show twice — a festival under both its site and
// a stage, or a venue under its old and new name — and the band archive keeps a
// journal row for each, so the show would count twice (shows, timeline, song
// tallies). Rows on the same date are merged when their setlists match (80%+ of
// songs in common). Different setlists = genuinely different shows (a radio
// session and the arena show), so both are kept. A row with no setlist is never
// merged: without songs to compare we can't tell.
// Kept row: the one fans tagged themselves at, then a real venue over a "… Stage"
// row, then the fuller setlist.
const _songKeyOf = (t) => { const s = String(t).toLowerCase().trim(); return s.replace(/[^\p{L}\p{M}\p{N}]+/gu, '') || s; };

function mergeSameDayDupes(shows, ex, band) {
    if (!Array.isArray(ex?.perfs) || !ex.perfs.length) return shows;   // no setlists loaded: can't compare
    const bandKey = normalizeArtist(band);
    const songsOf = new Map();                                          // journal key -> Set of song keys
    ex.perfs.forEach(p => {
        if (normalizeArtist(p.Artist) !== bandKey) return;
        const raw = String(p.Setlist || '').trim();
        if (!raw || /^[A-Z]+(_[A-Z]+)+$/.test(raw)) return;             // NOT_FOUND / NO_SONGS_LISTED
        const set = new Set(raw.split('|').map(_songKeyOf).filter(Boolean));
        if (set.size) songsOf.set(p['Journal Key'], set);
    });
    const sameSetlist = (a, b) => {
        let shared = 0;
        a.forEach(k => { if (b.has(k)) shared++; });
        return shared / (a.size + b.size - shared) >= 0.8;              // Jaccard similarity
    };
    const fans    = (g) => ex.att?.byKey?.get(g['Journal Key'])?.count ?? 0;
    const isStage = (g) => /\bstage\b/i.test(g.OfficialVenue || g.Venue || '');
    const size    = (g) => songsOf.get(g['Journal Key'])?.size ?? 0;

    const byDate = new Map();
    shows.forEach(g => { if (!byDate.has(g.Date)) byDate.set(g.Date, []); byDate.get(g.Date).push(g); });

    const drop = new Set();
    byDate.forEach(group => {
        if (group.length < 2) return;
        const kept = [];
        group.filter(g => songsOf.has(g['Journal Key']))
            .sort((a, b) => fans(b) - fans(a) || Number(isStage(a)) - Number(isStage(b)) || size(b) - size(a))
            .forEach(g => {
                const twin = kept.find(k => sameSetlist(songsOf.get(k['Journal Key']), songsOf.get(g['Journal Key'])));
                if (twin) drop.add(g); else kept.push(g);
            });
    });
    return drop.size ? shows.filter(g => !drop.has(g)) : shows;
}

function computeBandWrapped(year, all, ex = {}) {
    const _past = pastShows(all);
    const done = mergeSameDayDupes(_past, ex, window.currentArtist || _past[0]?.Band || '');
    const gigs = done.filter(g => yearOf(g) === year);
    const prev = done.filter(g => yearOf(g) === year - 1);
    const band = window.currentArtist || gigs[0]?.Band || '';
    const vkey = (g) => (window.venueKey ? window.venueKey(g) : (g.OfficialVenue || g.Venue || ''));

    // Where and when. resolveVenue gives { lat, lng, city, country, capacity } with 'Unknown …' placeholders
    const unknown = (v) => !v || /^unknown/i.test(String(v));
    const venues = new Map(), cities = new Map(), countries = new Set(), months = Array(12).fill(0);
    const venueOf = new Map();   // journal key -> venue entry
    gigs.forEach(g => {
        const m = monthIdx(g);
        if (m >= 0 && m < 12) months[m]++;
        const row = window.resolveVenue?.(g) || null;
        const k = vkey(g) || `show:${g['Journal Key']}`;
        const lat = Number(row?.lat ?? row?.latitude), lng = Number(row?.lng ?? row?.longitude);
        const okGeo = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat !== 0 || lng !== 0);
        const country = [row?.nation, row?.country, g.Country].map(v => String(v || '').trim()).find(v => !unknown(v)) || '';
        const e = venues.get(k) || {
            key: k, name: g.OfficialVenue || g.Venue || 'Unknown venue', shows: 0,
            city: unknown(row?.city) ? '' : row.city, country,
            lat: okGeo ? lat : null, lng: okGeo ? lng : null,
            cap: Number(String(row?.capacity ?? '').replace(/,/g, '')) || 0,
        };
        e.shows++; venues.set(k, e); venueOf.set(g['Journal Key'], e);
        if (e.city) cities.set(e.city, (cities.get(e.city) || 0) + 1);
        if (country) countries.add(country);
    });
    const venueList = [...venues.values()];
    const topCities = [...cities.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 6).map(([name, n]) => ({ name, n }));
    const biggest = venueList.filter(v => v.cap > 0).sort((a, b) => b.cap - a.cap)[0] || null;
    const pins = venueList.filter(v => v.lat != null).map(v => ({ lat: v.lat, lng: v.lng, country: v.country || '__unknown__' }));
    const busiestCount = Math.max(...months, 0);
    const busiestIdx = months.indexOf(busiestCount);
    const busiestShows = gigs.filter(g => monthIdx(g) === busiestIdx)
        .sort((a, b) => parseDate(a.Date) - parseDate(b.Date))
        .map(g => { const v = venueOf.get(g['Journal Key']) || {}; return { date: g.Date, venue: v.name || g.OfficialVenue || g.Venue || '', city: v.city || '', country: v.country || '', lat: v.lat ?? null, lng: v.lng ?? null, fans: ex.att?.byKey?.get(g['Journal Key'])?.count ?? 0 }; });

    // Setlists (only this band's own sets), one entry per show, oldest first.
    // TV / radio / studio appearances are pulled out: they're short, one-off sets that would skew the
    // "most played", opener/closer and "missing" stats, so the slide calls them out separately instead.
    const MEDIA_VENUE = /\b(today show|apple music|radio)\b/i;   // fallback for rows with no Type set
    const kindOf = (g) => {
        const t = String(deriveType(g) || '').toLowerCase();
        if (/\b(tv|television|radio|session|broadcast|stream|podcast)\b/.test(t)) return 'media';
        if (/festival/.test(t) || g['Festival?'] === 'Y') return 'festival';
        if (/headline/.test(t)) return MEDIA_VENUE.test(g.OfficialVenue || g.Venue || '') ? 'media' : 'headline';
        return 'other';
    };
    const keys = new Set(gigs.map(g => g['Journal Key']).filter(Boolean));
    const gigByKey = new Map(gigs.map(g => [g['Journal Key'], g]));
    const bandKey = normalizeArtist(band);
    const songKey = (t) => { const s = String(t).toLowerCase().trim(); return s.replace(/[^\p{L}\p{M}\p{N}]+/gu, '') || s; };   // "Aint" vs "Ain't" count as one song
    const allSets = [], seenShows = new Set();
    (ex.perfs || []).forEach(p => {
        const jk = p['Journal Key'];
        if (!keys.has(jk) || seenShows.has(jk) || normalizeArtist(p.Artist) !== bandKey) return;
        const raw = String(p.Setlist || '').trim();
        if (!raw || /^[A-Z]+(_[A-Z]+)+$/.test(raw)) return;           // NOT_FOUND / NO_SONGS_LISTED
        const list = raw.split('|').map(x => x.trim()).filter(Boolean);
        if (!list.length) return;
        seenShows.add(jk);
        const gig = gigByKey.get(jk);
        allSets.push({ gig, songs: list, kind: kindOf(gig) });
    });
    allSets.sort((a, b) => parseDate(a.gig.Date) - parseDate(b.gig.Date));
    const sets = allSets.filter(s => s.kind !== 'media');
    const sortedGigs = [...gigs].sort((a, b) => parseDate(a.Date) - parseDate(b.Date));
    const timeline = sortedGigs.map(kindOf);
    const media = sortedGigs.filter(g => kindOf(g) === 'media').map(g => {
        const st = allSets.find(x => x.gig === g);
        return { date: g.Date, venue: g.OfficialVenue || g.Venue || 'TV / radio', songs: st ? st.songs : [] };
    });
    const tally = new Map(), openers = new Map(), closers = new Map();
    const bump = (m, name) => { const k = songKey(name); const e = m.get(k) || { name, n: 0 }; e.n++; m.set(k, e); };
    sets.forEach((st, i) => {
        const seen = new Set();
        st.songs.forEach(name => {
            const k = songKey(name);
            if (!k || seen.has(k)) return;
            seen.add(k);
            const e = tally.get(k) || { name, n: 0, at: [] };
            e.n++; e.at.push(i); tally.set(k, e);
        });
        bump(openers, st.songs[0]); bump(closers, st.songs[st.songs.length - 1]);
    });
    const byN = (a, b) => b.n - a.n || a.name.localeCompare(b.name);
    const ranked = [...tally.values()].sort(byN);
    const usual = (m) => { const t = [...m.values()].sort(byN)[0]; return t && t.n >= 2 ? { name: t.name, n: t.n } : null; };
    const lens = sets.map(s => s.songs.length).sort((a, b) => a - b);
    const median = lens.length ? lens[Math.floor(lens.length / 2)] : 0;
    const label = (st) => ({ date: st.gig.Date, venue: st.gig.OfficialVenue || st.gig.Venue || '', n: st.songs.length,
                             short: median >= 8 && st.songs.length < median * 0.6 });   // far shorter than usual = probably incomplete
    // Every opener / closer beyond the usual one, rarest first. Each carries the night it happened
    // (only meaningful for n = 1). Short sets are skipped: an incomplete setlist.fm entry can be
    // missing its real first or last song, so it would name the wrong one.
    const bookendLists = (usualOpener, usualCloser) => {
        const tallyEnds = (pick) => {
            const m = new Map();
            sets.forEach(st => {
                if (label(st).short) return;
                const name = pick(st.songs), k = songKey(name);
                if (!k) return;
                const e = m.get(k) || { name, n: 0, date: st.gig.Date, venue: st.gig.OfficialVenue || st.gig.Venue || '' };
                e.n++; m.set(k, e);
            });
            return m;
        };
        const others = (m, usualOne) => [...m.values()]
            .filter(e => !usualOne || songKey(e.name) !== songKey(usualOne.name))
            .sort((a, b) => a.n - b.n || parseDate(a.date) - parseDate(b.date));
        const o = tallyEnds(s => s[0]), c = tallyEnds(s => s[s.length - 1]);
        const oo = others(o, usualOpener), cc = others(c, usualCloser);
        return {
            openerCount: o.size, closerCount: c.size,
            otherOpenerCount: oo.length, otherCloserCount: cc.length,
            otherOpeners: oo.slice(0, 12), otherClosers: cc.slice(0, 12),
        };
    };
    const lenByKind = {};
    allSets.forEach(st => { const e = lenByKind[st.kind] || (lenByKind[st.kind] = { shows: 0, total: 0 }); e.shows++; e.total += st.songs.length; });
    Object.values(lenByKind).forEach(e => { e.avg = Math.round(e.total / e.shows); });
    const longestSet = sets.length ? sets.reduce((m, st) => (st.songs.length > m.songs.length ? st : m), sets[0]) : null;
    let songs = null;
    if (sets.length) {
        const top = ranked[0];
        songs = {
            shows: sets.length, distinct: ranked.length, median,
            topTied: ranked.filter(s => s.n === top.n).length,
            top: ranked.slice(0, 5).map(({ name, n }) => ({ name, n })),
            once: ranked.filter(s => s.n === 1).map(s => ({ name: s.name, ...label(sets[s.at[0]]) })),
            everyNight: sets.length >= 3 ? ranked.filter(s => s.n === sets.length).map(s => s.name) : [],
            opener: usual(openers), closer: usual(closers),
            ...bookendLists(usual(openers), usual(closers)),
            longest: { n: longestSet.songs.length, date: longestSet.gig.Date, venue: longestSet.gig.OfficialVenue || longestSet.gig.Venue || '' },
            missed: sets.map((st, i) => ({ st, i })).filter(x => !top.at.includes(x.i)).map(x => label(x.st)),
        };
    }

    // GigList fans: counts and the viewer's own presence; names only for buddies the RPC already allows
    let fans = null;
    const att = ex.att;
    if (att?.byKey) {
        const sum = (rows) => rows.reduce((s, g) => s + (att.byKey.get(g['Journal Key'])?.count || 0), 0);
        let best = null, mine = 0;
        const buddyIds = new Set();
        gigs.forEach(g => {
            const a = att.byKey.get(g['Journal Key']);
            if (!a) return;
            if (a.count > (best?.count || 0)) best = { gig: g, count: a.count };
            (a.buddyIds || []).forEach(id => buddyIds.add(id));
            if (a.mine) mine++;
        });
        fans = {
            visits: sum(gigs), prevVisits: sum(prev), best, mine,
            buddies: [...buddyIds].map(id => att.people?.[id]).filter(Boolean)
                .map(p => ({ name: p.display_name || p.username || 'Buddy', avatar: cleanUrl(p.avatar_url) })),
        };
    }

    // The viewer's own year with this band: the shows they were at, the songs they heard there, and any
    // rarities they caught. Viewer-only — bandPayload leaves it out and bandFromSnapshot never rebuilds it.
    let you = null;
    if (att?.byKey && fans?.mine) {
        const mineGigs = sortedGigs.filter(g => att.byKey.get(g['Journal Key'])?.mine);
        const heard = new Map();
        mineGigs.forEach(g => (allSets.find(st => st.gig === g)?.songs || []).forEach(name => {
            const k = songKey(name);
            if (k && !heard.has(k)) heard.set(k, name);
        }));
        // Rare = in under a quarter of the year's setlists (needs 4+ setlists to mean anything)
        const rareMax = sets.length >= 4 ? Math.max(1, Math.floor(sets.length / 4)) : 0;
        const rarities = [...heard.keys()].map(k => tally.get(k)).filter(e => e && e.n <= rareMax)
            .sort((a, b) => a.n - b.n || a.name.localeCompare(b.name)).map(e => ({ name: e.name, n: e.n }));
        you = {
            shows: mineGigs.map(g => { const v = venueOf.get(g['Journal Key']) || {}; return { date: g.Date, venue: v.name || g.OfficialVenue || g.Venue || '', city: v.city || '', country: v.country || '' }; }),
            songs: heard.size, rarities,
        };
    }

    // Releases: new this year, plus round-number anniversaries of albums
    const kind = (m) => String(m.kind || '').toLowerCase();
    const rank = (m) => kind(m).includes('album') ? 0 : kind(m) === 'ep' ? 1 : 2;
    const shape = (m) => ({ title: m.title || 'Untitled', year: Number(m.year), cover: cleanUrl(m.cover_url) || cleanUrl(m.thumb), age: year - Number(m.year) });
    const masters = ex.masters || [];
    const releases = masters.filter(m => Number(m.year) === year)
        .sort((a, b) => rank(a) - rank(b) || String(a.title).localeCompare(String(b.title))).map(shape);
    const milestones = masters.filter(m => { const n = year - Number(m.year); return n > 0 && n % 5 === 0 && rank(m) === 0; })
        .sort((a, b) => Number(b.year) - Number(a.year)).map(shape).slice(0, 3);

    const end = new Date(); end.setHours(23, 59, 59, 999);
    const upcoming = (all || []).filter(g => g.Date && parseDate(g.Date) > end).sort((a, b) => parseDate(a.Date) - parseDate(b.Date))[0] || null;

    return {
        year, band, shows: gigs.length, prevShows: prev.length,
        venues: venueList.length, venueList, cities: cities.size, topCities, countries: countries.size, countryList: [...countries], pins, biggest,
        months, busiestIdx, busiestCount, busiestShows,
        songs, lenByKind, timeline, media, fans, you, releases, milestones, upcoming,
        image: ex.image || imgList(gigs[0])[0] || '',
        prevSets: setsFor(ex.perfs, prev.filter(g => kindOf(g) !== 'media'), a => normalizeArtist(a) === bandKey),
        sets: sets.map(st => ({ date: st.gig.Date, venue: st.gig.OfficialVenue || st.gig.Venue || '', city: venueOf.get(st.gig['Journal Key'])?.city || '', songs: st.songs })),
    };
}

// A question slide: the viewer picks an answer before moving on, then the answer replaces the choices.
// The pick is kept in ctx.state[stateKey], so going back shows the answer rather than asking again.
function quizSlide({ bg, stateKey, question, options, renderOption, answer }) {
    return {
        bg,
        gate: (ctx) => ctx.state[stateKey] !== undefined,
        html: () => question + `<div data-quiz>` +
            `<div class="w-in" style="--d:.45s">${options.map((o, i) => renderOption(o, `data-pick="${i}"`)).join('')}</div></div>`,
        after: (stage, ctx) => {
            const box = stage.querySelector('[data-quiz]');
            const show = (i) => { box.innerHTML = answer(options[i]) + `<p class="w-in" style="--d:.8s;font-size:12px;opacity:.7;margin-top:18px">Tap to continue</p>`; countUp(box); };
            if (ctx.state[stateKey] !== undefined) { show(ctx.state[stateKey]); return; }
            box.querySelectorAll('[data-pick]').forEach(b => b.addEventListener('click', () => {
                ctx.state[stateKey] = Number(b.dataset.pick);
                show(ctx.state[stateKey]);
                announce(spokenText(box));
                document.getElementById('w-next')?.focus();   // the choices have just gone
            }));
        },
    };
}
// Full-width answer button for long labels (song titles); pill() is for one-word answers
const choice = (label, attrs = '') => `<button type="button" ${attrs} style="display:block;width:100%;text-align:left;background:rgba(255,255,255,.14);color:#fff;border:2px solid rgba(255,255,255,.55);border-radius:16px;padding:14px 18px;font-size:16px;font-weight:800;cursor:pointer;margin:0 0 10px">${label}</button>`;

function buildBandSlides(d) {
    const slides = [];
    const s1 = (n) => (n === 1 ? '' : 's');
    const band = escapeHtml(d.band);
    const y = d.year, p = d.year - 1;
    const bandPic = (px) => d.image ? `<img class="w-in" src="${escapeHtml(d.image)}" alt="" width="${px}" height="${px}" style="--d:0s;width:${px}px;height:${px}px;border-radius:50%;object-fit:cover;border:3px solid #fff;margin:0 0 14px">` : '';

    // 1. Intro — the band's picture sits above the text (never behind it, per Spotify's artwork rules).
    // With a previous year to compare, the show count is held back for the "more or fewer?" question.
    const askShows = d.prevShows > 0;
    slides.push({
        bg: 'linear-gradient(160deg,#4338ca,#7c3aed 60%,#db2777)',
        html: () => bandPic(askShows ? 120 : 88) + eyebrow(`${d.band} · ${y}`) +
            (askShows
                ? headline(`${band}’s ${y}, wrapped.`, .05) + sub('Every show, setlist and song, from the GigList archive.', .25)
                : headline(`${band} played`, .05) + bigNum(d.shows) + sub(`show${s1(d.shows)} in ${y}.`)) +
            (d.shared || askShows ? sub('Tap to continue.', .8) : ''),
    });

    // 1b. More, fewer or the same shows than last year? The answer is this year's count.
    if (askShows) {
        const diff = d.shows - d.prevShows;
        const actual = diff > 0 ? 'more' : diff < 0 ? 'fewer' : 'same';
        slides.push(quizSlide({
            bg: 'linear-gradient(160deg,#92400e,#d97706 70%,#f59e0b)',
            stateKey: 'bandShows',
            question: eyebrow('Throwback') +
                headline(`In ${p} ${band} played <u style="text-decoration-thickness:3px">${d.prevShows}</u> show${s1(d.prevShows)}.`) +
                sub(`In ${y}… more, fewer or the same?`, .3),
            options: [{ v: 'more', label: 'More' }, { v: 'same', label: 'Same' }, { v: 'fewer', label: 'Fewer' }],
            renderOption: (o, attrs) => pill(o.label, attrs),
            answer: (o) =>
                `<p class="w-in" style="--d:0s;font-size:22px;font-weight:900;margin:0 0 4px">${o.v === actual ? 'Called it.' : 'Not quite.'}</p>` +
                bigNum(d.shows, .1) +
                sub(`show${s1(d.shows)} in ${y} · ${actual === 'same' ? `the same as ${p}` : `${diff > 0 ? '+' : ''}${diff} on ${p}`}`, .25),
        }));
    }

    // 1c. Your year with the band — for a signed-in fan who was at any of the shows. It's the part of the
    //     story about the viewer rather than the band, so it comes early. Everyone else (and shared links)
    //     gets the GigList fans count here instead.
    const f = d.fans, me = !d.shared && d.you?.shows?.length ? d.you : null;
    if (me || (f && f.visits > 0)) {
        const diff = f ? f.visits - f.prevVisits : 0;
        const trend = f && f.prevVisits > 0 ? chip(diff === 0 ? `Same as ${p}` : `${diff > 0 ? 'Up' : 'Down'} ${Math.round(Math.abs(diff) / f.prevVisits * 100)}% on ${p}`) : '';
        const best = f?.best ? chip(`Best attended: ${f.best.gig.OfficialVenue || f.best.gig.Venue || 'one show'}, ${formatDayMonth(f.best.gig.Date) || f.best.gig.Date} (${plural(f.best.count, 'fan')})`) : '';
        const buddyRow = f?.buddies?.length
            ? sub(me ? 'Your buddies were there too.' : 'Your buddies were there.', .7) +
              `<div class="w-in" role="img" aria-label="${escapeHtml(f.buddies.map(b => b.name).join(', '))}" style="--d:.8s;display:flex;align-items:center;margin:6px 0 10px">` +
              f.buddies.slice(0, 8).map((b, i) => `<span title="${escapeHtml(b.name)}" style="margin-left:${i ? -10 : 0}px">${buddyAvatar(b, '40px', '15px')}</span>`).join('') +
              (f.buddies.length > 8 ? `<span style="margin-left:8px;font-size:13px;font-weight:800">+${f.buddies.length - 8}</span>` : '') + `</div>`
            : '';
        const chipRow = (list, delay) => list.filter(Boolean).length ? `<div class="w-in" style="--d:${delay}s;display:flex;flex-wrap:wrap;gap:8px;margin:8px 0 4px">${list.join('')}</div>` : '';
        slides.push(me ? {
            bg: 'linear-gradient(160deg,#be185d,#7c3aed 60%,#4338ca)',
            html: () => {
                const max = window.innerHeight < 620 ? 3 : 4;   // small phones with the browser bars showing
                const rows = me.shows.slice(0, max).map(x =>
                    `<p style="font-size:14px;font-weight:800;line-height:1.3;margin:0 0 6px">${countryToFlag(x.country) || '🎟️'} ${escapeHtml(formatDayMonth(x.date))} · ${escapeHtml(x.venue)}${x.city ? `<span style="opacity:.75">, ${escapeHtml(x.city)}</span>` : ''}</p>`).join('') +
                    (me.shows.length > max ? `<p style="font-size:12px;opacity:.75;margin:0">+${me.shows.length - max} more</p>` : '');
                const once = me.rarities.filter(r => r.n === 1);
                return eyebrow(`Your ${d.band} year`) +
                    headline(me.shows.length === d.shows
                        ? `You were at ${d.shows === 1 ? 'their only show' : `all ${d.shows} shows`}.`
                        : `You were at ${me.shows.length} of ${d.shows} shows.`, .05) +
                    `<div class="w-in" style="--d:.25s;margin:4px 0 10px">${rows}</div>` +
                    (me.songs ? sub(`You heard <b>${me.songs}</b> different song${s1(me.songs)}${once.length ? `, including <b>${plural(once.length, 'one-off')}</b> they played nowhere else this year` : ''}.`, .45) : '') +
                    (me.rarities.length ? chipRow(me.rarities.slice(0, max === 3 ? 2 : 5).map(r => chip(`${r.name} · ${r.n === 1 ? 'only play' : `${r.n} shows`}`)), .55) : '') +
                    buddyRow +
                    (f?.visits > 0 && max > 3 ? sub(`${plural(f.visits, 'show visit')} logged by GigList fans in ${y}.`, .9) : '');
            },
        } : {
            bg: 'linear-gradient(160deg,#1e3a8a,#4f46e5 60%,#7c3aed)',
            html: () => eyebrow('GigList fans') + bigNum(f.visits) + sub(`show visit${s1(f.visits)} logged by GigList fans in ${y}.`, .3) +
                chipRow([trend, best], .4) + buddyRow,
        });
    }

    // 2. On the road — the Explorer card as a slide: static map with a pin per venue, counts, flags
    if (d.venues > 0) {
        const markers = bandMarkers(d.pins);
        const mapUrl = markers ? `${MAP_WORKER_URL}?markers=${encodeURIComponent(markers)}&size=640x640` : '';
        const flags = d.countryList.map(c => countryToFlag(c)).filter(Boolean);
        const noFlag = d.countryList.filter(c => !countryToFlag(c));   // not in utils.js's country map: show the name rather than silently drop it
        const stat = (n, label, delay) => `<div class="w-in" style="--d:${delay}s;flex:1;text-align:center"><p data-count="${n}" style="font-size:clamp(36px,11vw,52px);font-weight:900;line-height:1;margin:0;letter-spacing:-.03em">0</p><p style="font-size:10px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;opacity:.75;margin:4px 0 0">${label}</p></div>`;
        const stats = [stat(d.venues, d.venues === 1 ? 'Venue' : 'Venues', .3), d.cities ? stat(d.cities, d.cities === 1 ? 'City' : 'Cities', .35) : '', d.countries ? stat(d.countries, d.countries === 1 ? 'Country' : 'Countries', .4) : ''].join('');
        const facts = [d.topCities[0]?.n > 1 ? `Most visited: ${d.topCities[0].name} ×${d.topCities[0].n}` : '',
            d.biggest ? `Biggest room: ${d.biggest.name} (${formatCapacity(d.biggest.cap)} cap.)` : ''].filter(Boolean).join(' · ');
        slides.push({
            bg: 'linear-gradient(160deg,#0f172a,#1e3a8a)',
            html: () => eyebrow('On the road') +
                (mapUrl ? `<div class="w-in" style="--d:.15s;width:min(100%,40vh,360px);aspect-ratio:1;margin:8px auto 14px;border-radius:20px;overflow:hidden;background:rgba(255,255,255,.08)"><img data-road-map src="${escapeHtml(mapUrl)}" alt="Map of ${d.venues} venues" style="width:100%;height:100%;object-fit:cover;display:block"></div>` : '') +
                `<div style="display:flex;gap:8px">${stats}</div>` +
                (flags.length ? `<p class="w-in" style="--d:.5s;font-size:28px;line-height:1.3;margin:12px 0 0;text-align:center;letter-spacing:.08em">${flags.join(' ')}</p>` : '') +
                (noFlag.length ? `<div class="w-in" style="--d:.55s;display:flex;flex-wrap:wrap;justify-content:center;gap:6px;margin-top:8px">${noFlag.map(c => chip(c)).join('')}</div>` : '') +
                (facts ? sub(escapeHtml(facts), .6) : ''),
            after: (stage) => {   // if the map can't load, drop the empty frame rather than show a blank square
                stage.querySelector('[data-road-map]')?.addEventListener('error', (e) => e.target.parentElement?.remove());
            },
        });
    }

    // 3. The year in shows — what kinds of shows they were, and how long the sets ran
    if (d.shows >= 2) {
        const KIND = { headline: ['Headline', '#ffffff'], festival: ['Festival', '#fbbf24'], media: ['TV & radio', '#f472b6'], other: ['Other', '#93c5fd'] };
        const counts = {};
        d.timeline.forEach(k => { counts[k] = (counts[k] || 0) + 1; });
        const kinds = Object.keys(KIND).filter(k => counts[k]);
        const rows = kinds.map(k => {
            const len = d.lenByKind[k];
            return `<div style="display:flex;align-items:center;gap:12px;margin:0 0 12px"><i style="flex:none;width:16px;height:16px;border-radius:4px;background:${KIND[k][1]}"></i>` +
                `<span style="flex:1;font-size:17px;font-weight:800">${KIND[k][0]}</span>` +
                `<span style="font-size:26px;font-weight:900;line-height:1">${counts[k]}</span>` +
                `<span style="flex:none;min-width:86px;text-align:right;font-size:13px;font-weight:700;opacity:.85">${len ? `avg ${len.avg} songs` : ''}</span></div>`;
        }).join('');
        const lg = d.songs?.longest;
        const longestHtml = lg?.n ? sub(`Longest set: <b>${plural(lg.n, 'song')}</b>${lg.venue ? ` at ${escapeHtml(lg.venue)}` : ''}${formatDayMonth(lg.date) ? `, ${escapeHtml(formatDayMonth(lg.date))}` : ''}${d.songs.median ? ` · typical ${d.songs.median}` : ''}.`, .5) : '';
        const mediaHtml = d.media.length
            ? `<div class="w-in" style="--d:.6s;border:1px solid rgba(255,255,255,.35);border-radius:14px;padding:10px 12px;margin-top:14px"><p style="font-size:10px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;opacity:.8;margin:0 0 4px">📺 TV &amp; radio — kept out of the song stats</p>` +
              d.media.slice(0, 4).map(m => `<p style="font-size:12px;line-height:1.35;margin:0 0 3px"><b>${escapeHtml(m.venue)}</b> · ${escapeHtml(formatDayMonth(m.date))}${m.songs.length ? ` · ${escapeHtml(m.songs.slice(0, 4).join(' · ') + (m.songs.length > 4 ? ` · +${m.songs.length - 4} more` : ''))}` : ''}</p>`).join('') + `</div>`
            : '';
        slides.push({
            bg: 'linear-gradient(160deg,#064e3b,#0d9488)',
            html: () => eyebrow('The year in shows') + headline('Show by show.') +
                `<div class="w-in" style="--d:.25s;display:flex;gap:2px;margin:6px 0 16px" role="img" aria-label="${escapeHtml(kinds.map(k => `${counts[k]} ${KIND[k][0]}`).join(', '))}">` +
                d.timeline.map(k => `<span style="flex:1;height:22px;border-radius:2px;background:${KIND[k][1]}"></span>`).join('') + `</div>` +
                `<div class="w-in" style="--d:.4s">${rows}</div>` + longestHtml + mediaHtml,
        });
    }

    // 4+. Song reveals — one simple fact per slide
    if (d.songs && d.songs.shows >= 2) {
        const sg = d.songs, top = sg.top[0];
        const meter = (n) => `<div class="w-in" style="--d:.45s;height:10px;border-radius:5px;background:rgba(255,255,255,.22);margin:18px 0 8px"><div style="height:100%;width:${Math.round(n / sg.shows * 100)}%;background:#fff;border-radius:5px"></div></div>`;
        const reveal = (bg, label, name, line, extra = '') =>
            slides.push({ bg, html: () => eyebrow(label) + headline(escapeHtml(name), .1) + sub(line, .3) + extra });
        // Several songs often share the top count, so never name one of them as the single most played
        const tied = tiedAtTop(sg);
        const level = sg.top.slice(1).filter(s => s.n === top.n).slice(0, 2).map(s => escapeHtml(s.name));
        const levelMore = tied - 1 - level.length;
        const thenLine = tied > 1
            ? sub(`Level with ${levelMore > 0 ? `${level.join(', ')} and ${levelMore} more` : level.join(' and ')}.`, .6)
            : sg.top.length > 1 ? sub(`Then ${sg.top.slice(1, 3).map(s => `${escapeHtml(s.name)} (${s.n})`).join(' and ')}.`, .6) : '';
        // Two songs played less often to choose against → ask first (songs level with the answer are never options); otherwise just tell
        const rivals = sg.top.slice(1).filter(s => s.n < top.n);
        if (top.n >= 2 && sg.shows >= 3 && rivals.length >= 2) {
            const picks = [top, rivals[0], rivals[rivals.length > 2 ? 2 : 1]];
            const order = picks.map((s, i) => ({ s, h: hash(`${d.band}|${y}|${s.name}`) + i })).sort((a, b) => a.h - b.h).map(x => x.s);
            slides.push(quizSlide({
                bg: 'linear-gradient(160deg,#064e3b,#0d9488)',
                stateKey: 'bandTopSong',
                question: eyebrow('Most played') + headline(`Which of these did ${band} play most in ${y}?`) + sub('Tap your guess.', .25),
                options: order,
                renderOption: (s, attrs) => choice(escapeHtml(s.name), attrs),
                answer: (s) =>
                    `<p class="w-in" style="--d:0s;font-size:22px;font-weight:900;margin:0 0 8px">${s === top ? 'Called it.' : 'Not quite.'}</p>` +
                    headline(escapeHtml(top.name), .1) + sub(`At ${top.n} of ${sg.shows} shows.`, .25) + meter(top.n) + thenLine,
            }));
        } else if (top.n >= 2 && tied > 1) {
            reveal('linear-gradient(160deg,#064e3b,#0d9488)', 'Most played', `${tied} songs tied.`, `Each played at ${top.n} of ${sg.shows} shows.`, meter(top.n) +
                `<div class="w-in" style="--d:.6s;display:flex;flex-wrap:wrap;gap:8px;margin-top:14px">` +
                sg.top.filter(s => s.n === top.n).map(s => chip(s.name)).join('') + (tied > 5 ? chip(`+${tied - 5} more`) : '') + `</div>`);
        } else if (top.n >= 2) {
            reveal('linear-gradient(160deg,#064e3b,#0d9488)', 'Most played', top.name, `At ${top.n} of ${sg.shows} shows.`, meter(top.n) + thenLine);
        }
        // Openers and closers share a slide
        const bookend = (label, e, verb, delay) =>
            `<div class="w-in" style="--d:${delay}s;margin:0 0 26px"><p style="font-size:11px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;opacity:.75;margin:0 0 6px">${label}</p>` +
            `<p style="font-size:clamp(26px,7.5vw,38px);font-weight:900;line-height:1.08;letter-spacing:-.02em;margin:0">${escapeHtml(e.name)}</p>` +
            `<p style="font-size:15px;font-weight:600;opacity:.85;margin:6px 0 0">${verb} ${e.n} of ${sg.shows} shows.</p>` +
            `<div style="height:8px;border-radius:4px;background:rgba(255,255,255,.22);margin:10px 0 0"><div style="height:100%;width:${Math.round(e.n / sg.shows * 100)}%;background:#fff;border-radius:4px"></div></div></div>`;
        if (sg.opener || sg.closer) slides.push({
            bg: 'linear-gradient(160deg,#115e59,#0e7490)',
            html: () => eyebrow('First and last') +
                (sg.opener ? bookend('Usual opener', sg.opener, 'Opened', .1) : '') +
                (sg.closer ? bookend('Usual closer', sg.closer, 'Closed', .35) : ''),
        });
        // The rarer ones: every other opener and closer, rarest first, each with the night it happened
        const ends = (label, list, total, delay) => {
            if (!list?.length) return '';
            const chips = list.slice(0, 8).map(e => chip(e.n === 1 ? `${e.name} · ${formatDayMonth(e.date)}` : `${e.name} ×${e.n}`)).join('') +
                (total > 8 ? chip(`+${total - 8} more`) : '');
            return `<div class="w-in" style="--d:${delay}s;margin:0 0 22px"><p style="font-size:11px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;opacity:.75;margin:0 0 8px">${label}</p>` +
                `<div style="display:flex;flex-wrap:wrap;gap:8px">${chips}</div></div>`;
        };
        if (sg.otherOpeners?.length || sg.otherClosers?.length) slides.push({
            bg: 'linear-gradient(160deg,#134e4a,#0369a1)',
            html: () => eyebrow('Rarer openers and closers') + headline('Not always the same.') +
                sub(`${plural(sg.openerCount, 'different opener')} and ${plural(sg.closerCount, 'different closer')}. Rarest first.`, .25) +
                `<div style="height:14px"></div>` +
                ends('Also opened with', sg.otherOpeners, sg.otherOpenerCount, .4) +
                ends('Also closed with', sg.otherClosers, sg.otherCloserCount, .6),
        });
        if (sg.once.length) slides.push({
            bg: 'linear-gradient(160deg,#4c1d95,#7c3aed)',
            html: () => eyebrow('One-time appearances') + bigNum(sg.once.length) +
                sub(`${sg.once.length === 1 ? 'song' : 'songs'} played just once.`, .25) +
                `<div class="w-in" style="--d:.45s;display:flex;flex-wrap:wrap;gap:8px;margin-top:14px">` +
                sg.once.slice(0, 10).map(o => chip(`${o.name} · ${formatDayMonth(o.date)}`)).join('') +
                (sg.once.length > 10 ? chip(`+${sg.once.length - 10} more`) : '') + `</div>`,
        });
    }

    // 4. Busiest month — where those shows were (pin map), the shows themselves, and the year as bars
    if (d.shows >= 3 && d.busiestCount > 0) {
        const max = Math.max(...d.months, 1);
        const mk = bandMarkers(d.busiestShows.filter(x => x.lat != null).map(x => ({ lat: x.lat, lng: x.lng, country: x.country || '__unknown__' })));
        const mUrl = mk ? `${MAP_WORKER_URL}?markers=${encodeURIComponent(mk)}&size=640x640` : '';
        const showRows = d.busiestShows.slice(0, 4).map(x =>
            `<p style="font-size:13px;font-weight:700;line-height:1.3;margin:0 0 6px">${countryToFlag(x.country) || ''} ${escapeHtml(formatDayMonth(x.date))} · ${escapeHtml(x.venue)}${x.city ? `, ${escapeHtml(x.city)}` : ''}` +
            `${x.fans > 0 ? ` <span style="opacity:.75">· ${plural(x.fans, 'fan')}</span>` : ''}</p>`).join('') +
            (d.busiestShows.length > 4 ? `<p style="font-size:12px;opacity:.75;margin:0">+${d.busiestShows.length - 4} more</p>` : '');
        slides.push({
            bg: 'linear-gradient(160deg,#9f1239,#e11d48)',
            html: () => eyebrow('Busiest month') + headline(`${MONTHS_FULL[d.busiestIdx]}.`) +
                sub(`${plural(d.busiestCount, 'show')} in one month.`, .2) +
                `<div class="w-in" style="--d:.3s;display:flex;gap:12px;align-items:flex-start;margin:12px 0">` +
                (mUrl ? `<div style="flex:0 0 108px;width:108px;height:108px;border-radius:16px;overflow:hidden;background:rgba(255,255,255,.1)"><img data-month-map src="${escapeHtml(mUrl)}" alt="" style="width:100%;height:100%;object-fit:cover;display:block"></div>` : '') +
                `<div style="flex:1;min-width:0">${showRows}</div></div>` +
                `<div class="w-in" role="img" aria-label="${monthsLabel(d.months)}" style="--d:.45s;display:flex;align-items:flex-end;gap:6px;height:90px">` +
                d.months.map((c, i) => `<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;height:100%;justify-content:flex-end">` +
                    `<div style="width:100%;height:${Math.round((c / max) * 100)}%;min-height:${c ? 4 : 0}px;background:${i === d.busiestIdx ? '#fff' : 'rgba(255,255,255,.35)'};border-radius:4px"></div>` +
                    `<span style="font-size:9px;font-weight:800;opacity:.8">${MONTHS[i][0]}</span></div>`).join('') + `</div>`,
            after: (stage) => {
                stage.querySelector('[data-month-map]')?.addEventListener('error', (e) => e.target.parentElement?.remove());
            },
        });
    }

    // 6. Releases — new this year, or round-number anniversaries
    if (d.releases.length || d.milestones.length) {
        const covers = (list) => `<div class="w-in" style="--d:.3s;display:grid;grid-template-columns:repeat(${Math.min(list.length, 3)},1fr);gap:10px;margin:10px 0">` +
            list.slice(0, 6).map(m => `<div><div style="aspect-ratio:1;border-radius:10px;background:rgba(255,255,255,.15);overflow:hidden">` +
                (m.cover ? `<img src="${escapeHtml(m.cover)}" alt="" style="width:100%;height:100%;object-fit:cover">` : '') + `</div>` +
                `<p style="font-size:11px;font-weight:800;margin:5px 0 0;line-height:1.2">${escapeHtml(m.title)}</p></div>`).join('') + `</div>`;
        const mileChips = d.milestones.map(m => chip(`${m.title} turned ${m.age}`)).join('');
        slides.push({
            bg: 'linear-gradient(160deg,#78350f,#b45309 60%,#ea580c)',
            html: () => d.releases.length
                ? eyebrow('New music') + headline(`${plural(d.releases.length, 'release')} in ${d.year}.`) + covers(d.releases) +
                  (mileChips ? `<div class="w-in" style="--d:.5s;display:flex;flex-wrap:wrap;gap:8px">${mileChips}</div>` : '')
                : eyebrow('Milestones') + headline(`${escapeHtml(d.milestones[0].title)} turned ${d.milestones[0].age}.`) + covers(d.milestones) +
                  (d.milestones.length > 1 ? `<div class="w-in" style="--d:.5s;display:flex;flex-wrap:wrap;gap:8px">${mileChips}</div>` : ''),
        });
    }

    slides.push(...deepSlides(d, { eyebrow, headline, sub }));

    slides.push(...yearSlides(d, { eyebrow, headline, sub, chip }));

    // 7. Finale — the next show if there is one, and the two things a fan can do from here
    slides.push({
        bg: 'linear-gradient(160deg,#4338ca,#7c3aed 60%,#db2777)',
        html: () => {
            if (d.shared) return eyebrow(`${d.band} · ${d.year}`) + headline('Which shows were yours?') + sub('Keep your own gig history on GigList.', .25) +
                `<div class="w-in" style="--d:.4s;margin-top:14px">${pill('Sign up to GigList', 'data-act="open"')}</div>`;
            const up = d.upcoming;
            const canTag = !!window._bandAttendance?.canTag;
            return eyebrow(`${d.band} · ${d.year}`) +
                (up ? headline('Next up.') + sub(`${escapeHtml(up.OfficialVenue || up.Venue || '')} · ${escapeHtml(up.Date)}`, .25)
                    : headline('Were you there?') + sub(canTag ? 'Tag the shows you saw and add them to your journal.' : 'Meet the fans who were.', .25)) +
                `<div class="w-in" style="--d:.5s;margin-top:14px">` +
                (up ? pill('View show', 'data-act="view"') : '') +
                (canTag ? pill('Tag my shows', 'data-act="tag"') : '') + pill('Meet the fans', 'data-act="fans"') +
                pill('Share this year', 'data-act="share-year"') +
                pillGhost('Publish to Wrapped page', 'data-act="publish" hidden') + `</div>`;
        },
        after: (stage) => {
            stage.querySelector('[data-act="open"]')?.addEventListener('click', () => { location.href = new URL('./', document.baseURI).href; });
            if (d.shared) return;
            revealAdminButton(stage);
            const pub = stage.querySelector('[data-act="publish"]');
            let shareUrl = null;
            pub?.addEventListener('click', async () => {
                if (shareUrl) { await copyShareLink(shareUrl); return; }
                shareUrl = await publishToWrappedPage(async () => ({ year: d.year, payload: bandPayload(d) }), pub, () => { shareUrl = null; }, d.band);
            });
            const card = () => prepareCard(`band|${d.band}|${d.year}`, bandCardSpec(d));
            card();   // ready before the tap
            stage.querySelector('[data-act="share-year"]')?.addEventListener('click', () =>
                shareCard(card(), { title: `${d.band} in ${d.year}`, text: `${d.band} in ${d.year} #GigList`, filename: `giglist-wrapped-${bandSlug(d.band)}-${d.year}.png` }));
            stage.querySelector('[data-act="view"]')?.addEventListener('click', () => {
                const key = d.upcoming?.['Journal Key']?.toString().trim();
                closeWrapped();
                if (key) window.viewGigDetails?.(key);
            });
            stage.querySelector('[data-act="tag"]')?.addEventListener('click', () => { closeWrapped(); window.switchBandView?.('gigs'); });
            stage.querySelector('[data-act="fans"]')?.addEventListener('click', () => { closeWrapped(); window.switchBandView?.('fans'); });
        },
    });

    return slides;
}

export async function openBandWrapped(year, all = window.journalData) {
    if (_opening) return;
    year = year || seasonYear() || new Date().getFullYear();
    const band = window.currentArtist;
    if (!band) return;
    _opening = true;
    try {
        // Usually prefetched by the banner; never hold the story up for long
        const ex = (await Promise.race([loadBandExtras(band, year, all), new Promise(r => setTimeout(() => r({}), 3500))])) || {};
        // band.js keeps its attendance up to date as the viewer tags shows; prefer it to the prefetched copy,
        // so tagging from the last slide and watching again shows "Your <band> year"
        const live = window._bandAttendance;
        const data = computeBandWrapped(year, all, live?.byKey?.size ? { ...ex, att: live } : ex);
        if (data.shows < BAND_MIN_SHOWS) {
            window.showToast?.(`${band}’s ${year} Wrapped needs ${BAND_MIN_SHOWS} archived shows`, 'info');
            return;
        }
        // Only refuse on setlists when they actually loaded (a slow fetch shouldn't block the story)
        if (Array.isArray(ex.perfs) && (data.songs?.shows || 0) < BAND_MIN_SETLISTS) {
            window.showToast?.(`${band}’s ${year} Wrapped needs ${BAND_MIN_SETLISTS} shows with setlists`, 'info');
            return;
        }
        injectStyles();
        markSeenBand(band, year);
        window.track?.('wrapped_band_open', { year, band });
        mountStory({ year, data, slides: buildBandSlides(data), index: 0, state: {}, band: true, all }, `${band} ${year} Wrapped`);
    } finally {
        _opening = false;
    }
}

// Called by band.js when band mode boots and whenever its rows refresh (band mode has no home page,
// so the personal banner's entry point never runs there). The banner sits at the top of the Gigs tab
// only — not in the hero above every tab. Move it by changing BAND_BANNER_HOST ('view-stats' for Stats).
const BAND_BANNER_ID   = 'wrapped-band-banner';
let _bandBannerToken = 0;
const BAND_BANNER_HOST = 'view-data';
export function initBandWrappedBanner(all = window.journalData) {
    document.getElementById(BAND_BANNER_ID)?.remove();
    const token = ++_bandBannerToken;   // any earlier, still-loading banner check is now stale
    const band = window.currentArtist;
    const year = seasonYear();
    const host = document.getElementById(BAND_BANNER_HOST);
    if (!band || !year || !host || !Array.isArray(all)) return;
    if (pastShows(all).filter(g => yearOf(g) === year).length < BAND_MIN_SHOWS) return;

    // Wait for setlists (this also prefetches everything the story needs), then decide. The banner
    // appears a moment after the page rather than appearing and then vanishing on a thin year.
    loadBandExtras(band, year, all).then((ex) => {
        if (token !== _bandBannerToken || window.currentArtist !== band) return;   // band changed or rows refreshed
        const n = bandSetlistCount(year, all, ex);
        if (n === null || n < BAND_MIN_SETLISTS) return;   // couldn't load, or too thin
        mountBandBanner(band, year, all, host);
    }).catch(() => {});
}
function mountBandBanner(band, year, all, host) {
    document.getElementById(BAND_BANNER_ID)?.remove();
    if (!host.isConnected) return;
    const seen = hasSeenBand(band, year);
    const banner = document.createElement('button');
    banner.id = BAND_BANNER_ID;
    banner.type = 'button';
    banner.setAttribute('aria-label', seen ? `Watch ${band}'s ${year} Wrapped again` : `Open ${band}'s ${year} Wrapped`);
    banner.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;text-align:left;border:0;cursor:pointer;margin:0 0 12px;padding:16px 20px;border-radius:24px;color:#fff;background:linear-gradient(135deg,#4338ca,#7c3aed 55%,#db2777);box-shadow:0 8px 24px rgba(124,58,237,.35)';
    banner.innerHTML =
        `<span style="min-width:0"><span style="display:block;font-size:10px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;opacity:.8">${seen ? 'Watch again' : 'New'}</span>` +
        `<span style="display:block;font-size:20px;font-weight:900;font-style:italic;letter-spacing:-.02em;line-height:1.15;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(band)} in ${year}</span></span>` +
        `<span aria-hidden="true" style="font-size:24px">✨</span>`;
    banner.addEventListener('click', () => openBandWrapped(year, all));
    host.insertBefore(banner, host.firstChild);
}

export function initWrappedBanner(all) {
    document.getElementById(BANNER_ID)?.remove();
    const year = seasonYear();
    if (!year || !Array.isArray(all)) return;
    if (computeWrapped(year, all).shows < MIN_SHOWS) return;

    const anchor = document.getElementById('now-card') || document.getElementById('tip-explore-container');
    if (!anchor?.parentElement) return;

    loadCollection(year);   // prefetch so the collection slide is ready on tap
    loadActImages(year, all);   // ...and support/lineup act photos for the avatar slides

    const seen = hasSeen(year);
    const banner = document.createElement('button');
    banner.id = BANNER_ID;
    banner.type = 'button';
    banner.setAttribute('aria-label', seen ? `Watch your ${year} Wrapped again` : `Open your ${year} Wrapped`);
    banner.style.cssText = 'display:flex;align-items:center;justify-content:space-between;width:100%;text-align:left;border:0;cursor:pointer;margin:16px 0;padding:18px 22px;border-radius:24px;color:#fff;background:linear-gradient(135deg,#4338ca,#7c3aed 55%,#db2777);box-shadow:0 8px 24px rgba(124,58,237,.35)';
    banner.innerHTML =
        `<span><span style="display:block;font-size:10px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;opacity:.8">${seen ? 'Watch again' : 'New'}</span>` +
        `<span style="display:block;font-size:22px;font-weight:900;font-style:italic;letter-spacing:-.02em;line-height:1.15">Your ${year} in gigs</span></span>` +
        `<span aria-hidden="true" style="font-size:26px">✨</span>`;
    banner.addEventListener('click', () => openWrapped(year));
    anchor.parentElement.insertBefore(banner, anchor);
}


// ─── SHARED VIEWER ───────────────────────────────────────────────────────────
// Entry point for wrapped.html?t=<guid>. Reads one saved snapshot via get_wrapped_share (public, token-gated).
function sharedMessage(text, replay, { label = 'Watch again', signup = false } = {}) {
    let el = document.getElementById('w-msg');
    if (!el) { el = document.createElement('div'); el.id = 'w-msg'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
    el.textContent = text;
    if (replay) {
        const b = document.createElement('div');
        b.innerHTML = pill(label, 'data-act="replay"') + (signup ? pillGhost('Open GigList', 'data-act="open"') : '');
        b.querySelector('[data-act="replay"]').addEventListener('click', replay);
        b.querySelector('[data-act="open"]')?.addEventListener('click', () => { location.href = new URL('./', document.baseURI).href; });
        el.appendChild(b);
    }
}
let _sharedRun = null;
function sharedEndScreen() { sharedMessage('Thanks for watching.', () => _sharedRun?.(), { signup: true }); }

export async function openSharedWrapped(token) {
    token = String(token || '').trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(token)) { sharedMessage('This Wrapped link isn’t valid.'); return; }
    try {
        // The token doesn't say which kind of story it is, so ask for both at once
        const [own, band] = await Promise.all(['get_wrapped_share', 'get_wrapped_band_share'].map(fn => supabase.rpc(fn, { p_token: token })));
        const payload = own.data || band.data;
        // A dropped connection comes back as an error, not an exception: don't tell the viewer the link is dead
        if (!payload && (own.error || band.error)) throw own.error || band.error;
        if (!payload || !payload.year) { sharedMessage('This Wrapped link has expired or doesn’t exist.'); return; }
        // The snapshot is untrusted input: rebuild it field by field before any slide sees it
        if (payload.kind === 'band') {
            const b = { ...bandFromSnapshot(payload), shared: true };
            document.title = `${b.band} ${b.year} Wrapped · GigList`;
            _sharedRun = () => {
                document.getElementById('w-msg')?.remove();
                injectStyles();
                mountStory({ year: b.year, data: b, slides: buildBandSlides(b), index: 0, state: {}, shared: true }, `${b.band} ${b.year} Wrapped`);
            };
            _sharedRun();
            return;
        }
        // Buddies and the next show are never in a snapshot; personalFromSnapshot fills them as empty.
        const { collection, ...rest } = personalFromSnapshot(payload);
        const d = { ...rest, shared: true };
        _sharedRun = () => {
            document.getElementById('w-msg')?.remove();
            injectStyles();
            mountStory({ year: d.year, data: d, slides: buildSlides(d, collection || null), index: 0, state: {}, shared: true }, `${d.year} Wrapped`);
        };
        _sharedRun();
    } catch (e) {
        console.warn('[Wrapped] shared load failed:', e?.message || e);
        sharedMessage('Couldn’t load this Wrapped. Check your connection.', () => { sharedMessage('Loading…'); openSharedWrapped(token); }, { label: 'Try again' });
    }
}

if (typeof window !== 'undefined') { window.openWrapped = (y) => openWrapped(y); window.openBandWrapped = (y) => openBandWrapped(y); }

// Exported for testing only
export { computeWrapped as _computeWrapped, buildSlides as _buildSlides, paintBg as _paintBg, computeBandWrapped as _computeBandWrapped, buildBandSlides as _buildBandSlides };