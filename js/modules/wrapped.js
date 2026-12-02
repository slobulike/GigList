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

import { escapeHtml, parseDate } from './utils.js';
import { supabase } from './supabase.js';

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
const yearOf = (g) => Number(String(g.Date || '').split('/')[2]) || null;
const venueKeyOf = (g) => (window.venueKey ? window.venueKey(g) : g.OfficialVenue) || g.OfficialVenue || '';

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

    // First-timers: artists whose earliest logged show is this year
    const firstYear = {};
    done.forEach(g => {
        const y = yearOf(g);
        if (g.Band && y && (firstYear[g.Band] === undefined || y < firstYear[g.Band])) firstYear[g.Band] = y;
    });
    const firstTimerList = artistList.filter(a => firstYear[a.name] === year)
        .sort((x, y) => Number(hasImg(y)) - Number(hasImg(x)));

    // "Top artist" = the artist seen this year that you've seen most overall.
    // (Most people see an artist once a year, so most-this-year feels arbitrary.)
    const allTimeCount = {};
    done.forEach(g => { if (g.Band) allTimeCount[g.Band] = (allTimeCount[g.Band] || 0) + 1; });
    artistList.forEach(a => { a.allTime = allTimeCount[a.name] || a.count; a.firstYear = firstYear[a.name] || year; });
    const top = [...artistList].sort((x, y) => y.allTime - x.allTime || y.count - x.count || x.name.localeCompare(y.name))[0] || null;

    // Months
    const months = Array(12).fill(0);
    gigs.forEach(g => { const m = parseInt(g.Date.split('/')[1]) - 1; if (m >= 0 && m < 12) months[m]++; });
    const busiestIdx = months.indexOf(Math.max(...months));
    const monthNames = new Set(gigs.filter(g => parseInt(g.Date.split('/')[1]) - 1 === busiestIdx).map(g => g.Band));
    const monthArtists = artistList.filter(a => monthNames.has(a.name))
        .sort((x, y) => Number(hasImg(y)) - Number(hasImg(x)));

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
        artists: artistList.length,
        venues: new Set(gigs.map(g => g.OfficialVenue).filter(Boolean)).size,
        artistList, firstTimerList,
        top,
        months, busiestIdx, busiestCount: months[busiestIdx] || 0, monthArtists,
        venue,
        prevArtists: new Set(prev.map(g => g.Band).filter(Boolean)).size,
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
const chip     = (t) => `<span style="background:rgba(255,255,255,.14);border-radius:999px;padding:6px 12px;font-size:12px;font-weight:700">${escapeHtml(t)}</span>`;

// Circular artist image (falls back to an initial)
const avatar = (g, seed, px) => {
    const u = pickImg(g, seed);
    const base = `width:${px}px;height:${px}px;border-radius:50%;border:2px solid #fff;box-sizing:border-box;flex-shrink:0`;
    return u
        ? `<img src="${escapeHtml(u)}" alt="" width="${px}" height="${px}" style="${base};object-fit:cover;background:rgba(255,255,255,.2)">`
        : `<span style="${base};display:inline-flex;align-items:center;justify-content:center;background:rgba(255,255,255,.2);font-weight:900;font-size:${Math.round(px / 2.4)}px">${escapeHtml((g?.Band || '?')[0].toUpperCase())}</span>`;
};
const avatarRow = (list, seed, px, max) =>
    `<div class="w-in" style="--d:.3s;display:flex;margin:6px 0 16px">` +
    list.slice(0, max).map((a, i) => `<span title="${escapeHtml(a.name)}" style="margin-left:${i ? -Math.round(px * .3) : 0}px">${avatar(a.gig, seed, px)}</span>`).join('') + `</div>`;

// Full-bleed artist image behind the slide, set from JS (see setBg)
const bgLayer = (id, opacity = .5) =>
    `<div id="${id}" style="position:absolute;inset:0;background-size:cover;background-position:center;opacity:${opacity}"></div>` +
    `<div id="${id}-mosaic" style="position:absolute;inset:0;display:none;opacity:${opacity}"></div>` +
    `<div style="position:absolute;inset:0;background:linear-gradient(to top,rgba(0,0,0,.85),rgba(0,0,0,.2) 65%)"></div>`;
const setBg = (stage, id, url) => {
    const el = stage.querySelector('#' + id);
    if (el && url) el.style.backgroundImage = `url("${url.replace(/"/g, '%22')}")`;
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

// ─── SLIDES ──────────────────────────────────────────────────────────────────
function buildSlides(d, col) {
    const slides = [];

    // 1. Intro — a faint mosaic of the year's artists behind the number
    const mosaic = d.artistList.slice(0, 12).map(a => pickImg(a.gig, 'mosaic')).filter(Boolean);
    slides.push({
        bg: 'linear-gradient(160deg,#4338ca,#7c3aed 60%,#db2777)',
        html: () => (mosaic.length >= 4
            ? `<div style="position:absolute;inset:0;display:grid;grid-template-columns:repeat(3,1fr);grid-auto-rows:1fr;opacity:.28">` +
              mosaic.map(u => `<img src="${escapeHtml(u)}" alt="" style="width:100%;height:100%;object-fit:cover">`).join('') + `</div>` +
              `<div style="position:absolute;inset:0;background:linear-gradient(to top,rgba(30,10,80,.75),rgba(30,10,80,.1) 70%)"></div>`
            : '') +
            `<div style="position:relative">` + eyebrow(`${d.year} in gigs`) + headline('You went to', .05) + bigNum(d.shows) +
            sub(`show${d.shows === 1 ? '' : 's'} this year.`) + `</div>`,
    });

    // 2. The spread — artist count with a row of faces
    const showFresh = d.firstTimerList.length >= MIN_FIRST_TIMERS_SLIDE;
    slides.push({
        bg: 'linear-gradient(160deg,#065f46,#0d9488)',
        html: () => eyebrow('The spread') + headline(`${plural(d.artists, 'different artist')}.`) +
            avatarRow(d.artistList.filter(a => imgList(a.gig).length), 'spread', 52, 7) +
            sub(`across <b>${plural(d.venues, 'venue')}</b>.`, .4) +
            (!showFresh && d.firstTimerList.length ? sub(`<b>${d.firstTimerList.length}</b> first-timer${d.firstTimerList.length === 1 ? '' : 's'} for you.`, .5) : ''),
    });

    // 3. Fresh faces — artists seen for the first time this year
    if (showFresh) {
        slides.push({
            bg: 'linear-gradient(160deg,#6d28d9,#a21caf)',
            html: () => eyebrow('Fresh faces') + headline(`${d.firstTimerList.length} artists new to you.`) +
                `<div class="w-in" style="--d:.25s;display:grid;grid-template-columns:repeat(4,1fr);gap:12px 8px;margin-top:4px">` +
                d.firstTimerList.slice(0, 8).map(a =>
                    `<div style="display:flex;flex-direction:column;align-items:center;gap:6px;min-width:0">${avatar(a.gig, 'fresh', 64)}` +
                    `<span style="font-size:10px;font-weight:700;opacity:.9;text-align:center;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(a.name)}</span></div>`).join('') + `</div>` +
                (d.firstTimerList.length > 8 ? sub(`+${d.firstTimerList.length - 8} more`, .5) : ''),
        });
    }

    // 4. Throwback: more / fewer guess (only when there is a previous year to compare)
    if (d.prevArtists > 0) {
        slides.push({
            bg: 'linear-gradient(160deg,#92400e,#d97706 70%,#f59e0b)',
            gate: (ctx) => ctx.state.guess !== undefined,
            html: () => eyebrow('Throwback') +
                headline(`In ${d.year - 1} you saw <u style="text-decoration-thickness:3px">${d.prevArtists}</u> different artist${d.prevArtists === 1 ? '' : 's'}.`) +
                `<div id="w-guess-box">` +
                sub('This year… did you see more or fewer?', .3) +
                `<div class="w-in" style="--d:.45s">${pill('More', 'data-guess="more"')}${pill('Fewer', 'data-guess="fewer"')}</div></div>`,
            after: (stage, ctx) => {
                const box = stage.querySelector('#w-guess-box');
                const reveal = (guess) => {
                    const diff = d.artists - d.prevArtists;
                    const actual = diff > 0 ? 'more' : diff < 0 ? 'fewer' : 'same';
                    const title = actual === 'same' ? 'Dead heat!' : guess === actual ? 'Called it.' : 'Not quite.';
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
                    b.onclick = () => { ctx.state.guess = b.dataset.guess; reveal(ctx.state.guess); };
                });
            },
        });
    }

    // 5. Top artist
    if (d.top) {
        slides.push({
            bg: 'linear-gradient(160deg,#111827,#0b1220)',
            html: () => bgLayer('w-bgimg', .6) + `<div style="position:relative">` + eyebrow(d.top.allTime > d.top.count ? 'An old favourite' : 'Your top artist') +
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
            html: () => eyebrow('Your room of the year') +
                `<h2 class="w-in" style="--d:.1s;font-size:clamp(28px,8vw,44px);font-weight:900;line-height:1.05;letter-spacing:-.02em;margin:0 0 10px">${escapeHtml(v.name)}</h2>` +
                sub(v.shows > 1 ? `${plural(v.shows, 'show')} here in ${d.year}.` : `${plural(v.allTime, 'visit')} since ${v.firstYear}.`, .25) +
                `<div id="w-venue-map" class="w-in" style="--d:.35s;height:190px;border-radius:20px;overflow:hidden;background:rgba(255,255,255,.08);margin:14px 0;position:relative;isolation:isolate;pointer-events:none"></div>` +
                `<div id="w-venue-facts" class="w-in" style="--d:.45s;display:flex;flex-wrap:wrap;gap:8px"></div>`,
            after: async (stage, ctx, idx) => {
                const mapEl = stage.querySelector('#w-venue-map');
                const factsEl = stage.querySelector('#w-venue-facts');
                const stale = () => !_ctx || _ctx.index !== idx || !mapEl.isConnected;

                let row = window.resolveVenue?.(v.gig) || null;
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
            html: () => eyebrow('Your busiest month') + headline(`${MONTHS_FULL[d.busiestIdx]}.`) +
                sub(`${plural(d.busiestCount, 'show')} in one month.`, .2) +
                (d.monthArtists.some(a => imgList(a.gig).length) ? avatarRow(d.monthArtists.filter(a => imgList(a.gig).length), 'month', 48, 6) : '') +
                `<div class="w-in" style="--d:.45s;display:flex;align-items:flex-end;gap:6px;height:110px;margin-top:10px">` +
                d.months.map((c, i) => `<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;height:100%;justify-content:flex-end">` +
                    `<div style="width:100%;height:${Math.round((c / max) * 100)}%;min-height:${c ? 4 : 0}px;background:${i === d.busiestIdx ? '#fff' : 'rgba(255,255,255,.35)'};border-radius:4px"></div>` +
                    `<span style="font-size:9px;font-weight:800;opacity:.8">${MONTHS[i][0]}</span></div>`).join('') + `</div>`,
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
            html: () => eyebrow('On the shelf') + headline(`${plural(n, 'item')} joined your collection.`) +
                `<div class="w-in" style="--d:.2s;display:grid;grid-template-columns:repeat(${cols},1fr);gap:6px;max-width:${cols === 5 ? 330 : 300}px;margin:4px 0 14px">` +
                covers.map(i => {
                    const u = cleanUrl(col.urls[i.photos?.[0]]);
                    return `<div style="aspect-ratio:1;border-radius:10px;overflow:hidden;background:${escapeHtml(i.hero_color || '#1e293b')}">` +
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
            const up = d.upcoming;
            const next = up
                ? headline('Next up.') + sub(`<b>${escapeHtml(up.Band || '')}</b><br>${escapeHtml(up.OfficialVenue || '')} · ${escapeHtml(up.Date)}`, .25)
                : headline(`${d.year + 1} is a blank page.`) + sub('Go and fill it.', .25);
            return (up && (pickImg(up, 'next') || up.LineupImages?.length) ? bgLayer('w-bgimg', .45) : '') +
                `<div style="position:relative">` + eyebrow('Here’s to the next one') + next +
                `<div class="w-in" style="--d:.5s;margin-top:14px">` +
                (up ? pill('View show', 'data-act="view"') + pill('Share show', 'data-act="share"')
                    : pill('Log a show', 'data-act="add"') + pill('Share my year', 'data-act="share-year"')) +
                `</div></div>`;
        },
        after: (stage, ctx, idx) => {
            paintBg(stage, 'w-bgimg', d.upcoming, 'next', () => !_ctx || _ctx.index !== idx);
            // Show-specific link via the share Worker (same path as the gig modal's Share button)
            stage.querySelector('[data-act="share"]')?.addEventListener('click', () => {
                if (typeof window.shareGig === 'function') window.shareGig(d.upcoming);
                else shareSummary(d);
            });
            stage.querySelector('[data-act="share-year"]')?.addEventListener('click', () => shareSummary(d));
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
      #${OVERLAY_ID} .w-in{animation:wFadeUp .5s ease both;animation-delay:var(--d,0s)}
      #${OVERLAY_ID} .w-nudge{animation:wNudge .3s ease}
      #${OVERLAY_ID} button:focus-visible{outline:3px solid #fff;outline-offset:2px}
      @media (prefers-reduced-motion:reduce){#${OVERLAY_ID} .w-in,#${OVERLAY_ID} .w-nudge{animation:none}}`;
    document.head.appendChild(s);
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
}

function go(dir) {
    const slide = _ctx.slides[_ctx.index];
    if (dir > 0 && slide.gate && !slide.gate(_ctx)) {
        const stage = document.getElementById('w-stage');
        stage.classList.remove('w-nudge'); void stage.offsetWidth; stage.classList.add('w-nudge');
        return;
    }
    const next = _ctx.index + dir;
    if (next < 0 || next >= _ctx.slides.length) return;
    _ctx.index = next;
    renderSlide();
}

function onKey(e) {
    if (!_ctx) return;
    if (e.key === 'Escape') closeWrapped();
    else if (e.key === 'ArrowRight') go(1);
    else if (e.key === 'ArrowLeft') go(-1);
}

export function closeWrapped() {
    removeMap();
    document.getElementById(OVERLAY_ID)?.remove();
    document.removeEventListener('keydown', onKey);
    document.body.style.overflow = '';
    _prevFocus?.focus?.();
    _ctx = null;
    // Re-render the banner so its copy switches to "watch again"
    if (window.journalData) initWrappedBanner(window.journalData);
}

export async function openWrapped(year, all = window.journalData) {
    if (_opening) return;
    year = year || seasonYear() || new Date().getFullYear();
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

        document.getElementById(OVERLAY_ID)?.remove();
        _prevFocus = document.activeElement;
        _ctx = { year, data, slides: buildSlides(data, col), index: 0, state: {} };

        const overlay = document.createElement('div');
        overlay.id = OVERLAY_ID;
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-label', `${year} Wrapped`);
        overlay.style.cssText = 'position:fixed;inset:0;z-index:9999;color:#fff;overflow:hidden;font-family:inherit;user-select:none;-webkit-tap-highlight-color:transparent';
        overlay.innerHTML =
            `<div style="position:absolute;top:max(12px,env(safe-area-inset-top));left:16px;right:16px;display:flex;gap:4px;z-index:2">` +
            _ctx.slides.map(() => `<div style="flex:1;height:3px;background:rgba(255,255,255,.3);border-radius:2px;overflow:hidden"><div class="w-seg" style="height:100%;width:0;background:#fff;transition:width .3s"></div></div>`).join('') + `</div>` +
            `<button id="w-close" type="button" aria-label="Close Wrapped" style="position:absolute;top:calc(max(12px,env(safe-area-inset-top)) + 14px);right:12px;z-index:3;background:rgba(0,0,0,.3);color:#fff;border:0;border-radius:999px;width:36px;height:36px;font-size:18px;cursor:pointer">✕</button>` +
            `<div id="w-stage" aria-live="polite" style="position:absolute;inset:0;display:flex;flex-direction:column;justify-content:center;padding:84px 28px 48px;max-width:560px;margin:0 auto;box-sizing:border-box"></div>`;

        // Tap zones: left 30% = back, rest = forward. Buttons handle themselves.
        overlay.addEventListener('click', (e) => {
            if (e.target.closest('button')) return;
            go(e.clientX / window.innerWidth < 0.3 ? -1 : 1);
        });
        overlay.querySelector('#w-close').addEventListener('click', closeWrapped);

        document.body.appendChild(overlay);
        document.body.style.overflow = 'hidden';
        // Toasts (e.g. "Link copied") must show above the story
        const tc = document.getElementById('toast-container');
        if (tc) tc.style.zIndex = '10002';
        document.addEventListener('keydown', onKey);
        renderSlide();
        overlay.querySelector('#w-close').focus();
    } finally {
        _opening = false;
    }
}

// ─── HOME BANNER ─────────────────────────────────────────────────────────────
export function initWrappedBanner(all) {
    document.getElementById(BANNER_ID)?.remove();
    const year = seasonYear();
    if (!year || !Array.isArray(all)) return;
    if (computeWrapped(year, all).shows < MIN_SHOWS) return;

    const anchor = document.getElementById('now-card') || document.getElementById('tip-explore-container');
    if (!anchor?.parentElement) return;

    loadCollection(year);   // prefetch so the collection slide is ready on tap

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

if (typeof window !== 'undefined') window.openWrapped = (y) => openWrapped(y);

// Exported for testing only
export { computeWrapped as _computeWrapped, buildSlides as _buildSlides, paintBg as _paintBg };