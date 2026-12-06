/**
 * GigList Wrapped — "Share my year" summary card.
 *
 * One static 1080×1920 (story-sized) PNG drawn on a canvas, shared through the
 * native share sheet or saved — the same approach as collection-collage.js,
 * stats-share.js and weezer-wednesday.js. Because pixels are baked in when it's
 * drawn, collection photos can be used even though their URLs expire later.
 *
 * Deliberately left out: buddies (other people) and the next show (where you'll be).
 *
 * Entry: openWrappedCard(d, col) — d is computeWrapped()'s result, col the
 * year's collection { items, urls } (or null). Lazy-loaded from wrapped.js.
 */

const W = 1080, H = 1920;
const MODAL_ID = 'wrapped-card-modal';
const FONT = `system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif`;
const MONTHS = ['J','F','M','A','M','J','J','A','S','O','N','D'];
const MONTHS_FULL = ['January','February','March','April','May','June','July','August','September','October','November','December'];

let _canvas = null;
let _year = null;
let _prevFocus = null;

// ─── helpers ─────────────────────────────────────────────────────────────────
const cleanUrl = (u) => (typeof u === 'string' && /^https?:\/\//i.test(u)) ? u : '';
const imgOf = (g) => {
    const own = (g?.ArtistImages?.length ? g.ArtistImages : [g?.SpotifyImageUrl]).map(cleanUrl).filter(Boolean);
    return own[0] || (g?.LineupImages || []).map(i => cleanUrl(i?.url)).find(Boolean) || '';
};
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const safeColor = (c) => (typeof c === 'string' && /^#[0-9a-f]{3,8}$/i.test(c.trim()) ? c.trim() : '#1e293b');

// crossOrigin so the canvas stays exportable; anything without CORS just resolves null
function loadImage(url, ms = 6000) {
    return new Promise((resolve) => {
        if (!url) { resolve(null); return; }
        const img = new Image();
        const t = setTimeout(() => resolve(null), ms);
        img.crossOrigin = 'anonymous';
        img.onload  = () => { clearTimeout(t); resolve(img); };
        img.onerror = () => { clearTimeout(t); resolve(null); };
        img.src = url;
    });
}

function font(ctx, px, weight = 900, italic = false) {
    ctx.font = `${italic ? 'italic ' : ''}${weight} ${px}px ${FONT}`;
}

// Shrink to fit maxW (down to minPx), then ellipsise
function fitText(ctx, text, maxW, px, minPx, weight = 900, italic = false) {
    let size = px;
    font(ctx, size, weight, italic);
    while (ctx.measureText(text).width > maxW && size > minPx) { size -= 2; font(ctx, size, weight, italic); }
    let t = text;
    while (ctx.measureText(t).width > maxW && t.length > 1) t = t.slice(0, -2) + '…';
    return { text: t, size };
}

function coverDraw(ctx, img, x, y, w, h) {
    const r = Math.max(w / img.width, h / img.height);
    const sw = w / r, sh = h / r;
    ctx.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, x, y, w, h);
}

function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
}

function eyebrow(ctx, text, x, y) {
    font(ctx, 30, 800);
    ctx.fillStyle = 'rgba(255,255,255,.75)';
    if ('letterSpacing' in ctx) ctx.letterSpacing = '5px';
    ctx.fillText(text.toUpperCase(), x, y);
    if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
    ctx.fillStyle = '#fff';
}

// ─── drawing ─────────────────────────────────────────────────────────────────
async function draw(canvas, d, col) {
    const ctx = canvas.getContext('2d');
    ctx.textBaseline = 'alphabetic';
    const X = 90, CW = W - X * 2;

    // Images first (all in parallel, each optional)
    const mosaicUrls = d.artistList.map(a => imgOf(a.gig)).filter(Boolean).slice(0, 6);
    const topUrl = d.top ? imgOf(d.top.gig) : '';
    const coverItems = col?.items?.length
        ? [...col.items].filter(i => col.urls[i.photos?.[0]]).slice(0, 6) : [];
    const fresh = d.firstTimerList.filter(a => imgOf(a.gig)).slice(0, 6);
    const [mosaic, topImg, covers, freshImgs] = await Promise.all([
        Promise.all(mosaicUrls.map(u => loadImage(u))),
        loadImage(topUrl),
        Promise.all(coverItems.map(i => loadImage(cleanUrl(col.urls[i.photos[0]])))),
        coverItems.length ? Promise.resolve([]) : Promise.all(fresh.map(a => loadImage(imgOf(a.gig)))),
    ]);

    // Background
    const bg = ctx.createLinearGradient(0, 0, W * .6, H);
    bg.addColorStop(0, '#4338ca'); bg.addColorStop(.6, '#7c3aed'); bg.addColorStop(1, '#db2777');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    // Faint artist mosaic behind the header (3×2)
    const tiles = mosaic.filter(Boolean);
    if (tiles.length >= 3) {
        ctx.save();
        ctx.globalAlpha = .28;
        const tw = W / 3, th = 380;
        tiles.slice(0, 6).forEach((img, i) => coverDraw(ctx, img, (i % 3) * tw, Math.floor(i / 3) * th, tw, th));
        ctx.restore();
        const fade = ctx.createLinearGradient(0, 300, 0, 780);
        fade.addColorStop(0, 'rgba(67,56,202,0)'); fade.addColorStop(1, 'rgba(76,52,212,1)');
        ctx.fillStyle = fade; ctx.fillRect(0, 300, W, 480);
    }

    ctx.fillStyle = '#fff';
    // Header
    eyebrow(ctx, 'GigList Wrapped', X, 170);
    font(ctx, 112, 900, true);
    ctx.fillText(`My ${d.year}`, X, 290);
    ctx.fillText('in gigs', X, 400);

    // Stats row
    const stats = [[d.shows, d.shows === 1 ? 'show' : 'shows'], [d.artists, d.artists === 1 ? 'artist' : 'artists'], [d.venues, d.venues === 1 ? 'venue' : 'venues']];
    const colW = CW / 3;
    stats.forEach(([n, label], i) => {
        const x = X + i * colW;
        const f = fitText(ctx, String(n), colW - 20, 150, 80);
        font(ctx, f.size); ctx.fillText(f.text, x, 590);
        font(ctx, 36, 700); ctx.globalAlpha = .85; ctx.fillText(label, x, 640); ctx.globalAlpha = 1;
    });

    let y = 720;
    const divider = () => { ctx.fillStyle = 'rgba(255,255,255,.18)'; ctx.fillRect(X, y, CW, 2); ctx.fillStyle = '#fff'; y += 60; };

    // Top artist / festival
    if (d.top) {
        divider();
        const R = 110, cx = X + R, cy = y + R - 10;
        ctx.save();
        ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.closePath();
        ctx.fillStyle = 'rgba(255,255,255,.2)'; ctx.fill();
        if (topImg) { ctx.clip(); coverDraw(ctx, topImg, cx - R, cy - R, R * 2, R * 2); }
        ctx.restore();
        ctx.lineWidth = 6; ctx.strokeStyle = '#fff';
        ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();
        if (!topImg) { font(ctx, 110); ctx.textAlign = 'center'; ctx.fillText((d.top.name[0] || '?').toUpperCase(), cx, cy + 40); ctx.textAlign = 'left'; }

        const tx = X + R * 2 + 50, tw = W - X - tx;
        eyebrow(ctx, d.top.allTime > d.top.count ? 'Seen most' : (d.top.festival ? 'Festival of the year' : 'Top artist'), tx, y + 30);
        const name = fitText(ctx, d.top.name, tw, 76, 44);
        font(ctx, name.size); ctx.fillText(name.text, tx, y + 120);
        font(ctx, 36, 600); ctx.globalAlpha = .9;
        const verb = d.top.festival ? 'Went' : 'Seen';
        ctx.fillText(`${verb} ${d.top.count === 1 ? 'once' : plural(d.top.count, 'time')} this year`, tx, y + 175);
        if (d.top.allTime > d.top.count) ctx.fillText(`${d.top.allTime} times since ${d.top.firstYear}`, tx, y + 225);
        ctx.globalAlpha = 1;
        y += 270;
    }

    // Venue of the year
    if (d.venue) {
        divider();
        eyebrow(ctx, 'Room of the year', X, y);
        const v = fitText(ctx, d.venue.name, CW, 68, 40);
        font(ctx, v.size); ctx.fillText(v.text, X, y + 85);
        font(ctx, 36, 600); ctx.globalAlpha = .9;
        ctx.fillText(d.venue.shows > 1 ? `${plural(d.venue.shows, 'show')} there this year` : (d.venue.allTime > 1 ? `${plural(d.venue.allTime, 'visit')} since ${d.venue.firstYear}` : 'A first visit'), X, y + 140);
        ctx.globalAlpha = 1;
        y += 170;
    }

    // Busiest month + bars
    if (d.busiestCount > 0 && d.shows > 1) {
        divider();
        eyebrow(ctx, `Busiest month · ${MONTHS_FULL[d.busiestIdx]}`, X, y);
        const max = Math.max(...d.months, 1), gap = 14, bw = (CW - gap * 11) / 12, bh = 90, base = y + 35 + bh;
        d.months.forEach((c, i) => {
            const h = c ? Math.max(8, Math.round((c / max) * bh)) : 0;
            ctx.fillStyle = i === d.busiestIdx ? '#fff' : 'rgba(255,255,255,.35)';
            if (h) { roundRect(ctx, X + i * (bw + gap), base - h, bw, h, 8); ctx.fill(); }
            ctx.fillStyle = 'rgba(255,255,255,.8)'; font(ctx, 24, 800); ctx.textAlign = 'center';
            ctx.fillText(MONTHS[i], X + i * (bw + gap) + bw / 2, base + 36);
            ctx.textAlign = 'left';
        });
        ctx.fillStyle = '#fff';
        y += 190;
    }

    // Collection covers, else first-timer faces
    const coverImgs = covers.map((img, i) => ({ img, item: coverItems[i] }));
    if (coverImgs.length && y <= 1600) {
        divider();
        const n = col.count ?? col.items.length;
        eyebrow(ctx, `${plural(n, 'item')} added to the collection`, X, y);
        const s = Math.min((CW - 5 * 18) / 6, 1740 - (y + 35));
        coverImgs.forEach(({ img, item }, i) => {
            const x = X + i * (s + 18), top = y + 35;
            ctx.save(); roundRect(ctx, x, top, s, s, 18); ctx.clip();
            ctx.fillStyle = safeColor(item.hero_color); ctx.fillRect(x, top, s, s);
            if (img) coverDraw(ctx, img, x, top, s, s);
            ctx.restore();
        });
        y += 35 + s + 40;
    } else if (freshImgs.filter(Boolean).length && y <= 1600) {
        divider();
        const ft = d.firstTimerCount ?? d.firstTimerList.length;
        eyebrow(ctx, `${plural(ft, 'artist')} new to me`, X, y);
        const r = 58;
        freshImgs.filter(Boolean).forEach((img, i) => {
            const cx = X + r + i * (r * 2 + 22), cy = y + 40 + r;
            ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.clip();
            coverDraw(ctx, img, cx - r, cy - r, r * 2, r * 2); ctx.restore();
            ctx.lineWidth = 4; ctx.strokeStyle = '#fff'; ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
        });
    }

    // Footer
    ctx.fillStyle = 'rgba(0,0,0,.22)'; ctx.fillRect(0, H - 130, W, 130);
    ctx.fillStyle = '#fff'; font(ctx, 44, 900, true); ctx.fillText('GigList', X, H - 50);
    font(ctx, 30, 600); ctx.globalAlpha = .85; ctx.textAlign = 'right';
    ctx.fillText('Track every show you go to', W - X, H - 52);
    ctx.textAlign = 'left'; ctx.globalAlpha = 1;
}

// ─── modal ───────────────────────────────────────────────────────────────────
function onKey(e) {
    if (e.key === 'Escape') { e.stopPropagation(); closeWrappedCard(); }
}

export function closeWrappedCard() {
    document.getElementById(MODAL_ID)?.remove();
    document.removeEventListener('keydown', onKey, true);
    _canvas = null;
    _prevFocus?.focus?.();
}

export async function openWrappedCard(d, col) {
    closeWrappedCard();
    _prevFocus = document.activeElement;
    _year = d.year;

    const btn = 'border:0;border-radius:999px;padding:14px 24px;font:900 14px/1 inherit;letter-spacing:.04em;text-transform:uppercase;cursor:pointer';
    const el = document.createElement('div');
    el.id = MODAL_ID;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', `Share your ${d.year} in gigs`);
    el.style.cssText = 'position:fixed;inset:0;z-index:10003;background:rgba(10,8,30,.92);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:16px;box-sizing:border-box;color:#fff';
    el.innerHTML =
        `<div style="position:relative;height:min(72vh,calc((100vw - 32px) * 16 / 9));aspect-ratio:9/16;border-radius:18px;overflow:hidden;background:#312e81;box-shadow:0 12px 40px rgba(0,0,0,.5)">` +
        `<canvas id="wrapped-card-canvas" width="${W}" height="${H}" style="width:100%;height:100%;display:block"></canvas>` +
        `<div id="wrapped-card-loading" style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-weight:800">Making your card…</div></div>` +
        `<div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:center">` +
        `<button type="button" data-card="share" hidden disabled style="${btn};background:#fff;color:#111827">Share</button>` +
        `<button type="button" data-card="save" disabled style="${btn};background:rgba(255,255,255,.16);color:#fff">Save image</button>` +
        `<button type="button" data-card="close" style="${btn};background:none;color:#fff;text-decoration:underline">Close</button></div>`;

    el.addEventListener('click', (e) => { if (e.target === el) closeWrappedCard(); });
    el.querySelector('[data-card="close"]').addEventListener('click', closeWrappedCard);
    el.querySelector('[data-card="save"]').addEventListener('click', save);
    el.querySelector('[data-card="share"]').addEventListener('click', share);
    document.body.appendChild(el);
    document.addEventListener('keydown', onKey, true);
    el.querySelector('[data-card="close"]').focus();

    const canvas = el.querySelector('#wrapped-card-canvas');
    try {
        await document.fonts?.ready;
        await draw(canvas, d, col);
    } catch (e) {
        console.warn('[WrappedCard] draw failed:', e?.message || e);
    }
    if (!canvas.isConnected) return;   // closed while drawing
    _canvas = canvas;
    el.querySelector('#wrapped-card-loading')?.remove();
    el.querySelector('[data-card="save"]').disabled = false;
    const shareBtn = el.querySelector('[data-card="share"]');
    if (navigator.share && navigator.canShare) { shareBtn.hidden = false; shareBtn.disabled = false; }
    window.track?.('wrapped_card_made', { year: d.year });
}

const fileName = () => `giglist-wrapped-${_year}.png`;

function save() {
    if (!_canvas) return;
    try {
        const a = document.createElement('a');
        a.download = fileName();
        a.href = _canvas.toDataURL('image/png');
        a.click();
    } catch (e) {
        console.warn('[WrappedCard] save failed:', e?.message || e);
        window.showToast?.('Couldn’t save the image', 'error');
    }
}

async function share() {
    if (!_canvas || !navigator.share) return;
    try {
        const blob = await new Promise(resolve => _canvas.toBlob(resolve, 'image/png'));
        if (!blob) throw new Error('empty image');
        const file = new File([blob], fileName(), { type: 'image/png' });
        if (navigator.canShare({ files: [file] })) await navigator.share({ files: [file], title: `My ${_year} in gigs` });
        else save();
    } catch (e) {
        if (e?.name !== 'AbortError') {
            console.warn('[WrappedCard] share failed:', e?.message || e);
            window.showToast?.('Couldn’t share — try Save image', 'error');
        }
    }
}