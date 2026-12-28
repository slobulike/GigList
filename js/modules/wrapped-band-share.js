// Band Wrapped extras: stat slides, public snapshot, and year-over-year comparisons.
import { escapeHtml } from './utils.js';

const key = (t) => String(t ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const short = (d) => String(d ?? '').slice(0, 5);
const escapeAttr = (v) => escapeHtml(String(v ?? '')).replace(/'/g, '&#39;');
const safeHexOrRgb = (v, fallback) => {
    const s = String(v ?? '').trim();
    return /^(#[0-9a-f]{3,8}|rgba?\([^)]+\))$/i.test(s) ? s : fallback;
};
const BAND_SNAP_MAX_BYTES = 250000;

export function deepSlides(d, { eyebrow, headline, sub, chip }) {
    const sets = d.sets || [];
    if (sets.length < 3) return [];
    const pillChip = typeof chip === 'function'
        ? chip
        : (t) => `<span style="background:rgba(255,255,255,.14);border-radius:999px;padding:6px 12px;font-size:12px;font-weight:700">${escapeHtml(t)}</span>`;

    const songs = new Map(), pairs = new Map();
    sets.forEach((s, i) => s.songs.forEach((name, j) => {
        const k = key(name);
        if (!k) return;
        if (!songs.has(k)) songs.set(k, { name, at: new Set() });
        songs.get(k).at.add(i);
        const next = s.songs[j + 1];
        const nk = key(next);
        if (next && nk && nk !== k) {
            const p = `${k}>${nk}`;
            const e = pairs.get(p) || { a: name, b: next, n: 0 };
            e.n++; pairs.set(p, e);
        }
    }));

    const rows = [...songs.values()].sort((a, b) => b.at.size - a.at.size || a.name.localeCompare(b.name));
    // white = staple (75%+ of shows), amber = rotation, pink = rarity (under 25%)
    const colour = (r) => r.at.size >= sets.length * .75 ? '#fff' : r.at.size >= sets.length * .25 ? '#fbbf24' : '#f472b6';
    const legend = 'White: 75% of shows or more. Amber: in rotation. Pink: under 25%.';

    const matrix = {
        bg: '#0b1f4d',
        html: () => eyebrow('Every song, every show') + headline(`${rows.length} songs.`) + sub(legend, .1) +
            `<p data-read aria-live="polite" style="font-size:13px;font-weight:800;min-height:34px;margin:8px 0">Scroll, then tap any square.</p>` +
            `<div data-grid style="width:100%;max-height:48vh;overflow:auto;overscroll-behavior:contain">` +
            rows.map((r, y) => `<div style="display:flex;gap:2px;margin-bottom:2px;width:max-content">` +
                `<span title="${escapeAttr(`${r.name} (${r.at.size})`)}" style="position:sticky;left:0;background:#0b1f4d;width:132px;flex:none;font-size:11px;line-height:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(r.name)} <b>${r.at.size}</b></span>` +
                sets.map((s, x) => `<i data-c="${y},${x}" style="width:14px;height:14px;flex:none;border-radius:3px;background:${r.at.has(x) ? colour(r) : 'rgba(255,255,255,.1)'}"></i>`).join('') +
                `</div>`).join('') + `</div>`,
        after: (stage) => {
            stage.querySelector('[data-grid]')?.addEventListener('click', (e) => {
                e.stopPropagation();   // don't advance the story
                const cell = e.target.closest?.('[data-c]');
                const c = cell?.dataset.c;
                if (!c) return;
                const [y, x] = c.split(',').map(Number), r = rows[y], s = sets[x];
                if (!r || !s) return;
                const readEl = stage.querySelector('[data-read]');
                if (readEl) {
                    readEl.textContent = `${r.name}: ${r.at.has(x) ? 'played' : 'not played'} at ${s.venue}, ${s.date}`;
                }
            });
        },
    };

    // Each show's set split into staples, rotation and rarities
    const byKey = new Map(rows.map(r => [key(r.name), r]));
    const max = Math.max(...sets.map(s => s.songs.length));
    const dna = {
        bg: '#3b0764',
        html: () => eyebrow('Setlist DNA') + headline('No two nights alike?') + sub(legend, .1) +
            `<div style="display:flex;align-items:flex-end;gap:2px;height:38vh;width:100%;margin-top:18px">` +
            sets.map(s => `<div title="${escapeAttr(`${s.venue} ${s.date}`)}" style="flex:1;display:flex;flex-direction:column;height:${s.songs.length / max * 100}%">` +
                ['#f472b6', '#fbbf24', '#fff'].map(c => `<span style="flex:${s.songs.filter(n => colour(byKey.get(key(n))) === c).length};background:${c}"></span>`).join('') +
                `</div>`).join('') + `</div>` +
            `<p style="display:flex;justify-content:space-between;width:100%;font-size:11px;font-weight:800"><span>${escapeHtml(short(sets[0].date))}</span><span>${escapeHtml(short(sets[sets.length - 1].date))}</span></p>`,
    };

    // Ironclad staples (every show) + tour bust-outs (played once this year, absent last year)
    const out = [matrix, dna];

    const top = [...pairs.values()].filter(p => p.n > 1).sort((a, b) => b.n - a.n).slice(0, 6);
    if (top.length) {
        out.push({
            bg: '#064e3b',
            html: () => eyebrow('What follows what') + headline('Favourite pairs.') +
                top.map(p => `<p style="font-size:16px;font-weight:800;margin:12px 0 0">${escapeHtml(p.a)}, then ${escapeHtml(p.b)} <span style="opacity:.7">${p.n} times</span></p>`).join(''),
        });
    }
    return out;
}

// Public snapshot: no buddies, no "you were there", no next show, capped for RPC limits
export function bandPayload(d) {
    const { upcoming, venueList, fans, ...rest } = d;
    const best = fans?.best;
    const base = {
        ...rest, v: 1, kind: 'band',
        fans: fans && {
            visits: fans.visits, prevVisits: fans.prevVisits, mine: 0, buddies: [],
            best: best && { count: best.count, gig: { OfficialVenue: best.gig.OfficialVenue || best.gig.Venue, Date: best.gig.Date } },
        },
    };
    const steps = [
        (o) => o,
        (o) => ({ ...o, media: (o.media || []).slice(0, 12), busiestShows: (o.busiestShows || []).slice(0, 12) }),
        (o) => ({ ...o, sets: (o.sets || []).slice(-60), prevSets: (o.prevSets || []).slice(-60) }),
        (o) => ({ ...o, sets: (o.sets || []).slice(-30), prevSets: (o.prevSets || []).slice(-30) }),
    ];
    for (const shrink of steps) {
        const candidate = shrink(base);
        if (new TextEncoder().encode(JSON.stringify(candidate)).length <= BAND_SNAP_MAX_BYTES) return candidate;
    }
    return { ...base, sets: [], prevSets: [], media: [] };
}

function parseDateSortable(raw) {
    const s = String(raw ?? '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s.replace(/-/g, '');
    const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (!m) return '';
    return `${m[3]}${m[2].padStart(2, '0')}${m[1].padStart(2, '0')}`;
}

// ─── This year against last year ─────────────────────────────────────────────
// One set per show, this band only; NOT_FOUND style markers are ignored
export function setsFor(perfs, gigs, isBand) {
    const dates = new Map(gigs.map(g => [g['Journal Key'], g.Date]));
    const out = new Map();
    (perfs || []).forEach(p => {
        const jk = p['Journal Key'], raw = String(p.Setlist || '').trim();
        if (!dates.has(jk) || out.has(jk) || !isBand(p.Artist) || /^[A-Z]+(_[A-Z]+)+$/.test(raw)) return;
        const songs = raw.split('|').map(x => x.trim()).filter(Boolean);
        if (songs.length) out.set(jk, { date: dates.get(jk), songs });
    });
    return [...out.values()].sort((a, b) => parseDateSortable(a.date).localeCompare(parseDateSortable(b.date)));
}

function summarise(sets) {
    const songs = new Map();
    const keys = sets.map(s => new Set(s.songs.map(key).filter(Boolean)));
    sets.forEach(s => new Map(s.songs.map(n => [key(n), n])).forEach((name, k) => {
        if (!k) return;
        const e = songs.get(k) || { name, n: 0 };
        e.n++; songs.set(k, e);
    }));
    songs.forEach(e => { e.pct = Math.round(e.n / sets.length * 100); });
    // Rotation: share of each night's songs that were not played at the show before
    const fresh = keys.slice(1).map((set, i) => [...set].filter(k => !keys[i].has(k)).length / Math.max(1, set.size));
    const lens = sets.map(s => s.songs.length).sort((a, b) => a - b);
    return {
        songs,
        shows: sets.length,
        median: lens[Math.floor(lens.length / 2)],
        change: Math.round(fresh.reduce((a, b) => a + b, 0) / Math.max(1, fresh.length) * 100),
    };
}

export function yearSlides(d, { eyebrow, headline, sub, chip }) {
    if ((d.sets || []).length < 3 || (d.prevSets || []).length < 3) return [];
    const now = summarise(d.sets), then = summarise(d.prevSets), y = d.year, p = y - 1;
    const pillChip = typeof chip === 'function'
        ? chip
        : (t) => `<span style="background:rgba(255,255,255,.14);border-radius:999px;padding:6px 12px;font-size:12px;font-weight:700">${escapeHtml(t)}</span>`;
    const only = (a, b) => [...a.songs].filter(([k]) => !b.songs.has(k)).map(([, v]) => v).sort((x, z) => z.n - x.n);
    const list = (bg, title, rows, line) => ({
        bg: safeHexOrRgb(bg, '#1f2937'),
        html: () => eyebrow(`${y} against ${p}`) + headline(escapeHtml(title)) + sub(escapeHtml(line), .2) +
            `<div data-list style="display:flex;flex-wrap:wrap;gap:6px;max-height:48vh;overflow:auto;width:100%;margin-top:14px">` +
            rows.map(r => pillChip(`${r.name} ${r.n}×`)).join('') + `</div>`,
        after: (stage) => stage.querySelector('[data-list]')?.addEventListener('click', e => e.stopPropagation()),
    });
    const added = only(now, then), dropped = only(then, now);
    const out = [];
    if (added.length) out.push(list('#7c2d12', `${added.length} not played in ${p}.`, added, `Played in ${y}, with how many shows.`));
    if (dropped.length) out.push(list('#1f2937', `${dropped.length} rested.`, dropped, `Played in ${p} but not in ${y}.`));

    const movers = [...now.songs].filter(([k]) => then.songs.has(k))
        .map(([k, v]) => ({ name: v.name, a: then.songs.get(k).pct, b: v.pct }))
        .filter(m => m.a !== m.b).sort((x, z) => Math.abs(z.b - z.a) - Math.abs(x.b - x.a)).slice(0, 8);
    if (movers.length) out.push({
        bg: '#0c4a6e',
        html: () => eyebrow(`${y} against ${p}`) + headline('Biggest movers.') +
            sub(`Share of shows. Hollow dot: ${p}. Solid dot: ${y}.`, .1) +
            movers.map(m => {
                const dot = (at, fill) => `<i style="position:absolute;left:${at}%;top:2px;width:12px;height:12px;margin-left:-6px;box-sizing:border-box;border-radius:50%;border:2px solid #fff;background:${fill}"></i>`;
                return `<div style="width:100%;margin-top:12px"><p style="display:flex;justify-content:space-between;gap:8px;font-size:13px;font-weight:800;margin:0 0 4px"><span>${escapeHtml(m.name)}</span><span>${m.a}% to ${m.b}%</span></p>` +
                    `<div style="position:relative;height:16px;margin:0 6px"><i style="position:absolute;top:7px;height:2px;background:rgba(255,255,255,.5);left:${Math.min(m.a, m.b)}%;width:${Math.abs(m.b - m.a)}%"></i>${dot(m.a, '#0c4a6e')}${dot(m.b, '#fff')}</div></div>`;
            }).join(''),
    });

    const row = (label, a, b) => `<tr><th style="text-align:left;padding:14px 0;font-size:14px">${escapeHtml(label)}</th><td style="font-size:22px;opacity:.7">${escapeHtml(a)}</td><td style="font-size:34px;font-weight:900">${escapeHtml(b)}</td></tr>`;
    out.push({
        bg: '#312e81',
        html: () => eyebrow('How much it changed') + headline('The two years.') +
            `<table style="width:100%;text-align:right;margin-top:16px"><tr><td></td><th>${p}</th><th>${y}</th></tr>` +
            row('Shows with setlists', then.shows, now.shows) + row('Different songs', then.songs.size, now.songs.size) +
            row('Typical set length', then.median, now.median) + row('New since the previous show', `${then.change}%`, `${now.change}%`) + `</table>`,
    });
    return out;
}