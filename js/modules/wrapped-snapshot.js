// Shared Wrapped links (wrapped.html?t=<token>) replay a snapshot read back from the database.
// Treat it as untrusted: the slides build HTML strings, and many numbers go into markup unescaped.
// These functions rebuild a snapshot field by field, keeping only what the slides read:
// numbers are finite numbers, strings are capped strings, URLs are http(s), lists have the
// expected shape and length. Anything else is dropped, so a bad payload can't inject markup
// and can't crash a slide.

const obj  = (v) => (v && typeof v === 'object' && !Array.isArray(v)) ? v : null;
const int  = (v, min = 0, max = 1e7) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : min; };
const coord = (v, lim) => { if (v == null || v === '') return null; const n = Number(v); return Number.isFinite(n) && Math.abs(n) <= lim ? n : null; };
const str  = (v, max = 200) => (typeof v === 'string' || typeof v === 'number') ? String(v).slice(0, max) : '';
const url  = (v) => { const s = str(v, 2000); return /^https?:\/\//i.test(s) ? s : ''; };
const date = (v) => { const s = str(v, 10).trim(); return /^(\d{1,2}\/\d{1,2}\/\d{4}|\d{4}-\d{2}-\d{2})$/.test(s) ? s : ''; };
const list = (v, max, fn) => (Array.isArray(v) ? v.slice(0, max) : []).map(fn).filter(x => x != null && x !== '');
const months = (v) => Array.from({ length: 12 }, (_, i) => int(Array.isArray(v) ? v[i] : 0, 0, 1000));
const YEAR_MIN = 1950, YEAR_MAX = 2100;

// A gig row cut down to the fields the slides read (same set as snapshotOf's SNAP_GIG_KEYS)
function gig(v) {
    const g = obj(v);
    if (!g) return null;
    return {
        'Journal Key': str(g['Journal Key'], 64),
        Band: str(g.Band),
        Date: date(g.Date),
        OfficialVenue: str(g.OfficialVenue),
        Venue: str(g.Venue),
        venue_id: g.venue_id == null ? null : int(g.venue_id, 0, 1e12),
        Country: str(g.Country, 80),
        ArtistImages: list(g.ArtistImages, 3, url),
        SpotifyImageUrl: url(g.SpotifyImageUrl) || null,
        LineupImages: list(g.LineupImages, 9, (i) => { const o = obj(i), u = o && url(o.url); return u ? { name: str(o.name), url: u } : null; }),
    };
}

// An artist/act entry: { name, gig } (+ counts for the top artist)
function act(v) {
    const a = obj(v), name = a && str(a.name);
    if (!name) return null;
    return { name, count: int(a.count, 0), allTime: int(a.allTime, 0), firstYear: int(a.firstYear, 0, YEAR_MAX), gig: gig(a.gig) || { Band: name } };
}

export function personalFromSnapshot(raw) {
    const p = obj(raw) || {};
    const year = int(p.year, YEAR_MIN, YEAR_MAX);

    const v = obj(p.venue);
    const info = obj(v?.info);
    const venue = v && str(v.name) ? {
        name: str(v.name), shows: int(v.shows), allTime: int(v.allTime), firstYear: int(v.firstYear, 0, YEAR_MAX),
        gig: gig(v.gig) || {},
        info: info ? {
            city: str(info.city, 120), country: str(info.country, 120), capacity: str(info.capacity, 20),
            latitude: coord(info.latitude, 90), longitude: coord(info.longitude, 180),
        } : null,
    } : null;

    const c = obj(p.collection);
    let collection = null;
    if (c) {
        const items = list(c.items, 60, (i) => {
            const o = obj(i);
            if (!o) return null;
            return { id: str(o.id, 64), type: str(o.type, 40), subtype: str(o.subtype, 40), title: str(o.title), band_name: str(o.band_name),
                     photos: list(o.photos, 1, (ph) => str(ph, 400)), hero_color: str(o.hero_color, 40) };
        });
        const urls = {}, src = obj(c.urls) || {};
        items.forEach(i => { const path = i.photos[0]; const u = path && url(src[path]); if (u) urls[path] = u; });
        collection = items.length ? { count: int(c.count, items.length), items, urls } : null;
    }

    const top = act(p.top);
    return {
        v: int(p.v, 0, 100), kind: 'personal', owner: str(p.owner, 60).trim(), year,
        shows: int(p.shows), artists: int(p.artists), venues: int(p.venues), prevArtists: int(p.prevArtists),
        top, venue,
        months: months(p.months), busiestIdx: int(p.busiestIdx, 0, 11), busiestCount: int(p.busiestCount),
        monthArtists: list(p.monthArtists, 12, act),
        artistList: list(p.artistList, 40, act),
        actList: list(p.actList, 80, act),
        firstTimerList: list(p.firstTimerList, 24, act),
        firstTimerCount: int(p.firstTimerCount),
        collection,
        buddies: [], upcoming: null,    // never part of a shared snapshot
    };
}

const KINDS = ['headline', 'festival', 'media', 'other'];
const songList = (v) => list(v, 80, (s) => str(s, 200).trim());
const named = (v) => { const o = obj(v), name = o && str(o.name); return name ? { name, n: int(o.n) } : null; };
const bookend = (v) => { const o = obj(v), name = o && str(o.name); return name ? { name, n: int(o.n), date: date(o.date), venue: str(o.venue) } : null; };
const release = (v) => { const o = obj(v), title = o && str(o.title); return title ? { title, year: int(o.year, 0, YEAR_MAX), cover: url(o.cover), age: int(o.age, 0, 500) } : null; };

export function bandFromSnapshot(raw) {
    const p = obj(raw) || {};
    const year = int(p.year, YEAR_MIN, YEAR_MAX);

    const s = obj(p.songs);
    const longest = obj(s?.longest);
    const songs = s ? {
        shows: int(s.shows), distinct: int(s.distinct), median: int(s.median), topTied: int(s.topTied),
        top: list(s.top, 5, named),
        once: list(s.once, 200, (o) => { const e = obj(o), name = e && str(e.name); return name ? { name, date: date(e.date), venue: str(e.venue), n: int(e.n), short: e.short === true } : null; }),
        opener: named(s.opener), closer: named(s.closer),
        openerCount: int(s.openerCount), closerCount: int(s.closerCount),
        otherOpenerCount: int(s.otherOpenerCount), otherCloserCount: int(s.otherCloserCount),
        otherOpeners: list(s.otherOpeners, 12, bookend), otherClosers: list(s.otherClosers, 12, bookend),
        longest: longest ? { n: int(longest.n), date: date(longest.date), venue: str(longest.venue) } : null,
    } : null;
    if (songs && !songs.top.length) songs.shows = 0;   // the song slides all start from the top song

    const lenByKind = {};
    const lk = obj(p.lenByKind) || {};
    KINDS.forEach(k => { const e = obj(lk[k]); if (e) lenByKind[k] = { shows: int(e.shows), total: int(e.total, 0, 1e6), avg: int(e.avg, 0, 1000) }; });

    const f = obj(p.fans);
    const best = obj(f?.best), bestGig = obj(best?.gig);
    const fans = f ? {
        visits: int(f.visits), prevVisits: int(f.prevVisits), mine: 0, buddies: [],
        best: best && bestGig ? { count: int(best.count), gig: { OfficialVenue: str(bestGig.OfficialVenue), Venue: str(bestGig.Venue), Date: date(bestGig.Date) } } : null,
    } : null;

    const big = obj(p.biggest);
    return {
        v: int(p.v, 0, 100), kind: 'band', year, band: str(p.band, 120),
        shows: int(p.shows), prevShows: int(p.prevShows),
        venues: int(p.venues), cities: int(p.cities), countries: int(p.countries),
        countryList: list(p.countryList, 60, (c) => str(c, 60).trim()),
        topCities: list(p.topCities, 6, named),
        pins: list(p.pins, 400, (o) => { const e = obj(o), lat = coord(e?.lat, 90), lng = coord(e?.lng, 180); return lat != null && lng != null ? { lat, lng, country: str(e.country, 60) } : null; }),
        biggest: big && str(big.name) ? { name: str(big.name), cap: int(big.cap, 0, 1e7) } : null,
        months: months(p.months), busiestIdx: int(p.busiestIdx, 0, 11), busiestCount: int(p.busiestCount),
        busiestShows: list(p.busiestShows, 31, (o) => {
            const e = obj(o);
            return e ? { date: date(e.date), venue: str(e.venue), city: str(e.city, 120), country: str(e.country, 60), lat: coord(e.lat, 90), lng: coord(e.lng, 180), fans: int(e.fans) } : null;
        }),
        songs, lenByKind,
        timeline: list(p.timeline, 500, (k) => (KINDS.includes(k) ? k : 'other')),
        media: list(p.media, 12, (o) => { const e = obj(o); return e ? { date: date(e.date), venue: str(e.venue) || 'TV / radio', songs: songList(e.songs) } : null; }),
        fans,
        releases: list(p.releases, 60, release),   // the slide counts these, so don't cut a busy year short
        milestones: list(p.milestones, 3, release),
        image: url(p.image),
        sets: list(p.sets, 200, (o) => { const e = obj(o); const sl = e ? songList(e.songs) : []; return sl.length ? { date: date(e.date), venue: str(e.venue), city: str(e.city, 120), songs: sl } : null; }),
        prevSets: list(p.prevSets, 200, (o) => { const e = obj(o); const sl = e ? songList(e.songs) : []; return sl.length ? { date: date(e.date), songs: sl } : null; }),
        upcoming: null,
    };
}