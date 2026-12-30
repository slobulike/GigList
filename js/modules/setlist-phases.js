// Setlist phases: finds the patterns in a run of setlists (locked in, rotating, shuffling).
// Pure functions, no DOM and no app state, so any screen can use them.
//
// Input: sets = [{ date, venue, city?, songs: [name, ...] }], one per show, oldest first.
// A phase is only reported when its pattern is clear. No clear pattern = no phase.

// Letters and digits in any script, so "Aint" = "Ain't" and non-Latin titles still count.
export const songKey = (t) => { const s = String(t ?? '').toLowerCase().trim(); return s.replace(/[^\p{L}\p{M}\p{N}]+/gu, '') || s; };

const LOCKED_MIN   = 4;     // shows in a row with the same songs
const ROTATING_MIN = 6;     // shows in a row where only one slot changes, and changes every night
const ROTATING_MAX_SONGS = 5;
const FRESH_MIN    = 0.2;   // shuffling: share of the set not played at the show before
const SHUFFLE_MIN  = 8;     // shows; a shorter stretch (4 to 7) is only called "mixing"
const MIXING_MIN   = 4;
const DISTINCT_MIN = 0.8;   // shuffling: share of different sets (a band alternating two fixed sets isn't shuffling)

const same = (a, b) => a.size === b.size && [...a].every(k => b.has(k));

function findRotation(S) {
    let best = null;
    for (let a = 0; a + ROTATING_MIN <= S.length; a++) {
        let core = new Set(S[a]);
        for (let b = a + 1; b < S.length; b++) {
            core = new Set([...core].filter(k => S[b].has(k)));
            const size = core.size + 1;
            if (S[b].size !== S[a].size || S[a].size > size || same(S[b], S[b - 1])) break;
            if (S[a].size !== size) continue;
            const n = b - a + 1;
            if (n < ROTATING_MIN || n <= (best?.seq.length || 0)) continue;
            const seq = S.slice(a, b + 1).map(s => [...s].find(k => !core.has(k)));
            const tally = new Map();
            seq.forEach(k => tally.set(k, (tally.get(k) || 0) + 1));
            if (tally.size < 2 || tally.size > ROTATING_MAX_SONGS || Math.min(...tally.values()) < 2) continue;
            best = { a, b, seq, keys: [...tally.keys()] };
        }
    }
    return best;
}

function findLocked(S, free) {
    let best = null;
    for (let a = 0; a < S.length;) {
        let b = a;
        while (b + 1 < S.length && free(b) && free(b + 1) && same(S[b + 1], S[a])) b++;
        if (b - a + 1 >= LOCKED_MIN && b - a > (best ? best.b - best.a : -1)) best = { a, b };
        a = b + 1;
    }
    return best;
}

// The stretch where the share of new songs stays furthest above FRESH_MIN
function findShuffle(S, share, min, free) {
    let best = null, sum = 0, from = 1;
    for (let i = 1; i < S.length; i++) {
        if (!free(i - 1) || !free(i)) { sum = 0; from = i + 1; continue; }
        sum += share[i] - FRESH_MIN;
        if (sum < 0) { sum = 0; from = i + 1; continue; }
        // The show before the first change belongs to the stretch only if nothing came before it
        const a = from === 1 ? 0 : from, n = i - a + 1;
        if (n < min || (best && sum <= best.sum)) continue;
        const mid = share.slice(from, i + 1).sort((x, y) => x - y)[Math.floor((n - 1) / 2)];
        const distinct = new Set(S.slice(a, i + 1).map(s => [...s].sort().join('|'))).size;
        if (mid >= FRESH_MIN && distinct >= n * DISTINCT_MIN) best = { a, b: i, sum, distinct };
    }
    return best;
}

/**
 * @returns {{ songs: Map, short: Set<number>, full: number[], phases: object[] }}
 *   songs  : key -> { name, at: Set of set indexes }
 *   short  : indexes of sets far shorter than usual (incomplete, or a festival slot); left out of the phases
 *   full   : indexes of every other set
 *   phases : [{ type: 'locked'|'rotating'|'shuffling'|'mixing', from, to, shows, ... }] in date order.
 *            from/to are indexes into `sets`; `shows` leaves out short sets.
 */
export function analyseSets(sets) {
    const songs = new Map();
    const keys = sets.map((s, i) => {
        const set = new Set();
        s.songs.forEach(name => {
            const k = songKey(name);
            if (!k) return;
            set.add(k);
            if (!songs.has(k)) songs.set(k, { name, at: new Set() });
            songs.get(k).at.add(i);
        });
        return set;
    });
    const lens = keys.map(s => s.size).sort((a, b) => a - b);
    const median = lens.length ? lens[Math.floor(lens.length / 2)] : 0;
    const short = new Set(), full = [];
    keys.forEach((s, i) => { if (!s.size || (median >= 8 && s.size < median * 0.6)) short.add(i); else full.push(i); });

    const S = full.map(i => keys[i]);
    const share = S.map((s, i) => (i ? [...s].filter(k => !S[i - 1].has(k)).length / s.size : 0));
    const taken = new Set(), phases = [];
    const free = (i) => !taken.has(i);
    const add = (type, p, extra = {}) => {
        for (let i = p.a; i <= p.b; i++) taken.add(i);
        phases.push({ type, from: full[p.a], to: full[p.b], shows: p.b - p.a + 1, ...extra });
    };

    const rot = findRotation(S);
    if (rot) {
        const k = rot.keys.length, seq = rot.seq;
        let run = 0;                                    // shows from the start in one exact repeating order
        if (new Set(seq.slice(0, k)).size === k) { run = k; while (run < seq.length && seq[run] === seq[run - k]) run++; }
        const ordered = run >= k * 2 ? run : 0;
        // The order breaks because the song that was due comes exactly one show later
        const due = seq[run - k];
        const late = ordered && run + 1 < seq.length && seq[run + 1] === due
            ? { song: songs.get(due).name, dueAt: full[rot.a + run], cameAt: full[rot.a + run + 1] } : null;
        add('rotating', rot, { songKeys: ordered ? seq.slice(0, k) : rot.keys, ordered, late });
    }
    const shuffle = findShuffle(S, share, SHUFFLE_MIN, free);
    if (shuffle) add('shuffling', shuffle, { distinct: shuffle.distinct });
    const locked = findLocked(S, free);
    if (locked) add('locked', locked);
    if (!shuffle) {
        const mixing = findShuffle(S, share, MIXING_MIN, free);
        if (mixing) add('mixing', mixing);
    }
    phases.sort((a, b) => a.from - b.from);
    return { songs, short, full, phases };
}

/** What changed at show i against the last full set before it. null when there's nothing to compare. */
export function changesAt(sets, analysis, i) {
    if (analysis.short.has(i)) return null;
    const prev = analysis.full[analysis.full.indexOf(i) - 1];
    if (prev == null) return null;
    const names = (from, to) => {
        const other = new Set(sets[to].songs.map(songKey));
        return [...new Map(sets[from].songs.map(n => [songKey(n), n]))].filter(([k]) => k && !other.has(k)).map(([, n]) => n);
    };
    return { in: names(i, prev), out: names(prev, i) };
}