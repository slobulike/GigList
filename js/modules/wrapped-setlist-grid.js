// Band Wrapped: the "Every song, every show" slide. One column per show, one row per song that came or
// went, with the core songs (75%+ of shows) folded away. The whole year fits the screen width.
import { escapeHtml } from './utils.js';
import { analyseSets, changesAt } from './setlist-phases.js';

const BG = '#0b1f4d', PLAIN = '#93c5fd';
const SLOT_COLOURS  = ['#fbbf24', '#34d399', '#f472b6', '#c084fc', '#fb923c'];   // one per rotating song
const PHASE_COLOURS = { mixing: '#93c5fd', shuffling: '#93c5fd', locked: '#ffffff', rotating: '#fbbf24' };
const WORDS = ['', 'One', 'Two', 'Three', 'Four', 'Five'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function dayMonth(raw) {
    const s = String(raw ?? '');
    const uk = s.match(/^(\d{1,2})\/(\d{1,2})\/\d{4}$/), iso = s.match(/^\d{4}-(\d{2})-(\d{2})$/);
    const [d, m] = uk ? [uk[1], uk[2]] : iso ? [iso[2], iso[1]] : [];
    return m && MONTHS[m - 1] ? `${Number(d)} ${MONTHS[m - 1]}` : s;
}
const listNames = (names, max = 3) => names.slice(0, max).join(', ') + (names.length > max ? ` +${names.length - max} more` : '');

export function setlistGridSlide(d, { eyebrow, headline, sub }) {
    const sets = d.sets, n = sets.length;
    const an = analyseSets(sets);
    const fullCount = Math.max(1, an.full.length);
    const plays = (r) => [...r.at].filter(i => !an.short.has(i)).length;
    const all = [...an.songs].map(([k, r]) => ({ k, name: r.name, at: r.at, n: plays(r), first: Math.min(...r.at) }));
    const core = all.filter(r => r.n >= fullCount * .75).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
    const moving = all.filter(r => r.n < fullCount * .75);
    const rot = an.phases.find(p => p.type === 'rotating');
    const slot = new Map((rot?.songKeys || []).map((k, i) => [k, SLOT_COLOURS[i]]));
    const byFirst = (a, b) => a.first - b.first || a.at.size - b.at.size || a.name.localeCompare(b.name);
    const nameOf = (k) => an.songs.get(k).name;

    const most = (p) => p && p.shows * 2 >= fullCount;   // the headline only names a phase that covers most of the year
    const title = most(rot) ? `One slot. ${WORDS[rot.songKeys.length]} songs.`
        : most(an.phases.find(p => p.type === 'shuffling')) ? 'Always changing.'
        : `${all.length} songs.`;
    const PHASE_TEXT = {
        mixing:    () => ['Mixing it up', 'the set kept changing'],
        shuffling: () => ['Shuffling', 'big changes most nights'],
        locked:    (p) => ['Locked in', `same songs, ${p.shows} shows running`],
        rotating:  (p) => ['Rotating', `${p.shows} shows, one changing slot`],
    };
    const legend = an.phases.map(p => {
        const [label, text] = PHASE_TEXT[p.type](p);
        const from = dayMonth(sets[p.from].date), to = dayMonth(sets[p.to].date);
        const span = `${from.split(' ')[1] === to.split(' ')[1] ? from.split(' ')[0] : from} to ${to}`;
        return `<p style="font-size:12px;line-height:1.35;margin:0 0 3px;padding-left:14px;position:relative"><i style="position:absolute;left:0;top:4px;width:8px;height:8px;border-radius:2px;background:${PHASE_COLOURS[p.type]}"></i><b>${label}</b> ${escapeHtml(span)}: ${text}.</p>`;
    }).join('');
    let story = '';
    if (rot?.ordered) {
        story = `${rot.songKeys.map(nameOf).join(', then ')}: that exact order for ${rot.ordered} shows.`;
        if (rot.late) {
            const due = sets[rot.late.dueAt], came = sets[rot.late.cameAt];
            story += ` Then a twist: ${rot.late.song} was due at ${due.venue || dayMonth(due.date)}, but came a show later, ${came.city ? `in ${came.city}` : came.venue ? `at ${came.venue}` : `on ${dayMonth(came.date)}`}.`;
        }
    }

    const describe = (i) => {
        const s = sets[i], head = [dayMonth(s.date), s.venue].filter(Boolean).join(' · ');
        if (an.short.has(i)) return [head, `Short set: ${s.songs.length} song${s.songs.length === 1 ? '' : 's'}.`];
        const c = changesAt(sets, an, i);
        if (!c) return [head, `First full setlist of the year: ${s.songs.length} songs.`];
        if (!c.in.length && !c.out.length) return [head, 'Same songs as the show before.'];
        return [head, [c.in.length && `In: ${listNames(c.in)}.`, c.out.length && `Out: ${listNames(c.out)}.`].filter(Boolean).join(' ')];
    };

    const LABEL = 'min(34%,132px)';
    const gridHtml = (rows, h) => {
        const cells = rows.map((r, y) => [...r.at].map(x =>
            `<rect x="${x + .08}" y="${y + .1}" width=".84" height=".8" fill="${slot.get(r.k) || PLAIN}"${an.short.has(x) ? ' opacity=".45"' : ''}/>`).join('')).join('');
        const stripes = rows.map((r, y) => `<rect x="0" y="${y + .1}" width="${n}" height=".8" fill="#fff" opacity=".07"/>`).join('');
        const news = sets.map((s, i) => changesAt(sets, an, i)?.in.length || 0), top = Math.max(1, ...news);
        const bars = news.map((v, x) => (v ? `<rect x="${x + .08}" y="${(1 - Math.max(.12, v / top)).toFixed(3)}" width=".84" height="${Math.max(.12, v / top).toFixed(3)}" fill="#fff" opacity=".8"/>` : '')).join('');
        const spans = an.phases.map(p => `<i style="position:absolute;top:0;height:4px;border-radius:2px;left:${(p.from / n * 100).toFixed(2)}%;width:${((p.to - p.from + 1) / n * 100).toFixed(2)}%;background:${PHASE_COLOURS[p.type]}"></i>`).join('');
        // Month names under the first show of each month, skipped where they would collide
        let last = -99;
        const months = sets.map((s, x) => {
            const m = dayMonth(s.date).split(' ')[1];
            if (!m || (x && m === dayMonth(sets[x - 1].date).split(' ')[1]) || (x - last) / n < .12) return '';
            const end = x / n > .9;
            if (end && (x - last) / n < .22) return '';
            last = x;
            return `<span style="position:absolute;${end ? 'right:0' : `left:${(x / n * 100).toFixed(2)}%`}">${m}</span>`;
        }).join('');
        const left = (html, style = '') => `<div style="width:${LABEL};flex:none;box-sizing:border-box;padding-right:8px;${style}">${html}</div>`;
        return `<div style="display:flex;margin-bottom:4px">${left('New songs', 'font-size:10px;opacity:.75;align-self:flex-end;line-height:1')}` +
                `<div style="flex:1;position:relative;padding-top:8px">${spans}<svg viewBox="0 0 ${n} 1" preserveAspectRatio="none" style="display:block;width:100%;height:22px" aria-hidden="true">${bars}</svg></div></div>` +
            `<div style="display:flex">` +
                left(rows.map(r => `<div data-row="${escapeHtml(r.k)}" style="height:${h}px;line-height:${h}px;font-size:${Math.min(11, h - 1)}px;font-weight:${slot.has(r.k) ? 900 : 600};color:${slot.get(r.k) || '#fff'};white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(r.name)}</div>`).join('')) +
                `<div data-plot style="flex:1;position:relative"><svg viewBox="0 0 ${n} ${rows.length}" preserveAspectRatio="none" style="display:block;width:100%;height:${h * rows.length}px" aria-hidden="true">${stripes}${cells}</svg>` +
                `<i data-cursor hidden style="position:absolute;top:-34px;bottom:0;width:max(2px,${(100 / n).toFixed(2)}%);background:rgba(255,255,255,.28);box-shadow:0 0 0 1px rgba(255,255,255,.7);border-radius:2px;pointer-events:none"></i></div></div>` +
            `<div style="display:flex;height:14px;font-size:10px;opacity:.7;margin-top:2px">${left('')}<div style="flex:1;position:relative">${months}</div></div>`;
    };

    // Rows that fit without scrolling; when there are too many, the most-played (and any rotating songs) stay
    const layout = () => {
        const room = (window.innerHeight || 700) - 415 - an.phases.length * 20 - (story ? 54 : 0);
        const fit = Math.max(8, Math.floor(room / 11));
        const keep = moving.length <= fit ? moving
            : [...moving].sort((a, b) => Number(slot.has(b.k)) - Number(slot.has(a.k)) || b.n - a.n || a.first - b.first).slice(0, fit);
        return { rows: [...keep].sort(byFirst), h: Math.max(11, Math.min(16, Math.floor(room / Math.max(1, keep.length)))) };
    };
    const pill = (attr, text) => `<button type="button" ${attr} aria-expanded="false" style="background:rgba(255,255,255,.14);color:#fff;border:0;border-radius:999px;padding:7px 12px;font:inherit;font-size:12px;font-weight:800;cursor:pointer">${escapeHtml(text)}</button>`;
    const step = (dir, label, sign) => `<button type="button" data-step="${dir}" aria-label="${label}" style="flex:none;width:36px;height:36px;border-radius:50%;border:0;background:rgba(255,255,255,.14);color:#fff;font:inherit;font-size:18px;font-weight:800;cursor:pointer">${sign}</button>`;

    return {
        bg: BG,
        html: () => {
            const { rows, h } = layout(), hidden = moving.length - rows.length;
            return eyebrow('Every song, every show') + headline(title) +
                (title !== `${all.length} songs.` ? sub(`${all.length} songs across ${n} setlists.`, .1) : '') +
                `<div style="display:flex;flex-wrap:wrap;gap:6px;margin:0 0 10px">` +
                    (core.length ? pill('data-core', `${core.length} core song${core.length === 1 ? '' : 's'}`) : '') +
                    (hidden > 0 ? pill('data-more', `+ ${hidden} more songs`) : '') + `</div>` +
                `<div data-list data-core-list hidden style="max-height:42vh;overflow:auto;margin:0 0 10px"><p style="font-size:12px;opacity:.8;margin:0 0 8px">Played at three quarters of full-length shows or more.</p><div style="display:flex;flex-wrap:wrap;gap:6px">` +
                    core.map(r => `<span style="background:rgba(255,255,255,.14);border-radius:999px;padding:5px 10px;font-size:12px;font-weight:700">${escapeHtml(r.name)} ${r.n}</span>`).join('') + `</div></div>` +
                (rows.length ? `<div data-grid style="width:100%;overscroll-behavior:contain;touch-action:pan-y;cursor:crosshair">${gridHtml(rows, h)}</div>` : sub('Nothing else came or went.', .2)) +
                `<div style="display:flex;align-items:center;gap:10px;margin:8px 0">${step(-1, 'Previous show', '‹')}` +
                `<p data-read aria-live="polite" style="flex:1;font-size:12px;line-height:1.35;min-height:49px;margin:0;display:flex;flex-direction:column;justify-content:center"><b>${rows.length ? 'Slide a finger across the grid' : 'Step through the shows'}</b><span>See what came in and out each night.</span></p>` +
                `${step(1, 'Next show', '›')}</div>` + legend +
                (story ? `<p style="font-size:12px;line-height:1.4;font-weight:700;margin:6px 0 0">${escapeHtml(story)}</p>` : '');
        },
        after: (stage) => {
            const grid = stage.querySelector('[data-grid]'), read = stage.querySelector('[data-read]');
            let at = -1, down = false;
            const say = ([head, text]) => {
                read.firstElementChild.textContent = head;
                read.lastElementChild.textContent = text;
            };
            const pick = (i) => {
                i = Math.max(0, Math.min(n - 1, i));
                if (i === at) return;
                at = i;
                const cur = stage.querySelector('[data-cursor]');
                if (cur) { cur.hidden = false; cur.style.left = `${(i / n * 100).toFixed(2)}%`; }
                say(describe(i));
            };
            const fromX = (e) => {
                const r = stage.querySelector('[data-plot]').getBoundingClientRect();
                if (e.clientX >= r.left - 4) pick(Math.floor((e.clientX - r.left) / r.width * n));
            };
            if (grid) {
                grid.addEventListener('click', (e) => e.stopPropagation());   // don't advance the story
                grid.addEventListener('pointerdown', (e) => {
                    const k = e.target.closest?.('[data-row]')?.dataset.row, r = k && all.find(x => x.k === k);
                    if (r) { say([r.name, `At ${r.at.size} of ${n} setlists.`]); at = -1; return; }
                    down = true;
                    try { grid.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
                    fromX(e);
                });
                grid.addEventListener('pointermove', (e) => { if (down) fromX(e); });
                ['pointerup', 'pointercancel'].forEach(t => grid.addEventListener(t, () => { down = false; }));
            }
            stage.querySelectorAll('[data-step]').forEach(b => b.addEventListener('click', () => {
                const dir = Number(b.dataset.step);
                pick(at < 0 ? (dir > 0 ? 0 : n - 1) : at + dir);
            }));
            const coreBtn = stage.querySelector('[data-core]'), coreList = stage.querySelector('[data-core-list]');
            coreList?.addEventListener('click', (e) => e.stopPropagation());
            coreBtn?.addEventListener('click', () => {
                const open = coreList.hidden;
                coreList.hidden = !open;
                if (grid) grid.hidden = open;
                coreBtn.setAttribute('aria-expanded', String(open));
            });
            const more = stage.querySelector('[data-more]'), label = more?.textContent;
            more?.addEventListener('click', () => {
                const open = more.getAttribute('aria-expanded') !== 'true', fit = layout();
                grid.innerHTML = open ? gridHtml([...moving].sort(byFirst), 13) : gridHtml(fit.rows, fit.h);
                grid.style.maxHeight = open ? '42vh' : '';
                grid.style.overflowY = open ? 'auto' : '';
                more.textContent = open ? 'Show fewer' : label;
                more.setAttribute('aria-expanded', String(open));
                if (coreList && !coreList.hidden) coreBtn.click();
                at = -1;
            });
        },
    };
}