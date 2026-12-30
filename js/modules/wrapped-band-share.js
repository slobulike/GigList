// Band Wrapped extras: stat slides, public snapshot, and year-over-year comparisons.
import { escapeHtml } from './utils.js';

// Same rule as computeBandWrapped's songKey: letters and digits in any script ("Aint" = "Ain't").
// (An ASCII-only key turned non-Latin titles into '' and dropped them from the song slides.)
const key = (t) => { const s = String(t ?? '').toLowerCase().trim(); return s.replace(/[^\p{L}\p{M}\p{N}]+/gu, '') || s; };
const escapeAttr = (v) => escapeHtml(String(v ?? '')).replace(/'/g, '&#39;');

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

    // (Setlist DNA was cut to keep the story short: the matrix and the song web say the same thing)
    const out = [matrix];
    const web = songWeb(d, sets, rows, pairs, colour, { eyebrow, headline, sub });
    if (web) out.push(web);
    else {
        // Too few songs for a web: fall back to the list of favourite pairs
        const top = [...pairs.values()].filter(p => p.n > 1).sort((a, b) => b.n - a.n).slice(0, 6);
        if (top.length) out.push({
            bg: '#064e3b',
            html: () => eyebrow('What follows what') + headline('Favourite pairs.') +
                top.map(p => `<p style="font-size:16px;font-weight:800;margin:12px 0 0">${escapeHtml(p.a)}, then ${escapeHtml(p.b)} <span style="opacity:.7">${p.n} times</span></p>`).join(''),
        });
    }
    return out;
}

// ─── Song web ────────────────────────────────────────────────────────────────
// The band at the centre, the year's most-played songs around it (the top few on the inner ring, node size =
// shows played), a faint spoke to each, and a brighter line between two songs that were played back to
// back at two or more shows. Tap a song to read its numbers. Names sit on the side away from the centre,
// so no circle covers them.
const WEB_MAX = 10;
const LABEL_W = 27;   // a name's width, as % of the web: just under the gap between two inner songs
function songWeb(d, sets, rows, pairs, colour, { eyebrow, headline, sub }) {
    const nodes = rows.slice(0, WEB_MAX);
    const n = nodes.length;
    if (n < 4) return null;
    const total = sets.length;
    const idx = new Map(nodes.map((r, i) => [key(r.name), i]));

    // Back-to-back pairs among the web's songs, both orders merged
    const links = new Map();
    pairs.forEach(p => {
        const a = idx.get(key(p.a)), b = idx.get(key(p.b));
        if (a == null || b == null || a === b) return;
        const k = a < b ? `${a}-${b}` : `${b}-${a}`;
        const e = links.get(k) || { a: Math.min(a, b), b: Math.max(a, b), n: 0 };
        e.n += p.n; links.set(k, e);
    });
    const edges = [...links.values()].filter(e => e.n >= 2);
    const maxEdge = Math.max(1, ...edges.map(e => e.n));
    // What each song was most often followed by (for the tap read-out)
    const nextOf = new Map();
    pairs.forEach(p => { const k = key(p.a), cur = nextOf.get(k); if (!cur || p.n > cur.n) nextOf.set(k, p); });

    const plays = nodes.map(r => r.at.size);
    const maxP = Math.max(...plays), minP = Math.min(...plays);
    const dia = (r) => 8 + (maxP === minP ? 3 : 6 * (r.at.size - minP) / (maxP - minP));
    const staples = nodes.filter(r => colour(r) === '#fff').length;
    const inner = n <= 6 ? 0 : Math.min(4, Math.max(3, staples));   // more than 4 and the names run into each other
    const pos = nodes.map((r, i) => {
        let rad, at, cnt, off = 0;
        if (!inner)         { rad = 33; at = i;         cnt = n; }
        else if (i < inner) { rad = 20; at = i;         cnt = inner; off = Math.PI / cnt; }
        else                { rad = 40; at = i - inner; cnt = n - inner; off = cnt % 2 ? 0 : Math.PI / cnt; }
        const a = -Math.PI / 2 + off + (at / cnt) * Math.PI * 2;
        return { r, x: 50 + rad * Math.cos(a), y: 50 + rad * Math.sin(a), d: dia(r) };
    });
    const f1 = (v) => v.toFixed(1);
    const lines = pos.map(p => `<line x1="50" y1="50" x2="${f1(p.x)}" y2="${f1(p.y)}" stroke="#fff" stroke-opacity=".22" stroke-width="${(0.25 + 0.6 * p.r.at.size / total).toFixed(2)}" stroke-linecap="round"/>`)
        .concat(edges.map(e => {
            const A = pos[e.a], B = pos[e.b], t = e.n / maxEdge;
            return `<line x1="${f1(A.x)}" y1="${f1(A.y)}" x2="${f1(B.x)}" y2="${f1(B.y)}" stroke="#fbbf24" stroke-opacity="${(0.35 + 0.55 * t).toFixed(2)}" stroke-width="${(0.4 + 1.1 * t).toFixed(2)}" stroke-linecap="round"/>`;
        }));
    const short = (t) => { const s = String(t); return s.length > 16 ? s.slice(0, 15) + '…' : s; };
    const node = (p, i) =>
        `<button type="button" data-song="${i}" aria-label="${escapeHtml(`${p.r.name}, ${p.r.at.size} of ${total} shows`)}" class="w-in" ` +
        `style="--d:${(.25 + i * .05).toFixed(2)}s;position:absolute;left:${f1(p.x - p.d / 2)}%;top:${f1(p.y - p.d / 2)}%;width:${f1(p.d)}%;aspect-ratio:1;padding:0;border:0;background:none;cursor:pointer;color:inherit">` +
        `<span style="display:flex;width:100%;height:100%;border-radius:50%;align-items:center;justify-content:center;background:${colour(p.r)};color:#3b0764;font-weight:900;font-size:clamp(9px,2.8vw,14px);box-shadow:0 0 0 2px rgba(0,0,0,.25)">${p.r.at.size}</span>` +
        `<span aria-hidden="true" style="position:absolute;${p.y < 50 ? 'bottom' : 'top'}:100%;left:${f1(50 - LABEL_W / p.d * 50)}%;width:${f1(LABEL_W / p.d * 100)}%;margin:2px 0;text-align:center;font-size:9px;font-weight:800;line-height:1.1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-shadow:0 1px 3px rgba(0,0,0,.6)">${escapeHtml(short(p.r.name))}</span></button>`;
    const img = typeof d.image === 'string' && /^https?:\/\//i.test(d.image) ? d.image : '';
    const centre = `<div class="w-in" style="--d:.1s;position:absolute;left:42%;top:42%;width:16%;aspect-ratio:1;border-radius:50%;overflow:hidden;border:2px solid #fff;box-sizing:border-box;background:#fff;color:#3b0764;display:flex;align-items:center;justify-content:center;font-weight:900;font-size:clamp(14px,4vw,22px)">` +
        (img ? `<img src="${escapeHtml(img)}" alt="" style="width:100%;height:100%;object-fit:cover">` : escapeHtml(String(d.band || '?').charAt(0).toUpperCase())) + `</div>`;

    const bestPair = [...pairs.values()].sort((a, b) => b.n - a.n)[0];
    const idle = bestPair && bestPair.n > 1
        ? `Most played back to back: ${bestPair.a}, then ${bestPair.b} (${bestPair.n} times). Tap a song.`
        : 'Tap a song.';
    const readout = (i) => {
        const r = nodes[i], nx = nextOf.get(key(r.name));
        const pct = Math.round(r.at.size / total * 100);
        return `${r.name}: played at ${r.at.size} of ${total} shows (${pct}%).` + (nx && nx.n > 1 ? ` Usually followed by ${nx.b} (${nx.n} times).` : '');
    };

    return {
        bg: '#3b0764',
        html: () => eyebrow('How the set fits together') + headline('The song web.') +
            sub('Bigger and nearer the middle: played more. Gold lines: played back to back.', .1) +
            `<div style="position:relative;width:min(100%,42vh,360px);aspect-ratio:1;margin:6px auto 8px">` +
            `<svg class="w-in" style="--d:.15s;position:absolute;inset:0;width:100%;height:100%" viewBox="0 0 100 100" aria-hidden="true">${lines.join('')}</svg>` +
            centre + pos.map(node).join('') + `</div>` +
            `<p data-read aria-live="polite" style="font-size:13px;font-weight:800;min-height:36px;margin:14px 0 0;text-align:center">${escapeHtml(idle)}</p>`,
        after: (stage) => {
            const read = stage.querySelector('[data-read]');
            stage.querySelectorAll('[data-song]').forEach(b => b.addEventListener('click', () => {
                stage.querySelectorAll('[data-song]').forEach(x => x.firstElementChild.style.outline = '');
                b.firstElementChild.style.outline = '3px solid #fff';
                if (read) read.textContent = readout(Number(b.dataset.song));
            }));
        },
    };
}

// Public snapshot: no buddies, no "you were there", no next show, capped for RPC limits
export function bandPayload(d) {
    const { upcoming, venueList, fans, you, ...rest } = d;   // `you` = the viewer's own shows: never shared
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
    // Rotation ("Songs swapped per show"): average share of each night's songs not played at the previous show with a setlist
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
    const added = only(now, then), dropped = only(then, now);
    const out = [];

    // In and out: songs back (or new) this year, and songs rested — one slide, two scrolling lists
    if (added.length || dropped.length) {
        const group = (title, line, rows, delay) => rows.length
            ? `<div class="w-in" style="--d:${delay}s;width:100%;margin:0 0 14px"><p style="font-size:20px;font-weight:900;margin:0 0 2px">${escapeHtml(title)}</p>` +
              `<p style="font-size:13px;font-weight:600;opacity:.8;margin:0 0 8px">${escapeHtml(line)}</p>` +
              `<div data-list style="display:flex;flex-wrap:wrap;gap:6px;max-height:20vh;overflow:auto">${rows.map(r => pillChip(`${r.name} ${r.n}×`)).join('')}</div></div>`
            : '';
        out.push({
            bg: '#7c2d12',
            html: () => eyebrow(`${y} against ${p}`) + headline('In and out.') +
                group(`${added.length} in`, `Played in ${y}, not in ${p} (with how many shows).`, added, .2) +
                group(`${dropped.length} rested`, `Played in ${p}, not in ${y}.`, dropped, .35),
            after: (stage) => stage.querySelectorAll('[data-list]').forEach(el => el.addEventListener('click', e => e.stopPropagation())),
        });
    }

    // The two years: the headline numbers, then the songs whose share of shows moved most
    const movers = [...now.songs].filter(([k]) => then.songs.has(k))
        .map(([k, v]) => ({ name: v.name, a: then.songs.get(k).pct, b: v.pct }))
        .filter(m => m.a !== m.b).sort((x, z) => Math.abs(z.b - z.a) - Math.abs(x.b - x.a)).slice(0, 4);
    // The bigger number in each row is the bold one (both on a tie): "bigger", not "better" — none of
    // these has a right answer, but which year was bigger is what the eye looks for first.
    const cell = (v, big, unit) => `<td style="font-size:${big ? 26 : 18}px;font-weight:${big ? 900 : 600};opacity:${big ? 1 : .65}">${escapeHtml(`${v}${unit}`)}</td>`;
    const row = (label, a, b, unit = '') => `<tr><th style="text-align:left;padding:8px 0;font-size:13px">${escapeHtml(label)}</th>${cell(a, a >= b, unit)}${cell(b, b >= a, unit)}</tr>`;
    const dot = (at, fill) => `<i style="position:absolute;left:${at}%;top:2px;width:12px;height:12px;margin-left:-6px;box-sizing:border-box;border-radius:50%;border:2px solid #fff;background:${fill}"></i>`;
    out.push({
        bg: '#312e81',
        html: () => eyebrow('How much it changed') + headline('The two years.') +
            `<table class="w-in" style="--d:.15s;width:100%;text-align:right;margin-top:4px"><tr><td></td><th>${p}</th><th>${y}</th></tr>` +
            row('Shows with setlists', then.shows, now.shows) + row('Different songs', then.songs.size, now.songs.size) +
            row('Typical set length', then.median, now.median) + row('Songs swapped per show', then.change, now.change, '%') + `</table>` +
            (movers.length
                ? `<div class="w-in" style="--d:.4s;width:100%;margin-top:14px"><p style="font-size:11px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;opacity:.75;margin:0 0 2px">Biggest movers · share of shows</p>` +
                  `<p style="font-size:11px;opacity:.7;margin:0 0 4px">Hollow dot: ${p}. Solid dot: ${y}.</p>` +
                  movers.map(m => `<div style="width:100%;margin-top:8px"><p style="display:flex;justify-content:space-between;gap:8px;font-size:12px;font-weight:800;margin:0 0 3px"><span>${escapeHtml(m.name)}</span><span>${m.a}% to ${m.b}%</span></p>` +
                      `<div style="position:relative;height:16px;margin:0 6px"><i style="position:absolute;top:7px;height:2px;background:rgba(255,255,255,.5);left:${Math.min(m.a, m.b)}%;width:${Math.abs(m.b - m.a)}%"></i>${dot(m.a, '#312e81')}${dot(m.b, '#fff')}</div></div>`).join('') + `</div>`
                : ''),
    });
    return out;
}