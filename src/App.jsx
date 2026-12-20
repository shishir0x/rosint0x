import { useState, useCallback, useEffect, useMemo, useRef, Component } from "react";
import { normalizeUsername } from "./normalizeUsername.js";
import { dynamicallyBlocked } from "./blocklist.js";
import { createPostLookup, fetchWithBackoff } from "./postLookup.js";
import { arcticFirst } from "./arcticFirst.js";
import { readSearchParams, buildSearchUrl } from "./searchParams.js";
import { formatExportItems, toCsv, toJson, downloadTextFile } from "./exportResults.js";
import { parseRedditLink } from "./parseRedditLink.js";
import ThreadView from "./ThreadView.jsx";

// ─── API Config ───────────────────────────────────────────────────────────────

const ARCTIC = "https://arctic-shift.photon-reddit.com";
const PULLPUSH = "https://api.pullpush.io";
const REDDIT_BASE = "https://www.reddit.com";
const LIMIT = 100;

// Parent posts for comment cards, batched and cached by ID.
const lookupPost = createPostLookup({ base: ARCTIC });

// Usernames that have requested removal. Lowercase, no "u/" prefix.
// Adding a name here makes the site refuse to query the archives for it.
// SHA-256 hashes of removed usernames (lowercased, "u/" stripped).
// Hashed so the names appear nowhere in the repo or the shipped bundle.
const BLOCKED_HASHES = [];
async function isBlockedUser(name) {
    const norm = normalizeUsername(name).toLowerCase();
    if (!norm) return false;
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(norm));
    const hex = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
    return BLOCKED_HASHES.includes(hex) || await dynamicallyBlocked(hex);
}

function buildUrls(username, type, pagination = {}, dateFilters = {}) {
    const base = [
        `limit=${LIMIT}`,
        `sort=desc`,
        `author=${encodeURIComponent(username)}`,
    ];

    if (dateFilters.subreddit) {
        base.push(`subreddit=${encodeURIComponent(dateFilters.subreddit)}`);
    }

    // NSFW is a post-only field; Arctic Shift honors over_18 server-side.
    if (type === "posts" && dateFilters.over18 != null) {
        base.push(`over_18=${dateFilters.over18}`);
    }

    if (pagination.before) {
        base.push(`before=${pagination.before}`);
    } else if (dateFilters.dateTo) {
        base.push(`before=${dateFilters.dateTo}`);
    }

    if (pagination.after) {
        base.push(`after=${pagination.after}`);
    } else if (dateFilters.dateFrom) {
        base.push(`after=${dateFilters.dateFrom}`);
    }

    const qs = base.join("&");

    // Keyword search: the param name differs per archive (and per type on
    // Arctic). Arctic only allows it alongside author/subreddit — author is
    // always present here — and rejects it for very active users; fetchBoth
    // treats that failure as a degrade to PullPush, not an Arctic outage.
    let arcticQs = qs;
    let pullpushQs = qs;
    if (dateFilters.keywords) {
        const kw = encodeURIComponent(dateFilters.keywords);
        arcticQs += type === "posts" ? `&query=${kw}` : `&body=${kw}`;
        pullpushQs += `&q=${kw}`;
    }

    return {
        arctic: type === "posts"
            ? `${ARCTIC}/api/posts/search?${arcticQs}`
            : `${ARCTIC}/api/comments/search?${arcticQs}`,
        pullpush: type === "posts"
            ? `${PULLPUSH}/reddit/search/submission/?test&${pullpushQs}`
            : `${PULLPUSH}/reddit/search/comment/?test&${pullpushQs}`,
    };
}

// ─── Helpers ───────

function timeAgo(utc) {
    const s = Math.floor(Date.now() / 1000 - utc);
    if (s < 60) return `${s}s ago`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m ago`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}h ago`;
    const d = Math.floor(h / 24);
    if (d < 365) return `${d}d ago`;
    return `${Math.floor(d / 365)}y ago`;
}

function fullTimestamp(utc) {
    // Reddit created_utc is UTC seconds; rendered in the viewer's local timezone.
    return new Date(utc * 1000).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "long",
    });
}

// Relative date ("3d ago") with a fast custom tooltip showing the exact time on
// hover. Uses a scoped group (group/time) so it isn't triggered by the card's
// own group-hover, and a 75ms fade instead of the browser's slow native title.
function HoverTime({ utc }) {
    return (
        <span className="relative inline-block group/time">
            {timeAgo(utc)}
            <span className="pointer-events-none absolute top-full left-0 mt-1 z-50 whitespace-nowrap rounded border border-[#343536] bg-[#0d0d0d] px-2 py-1 text-[11px] text-[#d7dadc] opacity-0 group-hover/time:opacity-100 transition-opacity duration-75 shadow-lg shadow-black/40">
                {fullTimestamp(utc)}
            </span>
        </span>
    );
}

// Wraps a clickable image and shows a hint that follows the cursor. Uses a
// fixed-position tooltip so it appears instantly at the pointer and isn't
// clipped by the card's overflow-hidden.
function HoverImageHint({ hint, className = "", children }) {
    const [pos, setPos] = useState(null);
    const track = (e) => setPos({ x: e.clientX, y: e.clientY });
    let style;
    if (pos) {
        const vw = window.innerWidth || document.documentElement.clientWidth || 0;
        // Keep the tooltip on-screen near the right edge; fall back to a plain
        // offset if the viewport width isn't available.
        const left = vw ? Math.min(pos.x + 14, vw - 180) : pos.x + 14;
        style = { left, top: pos.y + 14 };
    }
    return (
        <div className={className} onMouseEnter={track} onMouseMove={track} onMouseLeave={() => setPos(null)}>
            {children}
            {pos && (
                <span
                    className="pointer-events-none fixed z-[100] whitespace-nowrap rounded border border-[#343536] bg-[#0d0d0d] px-2 py-1 text-[11px] text-[#d7dadc] shadow-lg shadow-black/40"
                    style={style}
                >
                    {hint}
                </span>
            )}
        </div>
    );
}

function fmtNum(n) {
    if (n == null) return "0";
    if (Math.abs(n) >= 1000) return `${(n / 1000).toFixed(1)}k`;
    return String(n);
}

function fmtBig(n) {
    if (n == null) return null;
    if (Math.abs(n) >= 1e6) return `${(n / 1e6).toFixed(1)}m`;
    if (Math.abs(n) >= 1000) return `${(n / 1000).toFixed(1)}k`;
    return String(n);
}

function getPostThumbnail(post) {
    try {
        if (post.preview?.images?.length) {
            const src = post.preview.images[0].source?.url;
            if (src) return src.replace(/&amp;/g, "&");
        }
    } catch { /* ignore */ }
    try {
        if (post.media_metadata) {
            const first = Object.values(post.media_metadata)[0];
            if (first?.s?.u) return first.s.u.replace(/&amp;/g, "&");
        }
    } catch { /* ignore */ }
    const imageExts = ["jpg", "jpeg", "png", "gif"];
    if (post.url && imageExts.includes(post.url.split(".").pop()?.toLowerCase()))
        return post.url;
    return null;
}

function getCommentImage(comment) {
    try {
        if (comment.media_metadata) {
            const first = Object.values(comment.media_metadata)[0];
            if (first?.s?.u) return first.s.u.replace(/&amp;/g, "&");
        }
    } catch { /* ignore */ }
    return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Retries with exponential backoff (see fetchWithBackoff), but only for
// failures that can plausibly clear on their own: 429 rate limits, 5xx,
// Arctic's 422 "Timeout" under load, and network errors. Other 4xx (404s,
// Arctic's 422 keyword rejection for very active users) fail fast so
// fetchBoth can degrade to PullPush instead of stalling behind doomed retries.
async function safeFetch(url, { retry = true, onRetry, retryArcticTimeout, signal } = {}) {
    const res = await fetchWithBackoff(url, {
        init: { headers: { Accept: "application/json" }, signal },
        retries: retry ? undefined : 0,
        retryArcticTimeout,
        onRetry,
    });
    if (!res) return { data: [], ok: false };
    try {
        const json = await res.json();
        return { data: json?.data ?? [], ok: true };
    } catch {
        return { data: [], ok: false };
    }
}

async function fetchTimeSeries(key, { precision = "hour", hours = 24 } = {}) {
    const before = Date.now();
    const after = before - hours * 60 * 60 * 1000;

    const url =
        `${ARCTIC}/api/time_series` +
        `?key=${encodeURIComponent(key)}` +
        `&precision=${encodeURIComponent(precision)}` +
        `&after=${after}` +
        `&before=${before}`;

    const { data } = await safeFetch(url);
    return data.map((p) => ({
        date: new Date(p.date * 1000),
        value: p.value,
    }));
}

function formatChartTick(date, precision, spanHours = 24) {
    if (spanHours >= 24 * 3) {
        return date.toLocaleDateString([], { weekday: "short" });
    }
    if (precision === "minute" || precision === "hour") {
        return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    }
    return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

function buildLinePath(points, width, height, padding) {
    if (!points.length) return "";

    const innerWidth = width - padding.left - padding.right;
    const innerHeight = height - padding.top - padding.bottom;

    const minX = points[0].date.getTime();
    const maxX = points[points.length - 1].date.getTime();
    const maxY = Math.max(...points.map((p) => p.value), 1);

    return points.map((p, i) => {
        const x =
            padding.left +
            ((p.date.getTime() - minX) / Math.max(maxX - minX, 1)) * innerWidth;
        const y =
            height -
            padding.bottom -
            (p.value / maxY) * innerHeight;
        return `${i === 0 ? "M" : "L"} ${x} ${y}`;
    }).join(" ");
}

function mergeSeries(leftSeries, rightSeries, leftKey = "left", rightKey = "right") {
    const byTs = new Map();

    for (const point of leftSeries) {
        const ts = point.date.getTime();
        byTs.set(ts, { date: point.date, [leftKey]: point.value, [rightKey]: 0 });
    }

    for (const point of rightSeries) {
        const ts = point.date.getTime();
        const existing = byTs.get(ts);
        if (existing) {
            existing[rightKey] = point.value;
        } else {
            byTs.set(ts, { date: point.date, [leftKey]: 0, [rightKey]: point.value });
        }
    }

    return Array.from(byTs.values()).sort((a, b) => a.date - b.date);
}

function ratioSeries(numeratorSeries, denominatorSeries) {
    const denominatorMap = new Map(
        denominatorSeries.map((point) => [point.date.getTime(), point.value])
    );

    return numeratorSeries
        .map((point) => {
            const denominator = denominatorMap.get(point.date.getTime());
            if (!denominator) return null;
            return { date: point.date, value: point.value / denominator };
        })
        .filter(Boolean);
}

// Resolves with the page as soon as Arctic answers. `rest`, when set, resolves
// with PullPush merged in; see arcticFirst.
async function fetchBoth(username, type, pagination = {}, dateFilters = {}, { onRetry, onSourceDone, signal } = {}) {
    // Recheck on pagination too; a removal may have been approved since search.
    if (await isBlockedUser(username)) return { items: [], sources: [], arcticDown: false, pullpushDown: false, rest: null };
    const { arctic, pullpush } = buildUrls(username, type, pagination, dateFilters);
    // A keyword search Arctic refuses for a very active user is not retried;
    // it degrades to PullPush.
    const arcticRequest = safeFetch(arctic, {
        signal,
        onRetry: onRetry ? (attempt) => onRetry("Arctic Shift", attempt) : undefined,
        retryArcticTimeout: !dateFilters.keywords,
    }).finally(() => onSourceDone?.("Arctic Shift"));
    const pullpushRequest = safeFetch(pullpush, {
        signal,
        onRetry: onRetry ? (attempt) => onRetry("PullPush", attempt) : undefined,
    }).finally(() => onSourceDone?.("PullPush"));
    return arcticFirst(arcticRequest, pullpushRequest, (arcticRes, pullpushRes) =>
        mergeArchives(type, dateFilters, arcticRes, pullpushRes));
}

function mergeArchives(type, dateFilters, arcticRes, pullpushRes) {
    const byId = new Map();
    const sources = [];

    if (arcticRes.ok && arcticRes.data.length > 0) sources.push("Arctic Shift");
    if (pullpushRes.ok && pullpushRes.data.length > 0) sources.push("PullPush");

    const addItems = (list, sourceName) => {
        for (const item of list) {
            if (!item?.id) continue;
            const existing = byId.get(item.id);
            if (!existing) {
                byId.set(item.id, { ...item, _sources: [sourceName] });
            } else if (!existing._sources.includes(sourceName)) {
                existing._sources = [...existing._sources, sourceName];
            }
        }
    };
    addItems(arcticRes.data, "Arctic Shift");
    addItems(pullpushRes.data, "PullPush");

    // PullPush ignores the over_18 param, so filter NSFW client-side (posts only;
    // comments have no over_18 field). Arctic results already match — harmless here.
    let result = [...byId.values()];
    if (type === "posts" && dateFilters.over18 != null) {
        result = result.filter((p) => p.over_18 === dateFilters.over18);
    }

    // "Deleted only": keep just removed/deleted items. Client-side only —
    // neither archive can filter on status server-side.
    if (dateFilters.deletedOnly) {
        result = result.filter((item) => {
            const s = getStatus(item, type);
            return s.removed || s.deleted;
        });
    }

    result.sort((a, b) => b.created_utc - a.created_utc);
    // A failed keyword search on Arctic (rejected for very active users) is
    // not an outage — degrade to PullPush-only instead of the maintenance screen.
    return {
        items: result,
        sources,
        arcticDown: !arcticRes.ok && !dateFilters.keywords,
        pullpushDown: !pullpushRes.ok,
    };
}

// ─── Icons ────────────────────────────────────────────────────────────────────

const IconSearch = () => (
    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
            d="M21 21l-4.35-4.35M17 11A6 6 0 1 1 5 11a6 6 0 0 1 12 0z" />
    </svg>
);

const IconArrowUp = () => (
    <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 20 20">
        <path d="M10 3l7 7H3l7-7z" />
    </svg>
);

const IconComment = () => (
    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
            d="M8 10h.01M12 10h.01M16 10h.01M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2v10z" />
    </svg>
);

const IconExternal = () => (
    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
            d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
    </svg>
);

const IconSpinner = () => (
    <svg className="w-5 h-5 animate-spin" fill="none" viewBox="0 0 24 24">
        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
    </svg>
);

const IconChevronLeft = () => (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
    </svg>
);

const IconCalendar = () => (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <rect x="3" y="5" width="18" height="16" rx="2" strokeWidth={2} />
        <path strokeLinecap="round" strokeWidth={2} d="M16 3v4M8 3v4M3 11h18" />
    </svg>
);

const IconChevronRight = () => (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
    </svg>
);

// ─── Anime Face SVG ───────────────────────────────────────────────────────────

const AnimeFace = () => (
    <svg className="anime-face-svg" viewBox="0 0 44 44" fill="none" xmlns="http://www.w3.org/2000/svg">
        <circle cx="22" cy="22" r="19" fill="white" opacity="0.97" />
        <g className="face-eye-l">
            <ellipse cx="15" cy="20" rx="4" ry="4.5" fill="#1a1a2e" />
            <ellipse cx="15" cy="20" rx="3" ry="3.5" fill="#3a3a6e" />
            <circle cx="16.5" cy="18.2" r="1.2" fill="white" />
            <circle cx="14" cy="21.5" r="0.5" fill="white" opacity="0.6" />
        </g>
        <g className="face-eye-r">
            <ellipse cx="29" cy="20" rx="4" ry="4.5" fill="#1a1a2e" />
            <ellipse cx="29" cy="20" rx="3" ry="3.5" fill="#3a3a6e" />
            <circle cx="30.5" cy="18.2" r="1.2" fill="white" />
            <circle cx="28" cy="21.5" r="0.5" fill="white" opacity="0.6" />
        </g>
        <ellipse className="face-blush" cx="10" cy="26" rx="4.5" ry="2.2" fill="#fe5301" opacity="0.45" />
        <ellipse className="face-blush" cx="34" cy="26" rx="4.5" ry="2.2" fill="#fe5301" opacity="0.45" />
        <path d="M17 28 Q22 33 27 28" stroke="#1a1a2e" strokeWidth="1.8" strokeLinecap="round" fill="none" />
        <ellipse cx="28" cy="12" rx="3" ry="1.5" fill="white" opacity="0.35" transform="rotate(-30 28 12)" />
    </svg>
);

// ─── Back Arrow overlay ───────────────────────────────────────────────────────
// Sits over the logo once a search is on screen, signalling that clicking the
// logo goes back. Drawn as a circled left-arrow. Same positioning
// trick as AnimeFace, and it fades out on hover so the two overlays never
// fight for the same 40px.

// IconChevronLeft from codex-team/icons (MIT), with the viewBox padded from its
// native 0 0 24 24 out to 30 units so the mark occupies ~40% of the box. That
// lets the <svg> be laid out at exactly 40x40 over the logo — integer edges that
// survive browser zoom — instead of being sized down and re-centred with a
// fractional translate.
//
// The padding is deliberately uneven on both axes. On y it corrects for the
// chevron's inked centre being 12.5 rather than the native 12. On x it also
// carries a nudge: minX of -2.4 (rather than the -3 that would centre it) shifts
// the mark 0.6 units, or 0.8px, to the left. Nudging here rather than with CSS
// `left` keeps the <svg> box itself on integer pixel edges.

const BackArrow = () => (
    <svg className="back-arrow-svg" viewBox="-2.4 -2.5 30 30" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        {/* Stroked chevron. Deliberately no strokeLinejoin: the apex rounding is
            baked into the path as a short curve, so adding one would round it
            twice. Only the free ends need strokeLinecap. */}
        <path
            d="M14.5 17.5L9.64142 12.6414C9.56331 12.5633 9.56331 12.4367 9.64142 12.3586L14.5 7.5"
            stroke="#fff" strokeWidth="2" strokeLinecap="round"
        />
    </svg>
);

// ─── Error Boundary ───────────────────────────────────────────────────────────
// Wraps each result card so one malformed archive record (e.g. a comment with a
// numeric parent_id) can't crash the whole page — it renders a fallback instead.

class CardBoundary extends Component {
    state = { failed: false };
    static getDerivedStateFromError() { return { failed: true }; }
    componentDidCatch() { /* swallow — bad record, nothing to recover */ }
    render() {
        if (this.state.failed) {
            return (
                <div className="bg-[#1a1a1b] border border-[#343536] rounded px-3 py-2.5 text-[12px] text-[#818384] italic">
                    This item couldn't be displayed.
                </div>
            );
        }
        return this.props.children;
    }
}

// ─── Status badges ────────────────────────────────────────────────────────────
// The reason people use an archive: seeing at a glance whether content was
// removed by a moderator vs deleted by its author, plus NSFW / distinguished
// (admin, mod) markers. Drives both the badge row and the card's border tint.

function getStatus(item, type) {
    const text = type === "posts" ? item.selftext : item.body;
    return {
        removed: text === "[removed]" || (type === "posts" && !!item.removed_by_category),
        deleted: text === "[deleted]" || item.author === "[deleted]",
    };
}

// Border color for a card, tinted red when mod-removed and amber when
// author-deleted so scanning a long list surfaces the interesting rows.
function statusBorderBase({ removed, deleted }) {
    if (removed) return "border-[#4a2626]";
    if (deleted) return "border-[#41371f]";
    return "border-[#343536]";
}
function statusBorderHover({ removed, deleted }) {
    if (removed) return "hover:border-[#6e3838]";
    if (deleted) return "hover:border-[#5f4f28]";
    return "hover:border-[#818384]";
}
function statusBorder(status) {
    return `${statusBorderBase(status)} ${statusBorderHover(status)}`;
}

const BADGE = "inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide leading-none";

function StatusBadges({ item, type }) {
    const { removed, deleted } = getStatus(item, type);
    const dist = item.distinguished;
    if (!removed && !deleted && !item.over_18 && !item.spoiler && dist !== "admin" && dist !== "moderator") {
        return null;
    }
    return (
        <>
            {removed && <span className={`${BADGE} bg-[#3a1a1a] text-[#f4776b] border border-[#5a2626]`}>Removed</span>}
            {deleted && <span className={`${BADGE} bg-[#2c2620] text-[#d6a35c] border border-[#4a3d29]`}>Deleted</span>}
            {item.over_18 && <span className={`${BADGE} bg-[#3a1420] text-[#ff5c8a] border border-[#5a2038]`}>NSFW</span>}
            {item.spoiler && <span className={`${BADGE} bg-[#272729] text-[#a8a8a9] border border-[#3a3a3b]`}>Spoiler</span>}
            {dist === "admin" && <span className={`${BADGE} bg-[#3a1400] text-[#ff6a33] border border-[#5a2810]`}>Admin</span>}
            {dist === "moderator" && <span className={`${BADGE} bg-[#12312f] text-[#4fbdba] border border-[#1d4d4a]`}>Mod</span>}
        </>
    );
}

// ─── Post Card ────────────────────────────────────────────────────────────────

function PostCard({ post, embedded = false }) {
    const [bodyOpen, setBodyOpen] = useState(false);
    const [comments, setComments] = useState(null); // null = not fetched
    const [commentsOpen, setCommentsOpen] = useState(false);
    const [commentsLoading, setCommentsLoading] = useState(false);
    const [moreCommentsCount, setMoreComments] = useState(null);

    const thumb = getPostThumbnail(post);
    const postUrl = `${REDDIT_BASE}${post.permalink}`;
    const hasBody = post.selftext && post.selftext !== "[deleted]" && post.selftext !== "[removed]";
    const status = getStatus(post, "posts");

    async function handleLoadComments() {
        if (commentsLoading) return;
        setCommentsLoading(true);
        const { data } = await safeFetch(`${ARCTIC}/api/comments/tree?link_id=t3_${post.id}&limit=25`);
        const list = [];
        let more = null;
        for (const item of data) {
            if (item.kind === "t1") list.push(item.data);
            else if (item.kind === "more") more = item.data?.count ?? null;
        }
        setComments(list);
        setMoreComments(more);
        setCommentsOpen(true);
        setCommentsLoading(false);
    }

    // First click fetches and opens. Every click after that just toggles
    // visibility — the tree is already in state, so re-opening costs no request.
    function handleToggleComments() {
        if (commentsLoading) return;
        if (comments === null) { handleLoadComments(); return; }
        setCommentsOpen((open) => !open);
    }

    // The header shows these, and an open body repeats them with a second toggle below it.
    const actions = (
        <>
            <button
                onClick={(e) => { e.preventDefault(); e.stopPropagation(); handleToggleComments(); }}
                disabled={commentsLoading}
                aria-expanded={embedded ? undefined : commentsOpen}
                className="flex items-center gap-1 hover:text-[#fe5301] transition-colors disabled:opacity-50 cursor-pointer"
            >
                <IconComment />{embedded ? "" : (commentsOpen ? "hide " : "show ")}{fmtNum(post.num_comments)} comments
            </button>
            <a
                href={postUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="flex items-center gap-1 hover:text-[#fe5301] transition-colors"
            >
                <IconExternal />open in reddit
            </a>
            {post.domain && !post.is_self && (
                <span className="flex items-center gap-1 text-[#4fbdba] truncate max-w-[200px]">
                    <IconExternal /><span className="truncate">{post.domain}</span>
                </span>
            )}
        </>
    );
    const bodyToggle = (
        <button
            aria-label={bodyOpen ? "Hide post body" : "Show post body"}
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); setBodyOpen(o => !o); }}
            className="flex items-center gap-1 ml-auto text-[#818384] hover:text-[#fe5301] transition-colors"
        >
            <svg aria-hidden="true" className={`w-3 h-3 transition-transform duration-200 ${bodyOpen ? "rotate-180" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
            </svg>
            {bodyOpen ? "hide body" : "show body"}
        </button>
    );

    return (
        <>
            <div className={`bg-[#1a1a1b] border ${statusBorder(status)} rounded overflow-hidden transition-all duration-150 hover:shadow-lg group`}>
                <div
                    role={hasBody ? "button" : undefined}
                    tabIndex={hasBody ? 0 : undefined}
                    aria-label={hasBody ? (bodyOpen ? "Hide post body" : "Show post body") : undefined}
                    onClick={hasBody ? () => setBodyOpen(o => !o) : undefined}
                    onKeyDown={hasBody ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setBodyOpen(o => !o); } } : undefined}
                    className={`block ${hasBody ? "cursor-pointer" : ""}`}
                >
                    <div className="flex">
                        <div className="flex flex-col items-center justify-start gap-1 px-2.5 py-3 bg-[#161617] min-w-[44px]">
                            <IconArrowUp />
                            <span className="text-[11px] font-bold text-[#d7dadc] leading-none">{fmtNum(post.score)}</span>
                        </div>
                        <div className="flex-1 p-3 min-w-0">
                            <div className="flex gap-3">
                                <div className="flex-1 min-w-0">
                                    <div className="flex items-center gap-1.5 text-[11px] text-[#818384] mb-1.5 flex-wrap">
                                        <span className="font-medium text-[#d7dadc]">{post.subreddit_name_prefixed}</span>
                                        <span>·</span>
                                        <HoverTime utc={post.created_utc} />
                                        <StatusBadges item={post} type="posts" />
                                        {post.link_flair_text && (
                                            <>
                                                <span>·</span>
                                                <span className="px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-[#272729] text-[#d7dadc] border border-[#343536]">
                                                    {post.link_flair_text}
                                                </span>
                                            </>
                                        )}
                                    </div>
                                    <p className="text-sm font-medium text-[#d7dadc] leading-snug mb-1.5 group-hover:text-white transition-colors break-words">
                                        {post.title}
                                    </p>
                                    <div className="flex items-center gap-3 text-[11px] text-[#818384]">
                                        {actions}
                                        {hasBody && !thumb && bodyToggle}
                                    </div>
                                </div>
                                {thumb && (
                                    <HoverImageHint hint="Open image in new tab" className="flex-shrink-0 self-start">
                                        <div
                                            role="button"
                                            tabIndex={0}
                                            onClick={(e) => { e.preventDefault(); e.stopPropagation(); window.open(thumb, "_blank", "noopener,noreferrer"); }}
                                            className="w-[70px] h-[52px] rounded overflow-hidden bg-[#272729] cursor-zoom-in">
                                            <img src={thumb} alt="" width="70" height="52" className="w-full h-full object-cover" loading="lazy"
                                                onError={(e) => { e.target.style.display = "none"; }} />
                                        </div>
                                    </HoverImageHint>
                                )}
                            </div>
                            {hasBody && thumb && (
                                <div className="flex items-center mt-2 text-[11px] text-[#818384]">
                                    {bodyToggle}
                                </div>
                            )}
                        </div>
                    </div>
                </div>

                {hasBody && bodyOpen && (
                    <div className="border-t border-[#272729] px-4 pt-3 pb-3 ml-[44px]">
                        <p className="text-[12px] text-[#d7dadc] leading-relaxed whitespace-pre-wrap break-words">
                            {post.selftext}
                        </p>
                        <div className="flex items-center gap-3 mt-3 text-[11px] text-[#818384]">{actions}{bodyToggle}</div>
                    </div>
                )}

                {/* ── Loaded comments — merged inside the post card ── */}
                {!embedded && (commentsLoading || (comments !== null && commentsOpen)) && (
                    <div className="border-t border-[#272729]">
                        {commentsLoading ? (
                            <div className="flex items-center gap-2 px-3 py-3 text-[#818384]">
                                <IconSpinner />
                                <span className="text-[11px]">Loading comments…</span>
                            </div>
                        ) : comments.length === 0 ? (
                            <p className="text-[11px] text-[#818384] italic px-3 py-2">No archived comments found.</p>
                        ) : (
                            <div className="flex flex-col gap-0">
                                <div className="px-3 py-1.5 text-[11px] text-[#818384]">
                                    {comments.length} comment{comments.length !== 1 ? "s" : ""} loaded
                                    {moreCommentsCount > 0 ? ` · +${moreCommentsCount} more not shown` : ""}
                                </div>
                                <div className="flex flex-col gap-2 px-3 pb-3">
                                    {comments.map(c => (
                                        <CommentCard key={c.id} comment={c} skipPostLoad={true} />
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>
                )}
            </div>
        </>
    );
}

// ─── Parent Chain ─────────────────────────────────────────────────────────────
// Recursively loads and displays parent comments above the main comment.
// Each level shows a "load parent comment" button; once fetched, that parent's
// own parent chain is rendered above it (same pattern as the reference site).

function ParentChain({ parentId }) {
    const [comment, setComment] = useState(null);
    const [loading, setLoading] = useState(false);

    if (typeof parentId !== "string" || !parentId.startsWith("t1_")) return null;

    async function handleLoad() {
        if (loading || comment) return;
        setLoading(true);
        const { data } = await safeFetch(`${ARCTIC}/api/comments/ids?ids=${parentId}`);
        if (data[0]) setComment(data[0]);
        setLoading(false);
    }

    return (
        <div className="border-b border-[#272729]">
            {/* Recurse: if this parent also has a parent comment, show its chain above */}
            {comment && <ParentChain parentId={comment.parent_id} />}

            {comment ? (
                /* Loaded parent — rendered as a dimmed summary row */
                <div className="flex opacity-80">
                    <div className="w-5 bg-[#161617] flex-shrink-0" />
                    <div className="flex flex-col items-center justify-start gap-1 px-2.5 py-2.5 bg-[#161617] min-w-[44px]">
                        <IconArrowUp />
                        <span className="text-[11px] font-bold text-[#d7dadc] leading-none">{fmtNum(comment.score)}</span>
                    </div>
                    <div className="flex-1 px-3 py-2.5 min-w-0">
                        <div className="flex items-center gap-1.5 text-[11px] text-[#818384] mb-1 flex-wrap">
                            <a href={`${REDDIT_BASE}/r/${comment.subreddit}`} target="_blank" rel="noopener noreferrer"
                                className="font-medium text-[#d7dadc] hover:underline">
                                {comment.subreddit_name_prefixed || `r/${comment.subreddit}`}
                            </a>
                            <span>by</span>
                            <a href={`${REDDIT_BASE}/u/${comment.author}`} target="_blank" rel="noopener noreferrer"
                                className="text-[#d7dadc] hover:underline">
                                u/{comment.author}
                            </a>
                            <span>·</span>
                            <HoverTime utc={comment.created_utc} />
                        </div>
                        <p className="text-sm text-[#818384] leading-relaxed line-clamp-3 whitespace-pre-wrap break-words">
                            {comment.body || "(no content)"}
                        </p>
                    </div>
                </div>
            ) : (
                /* Not yet loaded — show button */
                <div className="px-3 py-1.5">
                    <button
                        onClick={handleLoad}
                        disabled={loading}
                        className="flex items-center gap-1 text-[11px] text-[#818384] hover:text-[#d7dadc] hover:bg-[#272729] rounded px-2 py-0.5 transition-all disabled:opacity-50"
                    >
                        <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 15l7-7 7 7" />
                        </svg>
                        {loading ? "loading…" : "load parent comment"}
                    </button>
                </div>
            )}
        </div>
    );
}

// ─── Comment Card ─────────────────────────────────────────────────────────────

function CommentCard({ comment, isNested = false, skipPostLoad = false }) {
    const [collapsed, setCollapsed] = useState(false);
    const [lineHovered, setLineHovered] = useState(false);
    const [post, setPost] = useState(null);
    const [replies, setReplies] = useState(null); // null = not yet fetched
    const [repliesLoading, setRepliesLoading] = useState(false);
    const [moreCount, setMoreCount] = useState(null);

    const threadId = typeof comment.link_id === "string" ? comment.link_id.replace(/^t3_/, "") : undefined;
    const url = `${REDDIT_BASE}${comment.permalink}`;
    const threadUrl = threadId ? `${REDDIT_BASE}/comments/${threadId}` : url;
    const img = getCommentImage(comment);
    const status = getStatus(comment, "comments");

    useEffect(() => {
        if (!threadId || isNested || skipPostLoad) return;
        let cancelled = false;
        lookupPost(threadId)
            .then((found) => { if (!cancelled && found) setPost(found); });
        return () => { cancelled = true; };
    }, [threadId, isNested, skipPostLoad]);

    async function handleLoadReplies() {
        if (!comment.link_id || repliesLoading) return;
        setRepliesLoading(true);
        const { data } = await safeFetch(
            `${ARCTIC}/api/comments/tree?link_id=${comment.link_id}&parent_id=t1_${comment.id}&limit=25`
        );
        // The response contains the parent comment at the top level;
        // its direct children are nested in replies.data.children
        const parentItem = data.find(item => item.kind === "t1" && item.data?.id === comment.id);
        const childObjs = parentItem?.data?.replies?.data?.children || [];
        const children = [];
        let more = null;
        for (const c of childObjs) {
            if (c.kind === "t1") children.push(c.data);
            else if (c.kind === "more") more = c.data?.count ?? null;
        }
        setReplies(children);
        setMoreCount(more);
        setRepliesLoading(false);
    }

    return (
        <div className={`bg-[#1a1a1b] border ${statusBorderBase(status)} rounded overflow-hidden transition-all duration-150 ${!isNested ? `${statusBorderHover(status)} hover:shadow-lg` : ""}`}>

            {/* ── Parent post shown after auto-loading ── */}
            {post && (
                <div className="border-b border-[#343536]">
                    <PostCard post={post} embedded={true} />
                </div>
            )}

            {/* ── Parent comment chain (top-level cards only) ── */}
            {!isNested && (
                <ParentChain parentId={comment.parent_id} />
            )}

            {/* ── Comment row ── */}
            <div className="flex">
                {/* Collapse line */}
                <button
                    aria-label={collapsed ? "Expand comment" : "Collapse comment"}
                    onClick={() => setCollapsed(o => !o)}
                    onMouseEnter={() => setLineHovered(true)}
                    onMouseLeave={() => setLineHovered(false)}
                    className="relative flex-shrink-0 w-5 bg-[#161617] transition-colors"
                >
                    <span
                        className="absolute left-1/2 top-2 w-0.5 -translate-x-1/2 rounded-full transition-all duration-150"
                        style={{ background: collapsed ? "#fe5301" : lineHovered ? "#818384" : "#343536", bottom: collapsed ? 8 : 0 }}
                    />
                </button>

                {/* Score */}
                <div className="flex flex-col items-center justify-start gap-1 px-2.5 py-3 bg-[#161617] min-w-[44px]">
                    <IconArrowUp />
                    <span className="text-[11px] font-bold text-[#d7dadc] leading-none">{fmtNum(comment.score)}</span>
                </div>

                {/* Content */}
                <div className="flex-1 p-3 min-w-0">
                    {/* Header — always visible */}
                    <div className="flex items-center gap-1.5 text-[11px] text-[#818384] mb-1.5 flex-wrap">
                        <a href={`${REDDIT_BASE}/r/${comment.subreddit}`} target="_blank" rel="noopener noreferrer"
                            className="font-medium text-[#d7dadc] hover:underline">
                            {comment.subreddit_name_prefixed || `r/${comment.subreddit}`}
                        </a>
                        <span>by</span>
                        <a href={`${REDDIT_BASE}/u/${comment.author}`} target="_blank" rel="noopener noreferrer"
                            className="text-[#d7dadc] hover:underline">
                            u/{comment.author}
                        </a>
                        <span>·</span>
                        <HoverTime utc={comment.created_utc} />
                        <StatusBadges item={comment} type="comments" />
                        <span>·</span>
                        <a href={threadUrl} target="_blank" rel="noopener noreferrer"
                            className="text-[#4fbdba] hover:underline flex items-center gap-0.5">
                            view thread <IconExternal />
                        </a>
                        <span>·</span>
                        <a href={url} target="_blank" rel="noopener noreferrer"
                            className="text-[#4fbdba] hover:underline flex items-center gap-0.5">
                            view comment <IconExternal />
                        </a>
                    </div>

                    {/* Body — hidden when collapsed */}
                    {!collapsed && (
                        <>
                            {status.removed || status.deleted ? (
                                <p className="text-sm text-[#6f7071] italic leading-relaxed">
                                    {status.removed
                                        ? "This comment was removed by a moderator — the archive captured no text."
                                        : "This comment was deleted by its author — the archive captured no text."}
                                </p>
                            ) : (
                                <p className="text-sm text-[#d7dadc] leading-relaxed whitespace-pre-wrap break-words">
                                    {comment.body || "(no content)"}
                                </p>
                            )}
                            {img && (
                                <HoverImageHint hint="Open image in new tab" className="inline-block mt-2">
                                    <a href={img} target="_blank" rel="noopener noreferrer"
                                        className="block w-24 h-16 rounded overflow-hidden bg-[#272729] cursor-zoom-in">
                                        <img src={img} alt="" width="96" height="64" className="w-full h-full object-cover" loading="lazy"
                                            onError={(e) => { e.target.style.display = "none"; }} />
                                    </a>
                                </HoverImageHint>
                            )}
                        </>
                    )}
                </div>
            </div>

            {/* ── Replies section ── */}
            {!collapsed && (
                <>
                    {/* + / - button with curved connector — shown before replies load */}
                    {!replies && (
                        <div className="flex items-center py-1.5" style={{ paddingLeft: 9 }}>
                            {/* SVG curve — clickable, glows on hover, collapses comment */}
                            <button
                                aria-label="Collapse comment"
                                onClick={() => setCollapsed(true)}
                                onMouseEnter={() => setLineHovered(true)}
                                onMouseLeave={() => setLineHovered(false)}
                                className="flex-shrink-0 -mt-[14px] bg-transparent border-0 p-0 cursor-pointer"
                            >
                                <svg width="20" height="32" viewBox="0 0 20 32" fill="none">
                                    <path d="M 1 0 L 1 17 Q 1 24 8 24 L 20 24"
                                        stroke={lineHovered ? "#818384" : "#343536"} strokeWidth="1.5" strokeLinecap="round" fill="none"
                                        style={{ transition: "stroke 150ms" }} />
                                </svg>
                            </button>
                            {/* ⊕ circle button */}
                            <button
                                onClick={handleLoadReplies}
                                disabled={repliesLoading}
                                aria-label="Load replies"
                                className="w-[18px] h-[18px] rounded-full border-2 border-[#4a4a4b] bg-[#1a1a1b] flex items-center justify-center text-[#818384] hover:border-[#fe5301] hover:text-[#fe5301] transition-all disabled:opacity-40 flex-shrink-0 -ml-[1px]"
                            >
                                {repliesLoading
                                    ? <span className="text-[9px] leading-none">…</span>
                                    : <svg width="8" height="8" viewBox="0 0 8 8" fill="currentColor">
                                        <rect x="3.25" y="0" width="1.5" height="8" rx="0.75" />
                                        <rect x="0" y="3.25" width="8" height="1.5" rx="0.75" />
                                    </svg>
                                }
                            </button>
                        </div>
                    )}

                    {/* Loaded replies — SVG curve connector into each reply */}
                    {replies && (
                        <div className="flex" style={{ paddingLeft: 9 }}>
                            {/* Single vertical line connecting down from parent collapse line */}
                            <div className="flex-shrink-0 w-5 relative" style={{ marginTop: -14 }}>
                                <div className="absolute" style={{ left: 0, top: 0, bottom: 0, width: "1.5px", background: "#343536" }} />
                            </div>
                            {/* Replies column */}
                            <div className="flex-1 min-w-0">
                                {replies.length > 0 ? (
                                    <div className="flex flex-col gap-1.5 py-1.5 pr-2">
                                        {replies.map(reply => (
                                            <div key={reply.id} className="flex items-start">
                                                {/* Short horizontal branch off the vertical line */}
                                                <svg width="12" height="44" viewBox="0 0 12 44" fill="none"
                                                    className="flex-shrink-0 self-start" style={{ marginTop: 19, marginLeft: -20, color: "#343536" }}>
                                                    <path d="M 1 0 Q 1 7 8 7 L 12 7"
                                                        stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" fill="none" />
                                                </svg>
                                                <div className="flex-1 min-w-0">
                                                    <CommentCard comment={reply} isNested={true} />
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                ) : (
                                    <div className="flex items-center py-2">
                                        <svg width="12" height="14" viewBox="0 0 12 14" fill="none"
                                            className="flex-shrink-0" style={{ marginLeft: -20, color: "#343536" }}>
                                            <path d="M 1 0 Q 1 7 8 7 L 12 7"
                                                stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" fill="none" />
                                        </svg>
                                        <p className="text-[11px] text-[#818384] italic">No archived replies found.</p>
                                    </div>
                                )}
                                {moreCount > 0 && (
                                    <p className="text-[11px] text-[#818384] pl-1 pb-2">+{moreCount} more {moreCount === 1 ? "reply" : "replies"} not shown</p>
                                )}
                            </div>
                        </div>
                    )}
                </>
            )}
        </div>
    );
}

// ─── User Summary ─────────────────────────────────────────────────────────────
// Archive-wide stats for the searched account (totals, karma, first activity)
// from Arctic Shift. Renders nothing until data arrives and hides entirely on
// error/rate-limit — the search results never depend on it.

function UserSummary({ query }) {
    const [meta, setMeta] = useState(null);

    useEffect(() => {
        if (!query) return;
        let cancelled = false;

        // No retry: this badge row is decorative and hides on failure anyway.
        safeFetch(`${ARCTIC}/api/users/search?author=${encodeURIComponent(query)}&limit=1`, { retry: false })
            .then((userRes) => {
                if (cancelled) return;
                const m = userRes.data?.[0]?._meta;
                if (m) setMeta(m);
            });

        return () => { cancelled = true; };
    }, [query]);

    if (!meta) return null;

    const firstSeenTs = Math.min(...[meta.earliest_post_at, meta.earliest_comment_at].filter(Boolean));
    const firstSeen = Number.isFinite(firstSeenTs)
        ? new Date(firstSeenTs * 1000).toLocaleDateString([], { month: "short", year: "numeric" })
        : null;

    return (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mb-4 px-3 py-2 bg-[#1a1a1b] border border-[#343536] rounded text-[11px] text-[#818384]">
            <span><span className="text-[#d7dadc] font-medium">{fmtBig(meta.num_posts)}</span> archived posts</span>
            <span><span className="text-[#d7dadc] font-medium">{fmtBig(meta.num_comments)}</span> comments</span>
            {meta.total_karma != null && (
                <span><span className="text-[#d7dadc] font-medium">{fmtBig(meta.total_karma)}</span> karma</span>
            )}
            {firstSeen && (
                <span>active since <span className="text-[#d7dadc] font-medium">{firstSeen}</span></span>
            )}
        </div>
    );
}

// ─── Empty / Error ────────────────────────────────────────────────────────────

// The secondary line is deliberately generic and is shown for EVERY empty
// result, not just blocked accounts. Naming removal requests as one possible
// cause keeps the page honest, while listing it alongside the ordinary causes
// keeps the two indistinguishable — a message shown only to blocked accounts
// would defeat runDecoySearch and disclose that the person asked to be removed.
function EmptyState({ tab, hasFilters, query, onSwitchTab, onClearFilters }) {
    const otherTab = tab === "posts" ? "comments" : "posts";
    return (
        <div className="text-center py-16 text-[#818384]">
            <p className="text-sm mb-2">No {tab} found for this user.</p>
            <p className="text-[12px] text-[#5a5a5b] mb-4 max-w-md mx-auto leading-relaxed">
                Their history may not be fully indexed yet, or it may have been removed from search at the account holder's request.
            </p>
            <div className="flex flex-col items-center gap-2 text-[12px]">
                <button type="button" onClick={onSwitchTab} className="text-[#ff4500] hover:underline">
                    Switch to {otherTab} →
                </button>
                {hasFilters && (
                    <button type="button" onClick={onClearFilters} className="text-[#ff4500] hover:underline">
                        Clear date filters and retry →
                    </button>
                )}
                <a href={`https://www.reddit.com/search/?q=author%3A%22${query}%22&type=${tab}`}
                    target="_blank" rel="noopener noreferrer"
                    className="text-[#4fbdba] hover:underline">
                    Search Reddit directly →
                </a>
            </div>
        </div>
    );
}

function ErrorState({ message, onRetry }) {
    return (
        <div className="text-center py-16">
            <p className="text-sm text-red-400 mb-1">{message}</p>
            <p className="text-[11px] text-[#5a5a5b] mb-3">The archive may be temporarily unavailable.</p>
            {onRetry && (
                <button type="button" onClick={onRetry} className="text-[12px] text-[#ff4500] hover:underline">
                    Try again →
                </button>
            )}
        </div>
    );
}

// ─── Tab Button ───────────────────────────────────────────────────────────────

function TabBtn({ label, count, countIsPlus, active, onClick }) {
    return (
        <button onClick={onClick}
            className={`relative px-2.5 py-2 text-[13px] sm:px-4 sm:py-2.5 sm:text-sm font-medium transition-colors ${active ? "text-white" : "text-[#818384] hover:text-[#d7dadc]"}`}>
            {label}
            {count > 0 && (
                <span className={`ml-1.5 text-[11px] px-1.5 py-0.5 rounded-full ${active ? "bg-[#ff4500] text-white" : "bg-[#272729] text-[#818384]"}`}>
                    {countIsPlus ? `${count}+` : count}
                </span>
            )}
            {active && <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-[#ff4500] rounded-t" />}
        </button>
    );
}

// ─── Pagination ───────────────────────────────────────────────────────────────

function Pagination({ page, hasPrev, hasNext, onPrev, onNext, loading }) {
    return (
        <div className="flex items-center justify-center gap-3 mt-6">
            <button onClick={onPrev} disabled={!hasPrev || loading} aria-label="Previous page"
                className="flex items-center justify-center w-10 h-10 rounded border border-[#343536] hover:border-[#818384] text-[#d7dadc] transition-colors disabled:opacity-30 disabled:cursor-not-allowed">
                <IconChevronLeft />
            </button>
            <span className="text-[12px] text-[#818384] min-w-[60px] text-center">
                {loading ? <span className="flex justify-center"><IconSpinner /></span> : `Page ${page}`}
            </span>
            <button onClick={onNext} disabled={!hasNext || loading} aria-label="Next page"
                className="flex items-center justify-center w-10 h-10 rounded border border-[#343536] hover:border-[#818384] text-[#d7dadc] transition-colors disabled:opacity-30 disabled:cursor-not-allowed">
                <IconChevronRight />
            </button>
        </div>
    );
}

// ─── Global Chart ─────────────────────────────────────────────────────────────

function TotalActivityChart() {
    const [postsSeries, setPostsSeries] = useState([]);
    const [commentsSeries, setCommentsSeries] = useState([]);
    const [loading, setLoading] = useState(true);

    const precision = "hour";
    const hours = 24 * 7;

    useEffect(() => {
        let cancelled = false;

        async function load() {
            setLoading(true);
            const [posts, comments] = await Promise.all([
                fetchTimeSeries("global/posts/count", { precision, hours }),
                fetchTimeSeries("global/comments/count", { precision, hours }),
            ]);

            if (!cancelled) {
                setPostsSeries(posts);
                setCommentsSeries(comments);
                setLoading(false);
            }
        }

        load();
        const id = setInterval(load, 60 * 1000);

        return () => {
            cancelled = true;
            clearInterval(id);
        };
    }, []);

    const width = 900;
    const height = 391;
    const padding = { top: 12, right: 42, bottom: 42, left: 72 };

    const merged = useMemo(() => {
        const byTs = new Map();

        for (const p of postsSeries) {
            const ts = p.date.getTime();
            byTs.set(ts, { date: p.date, posts: p.value, comments: 0 });
        }

        for (const c of commentsSeries) {
            const ts = c.date.getTime();
            const existing = byTs.get(ts);
            if (existing) {
                existing.comments = c.value;
            } else {
                byTs.set(ts, { date: c.date, posts: 0, comments: c.value });
            }
        }

        return Array.from(byTs.values()).sort((a, b) => a.date - b.date);
    }, [postsSeries, commentsSeries]);

    const maxY = Math.max(
        1,
        ...merged.map((p) => Math.max(p.posts ?? 0, p.comments ?? 0))
    );

    const yTicks = 3;
    const xTicks = merged.filter((_, i) => {
        if (merged.length <= 4) return true;
        const step = Math.max(1, Math.floor(merged.length / 4));
        return i % step === 0 || i === merged.length - 1;
    });

    const postsPath = buildLinePath(
        merged.map((p) => ({ date: p.date, value: p.posts })),
        width,
        height,
        padding
    );

    const commentsPath = buildLinePath(
        merged.map((p) => ({ date: p.date, value: p.comments })),
        width,
        height,
        padding
    );

    return (
        <div className="bg-[#1a1a1b] border border-[#343536] rounded-lg overflow-hidden">
            <div className="px-4 py-2 border-b border-[#272729]">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div>
                        <h2 className="text-sm font-semibold text-white">Total Reddit posts and comments</h2>
                        <p className="text-[11px] text-[#818384] mt-0.5 whitespace-nowrap overflow-hidden text-ellipsis">
                            Global Reddit activity over the past week.
                        </p>
                    </div>
                    <div className="flex items-center gap-4 text-[12px]">
                        <div className="flex items-center gap-2 text-[#d7dadc]">
                            <span className="w-3 h-3 rounded-full bg-[#fe5301] inline-block"></span>
                            Posts
                        </div>
                        <div className="flex items-center gap-2 text-[#d7dadc]">
                            <span className="w-3 h-3 rounded-full bg-[#4fbdba] inline-block"></span>
                            Comments
                        </div>
                    </div>
                </div>
            </div>

            <div className="p-3">
                {loading ? (
                    <div className="flex items-center justify-center py-16 gap-3 text-[#818384]">
                        <IconSpinner />
                        <span className="text-sm">Loading chart…</span>
                    </div>
                ) : merged.length === 0 ? (
                    <div className="text-center py-16 text-[#818384] text-sm">
                        No chart data available right now.
                    </div>
                ) : (
                    <div className="w-full overflow-hidden">
                        <svg
                            viewBox={`0 0 ${width} ${height}`}
                            className="w-full h-auto"
                            role="img"
                            aria-label="Line chart of total Reddit posts and comments"
                        >
                            {Array.from({ length: yTicks + 1 }).map((_, i) => {
                                const value = (maxY / yTicks) * i;
                                const y =
                                    height -
                                    padding.bottom -
                                    (value / maxY) * (height - padding.top - padding.bottom);

                                return (
                                    <g key={i}>
                                        <line
                                            x1={padding.left}
                                            x2={width - padding.right}
                                            y1={y}
                                            y2={y}
                                            stroke="#2a2a2b"
                                            strokeWidth="1"
                                        />
                                        <text
                                            x={padding.left - 12}
                                            y={y + 4}
                                            textAnchor="end"
                                            fontSize="23"
                                            fill="#818384"
                                        >
                                            {fmtNum(Math.round(value))}
                                        </text>
                                    </g>
                                );
                            })}

                            {xTicks.map((p, i) => {
                                const minX = merged[0].date.getTime();
                                const maxX = merged[merged.length - 1].date.getTime();
                                const x =
                                    padding.left +
                                    ((p.date.getTime() - minX) / Math.max(maxX - minX, 1)) *
                                    (width - padding.left - padding.right);

                                return (
                                    <g key={i}>
                                        <line
                                            x1={x}
                                            x2={x}
                                            y1={padding.top}
                                            y2={height - padding.bottom}
                                            stroke="#202021"
                                            strokeWidth="1"
                                        />
                                        <text
                                            x={x}
                                            y={height - 12}
                                            textAnchor="middle"
                                            fontSize="23"
                                            fill="#818384"
                                        >
                                            {formatChartTick(p.date, precision, hours)}
                                        </text>
                                    </g>
                                );
                            })}

                            <path
                                d={postsPath}
                                fill="none"
                                stroke="#fe5301"
                                strokeWidth="3"
                                strokeLinecap="square"
                                strokeLinejoin="bevel"
                            />
                            <path
                                d={commentsPath}
                                fill="none"
                                stroke="#4fbdba"
                                strokeWidth="3"
                                strokeLinecap="square"
                                strokeLinejoin="bevel"
                            />
                        </svg>
                    </div>
                )}
            </div>
        </div>
    );
}

// ─── usePaginatedFetch ────────────────────────────────────────────────────────

function SecondaryGlobalChart({
    title,
    subtitle,
    ariaLabel,
    leftLabel,
    rightLabel,
    leftKey,
    rightKey,
    numberFormatter,
}) {
    const [leftSeries, setLeftSeries] = useState([]);
    const [rightSeries, setRightSeries] = useState([]);
    const [loading, setLoading] = useState(true);
    const precision = "hour";
    const hours = 24 * 7;
    const width = 900;
    const height = 391;
    const padding = { top: 12, right: 42, bottom: 42, left: 72 };

    useEffect(() => {
        let cancelled = false;

        async function load() {
            setLoading(true);
            const [leftBase, rightBase, leftCount, rightCount] = await Promise.all([
                fetchTimeSeries(leftKey, { precision, hours }),
                fetchTimeSeries(rightKey, { precision, hours }),
                fetchTimeSeries("global/posts/count", { precision, hours }),
                fetchTimeSeries("global/comments/count", { precision, hours }),
            ]);

            if (cancelled) return;

            setLeftSeries(ratioSeries(leftBase, leftCount));
            setRightSeries(ratioSeries(rightBase, rightCount));
            setLoading(false);
        }

        load();
        const id = setInterval(load, 60 * 1000);

        return () => {
            cancelled = true;
            clearInterval(id);
        };
    }, [hours, leftKey, precision, rightKey]);

    const merged = useMemo(
        () => mergeSeries(leftSeries, rightSeries, "left", "right"),
        [leftSeries, rightSeries]
    );

    const maxY = Math.max(1, ...merged.map((p) => Math.max(p.left ?? 0, p.right ?? 0)));
    const yTicks = 3;
    const xTicks = merged.filter((_, i) => {
        if (merged.length <= 4) return true;
        const step = Math.max(1, Math.floor(merged.length / 4));
        return i % step === 0 || i === merged.length - 1;
    });

    const leftPath = buildLinePath(
        merged.map((p) => ({ date: p.date, value: p.left })),
        width,
        height,
        padding
    );
    const rightPath = buildLinePath(
        merged.map((p) => ({ date: p.date, value: p.right })),
        width,
        height,
        padding
    );

    return (
        <div className="bg-[#1a1a1b] border border-[#343536] rounded-lg overflow-hidden">
            <div className="px-4 py-2 border-b border-[#272729]">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div>
                        <h2 className="text-sm font-semibold text-white">{title}</h2>
                        <p className="text-[11px] text-[#818384] mt-0.5 whitespace-nowrap overflow-hidden text-ellipsis">{subtitle}</p>
                    </div>
                    <div className="flex items-center gap-4 text-[12px]">
                        <div className="flex items-center gap-2 text-[#d7dadc]">
                            <span className="w-3 h-3 rounded-full bg-[#fe5301] inline-block"></span>
                            {leftLabel}
                        </div>
                        <div className="flex items-center gap-2 text-[#d7dadc]">
                            <span className="w-3 h-3 rounded-full bg-[#4fbdba] inline-block"></span>
                            {rightLabel}
                        </div>
                    </div>
                </div>
            </div>

            <div className="p-3">
                {loading ? (
                    <div className="flex items-center justify-center py-16 gap-3 text-[#818384]">
                        <IconSpinner />
                        <span className="text-sm">Loading chart...</span>
                    </div>
                ) : merged.length === 0 ? (
                    <div className="text-center py-16 text-[#818384] text-sm">
                        No chart data available right now.
                    </div>
                ) : (
                    <div className="w-full overflow-hidden">
                        <svg
                            viewBox={`0 0 ${width} ${height}`}
                            className="w-full h-auto"
                            role="img"
                            aria-label={ariaLabel}
                        >
                            {Array.from({ length: yTicks + 1 }).map((_, i) => {
                                const value = (maxY / yTicks) * i;
                                const y =
                                    height -
                                    padding.bottom -
                                    (value / maxY) * (height - padding.top - padding.bottom);

                                return (
                                    <g key={i}>
                                        <line x1={padding.left} x2={width - padding.right} y1={y} y2={y} stroke="#2a2a2b" strokeWidth="1" />
                                        <text x={padding.left - 12} y={y + 4} textAnchor="end" fontSize="23" fill="#818384">
                                            {numberFormatter(value)}
                                        </text>
                                    </g>
                                );
                            })}

                            {xTicks.map((p, i) => {
                                const minX = merged[0].date.getTime();
                                const maxX = merged[merged.length - 1].date.getTime();
                                const x =
                                    padding.left +
                                    ((p.date.getTime() - minX) / Math.max(maxX - minX, 1)) *
                                    (width - padding.left - padding.right);

                                return (
                                    <g key={i}>
                                        <line x1={x} x2={x} y1={padding.top} y2={height - padding.bottom} stroke="#202021" strokeWidth="1" />
                                        <text x={x} y={height - 12} textAnchor="middle" fontSize="23" fill="#818384">
                                            {formatChartTick(p.date, precision, hours)}
                                        </text>
                                    </g>
                                );
                            })}

                            <path d={leftPath} fill="none" stroke="#fe5301" strokeWidth="3" strokeLinecap="square" strokeLinejoin="bevel" />
                            <path d={rightPath} fill="none" stroke="#4fbdba" strokeWidth="3" strokeLinecap="square" strokeLinejoin="bevel" />
                        </svg>
                    </div>
                )}
            </div>
        </div>
    );
}

function GlobalChartsPanel({ compact }) {
    return (
        <section className={`mx-auto px-4 mb-8 ${compact ? "mt-3" : "mt-6"}`} style={{ maxWidth: '730px' }}>
            <div className="grid gap-4 md:grid-cols-2">
                <TotalActivityChart />
                <SecondaryGlobalChart
                    title="Average upvotes"
                    subtitle="Average post/comment score over the past week."
                    ariaLabel="Line chart of average post and comment upvotes"
                    leftLabel="Posts"
                    rightLabel="Comments"
                    leftKey="global/posts/sum_score"
                    rightKey="global/comments/sum_score"
                    numberFormatter={(value) => fmtNum(Math.round(value))}
                />
            </div>
        </section>
    );
}

const pageBounds = (items) => ({ firstUtc: items[0].created_utc, lastUtc: items[items.length - 1].created_utc });

function usePaginatedFetch(type) {
    const [items, setItems] = useState([]);
    const [sources, setSources] = useState([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(null);
    const [page, setPage] = useState(1);
    const [pageStack, setPageStack] = useState([]);
    const [storedFilters, setStoredFilters] = useState({});
    const [arcticDown, setArcticDown] = useState(false);
    const [pullpushDown, setPullpushDown] = useState(false);
    // Source names ("Arctic Shift", "PullPush") currently retrying the request.
    const [retryingSources, setRetryingSources] = useState([]);
    const retrying = retryingSources.length > 0;
    // Arctic's results are on screen and PullPush's have not merged in yet.
    const [pullpushPending, setPullpushPending] = useState(false);

    // Guards against a slow response landing after a newer request has already
    // rendered: only the latest call may write state. The backoff in safeFetch
    // can hold a request open for 10s+, and a PullPush merge can land 30s after
    // Arctic's results, which is plenty of time for the user to have started a
    // different search.
    const seqRef = useRef(0);
    const abortRef = useRef(null);

    useEffect(() => () => abortRef.current?.abort(), []);

    // onItems receives the page's items each time they render: once with
    // Arctic's results and again when PullPush merges in. Resolves false when
    // a newer request superseded this one before anything rendered.
    const _fetch = useCallback(async (username, pagination, filters, onItems) => {
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;
        const seq = ++seqRef.current;
        const isLatest = () => seq === seqRef.current;
        const show = ({ items: data, sources: srcs, arcticDown: down, pullpushDown: ppDown }) => {
            setItems(data);
            setSources(srcs);
            setArcticDown(down);
            setPullpushDown(!!ppDown);
            onItems(data);
        };
        const settle = () => {
            if (!isLatest()) return;
            setPullpushPending(false);
            setRetryingSources([]);
        };
        setLoading(true);
        setRetryingSources([]);
        setPullpushPending(false);
        setPullpushDown(false);
        setError(null);
        const onRetry = (source) => {
            if (!isLatest() || !source) return;
            setRetryingSources((prev) => (prev.includes(source) ? prev : [...prev, source]));
        };
        const onSourceDone = (source) => {
            if (!isLatest() || !source) return;
            setRetryingSources((prev) => (prev.includes(source) ? prev.filter((s) => s !== source) : prev));
        };
        let rest = null;
        try {
            const result = await fetchBoth(username, type, pagination, filters, {
                onRetry,
                onSourceDone,
                signal: controller.signal,
            });
            if (!isLatest()) return false;
            show(result);
            if (result.rest) {
                rest = result.rest;
                setPullpushPending(true);
                rest.then((merged) => { if (isLatest()) show(merged); })
                    .catch(() => { if (isLatest()) setPullpushDown(true); })
                    .finally(settle);
            }
            return true;
        } catch (err) {
            if (!isLatest()) return false;
            setError(err.message);
            setItems([]);
            onItems([]);
            return true;
        } finally {
            if (isLatest()) setLoading(false);
            if (!rest) settle();
        }
    }, [type]);

    const reset = useCallback(async (username, filters = {}) => {
        setPage(1);
        setPageStack([]);
        setStoredFilters(filters);
        await _fetch(username, {}, filters, (data) => {
            if (data.length > 0) setPageStack([pageBounds(data)]);
        });
    }, [_fetch]);

    const goNext = useCallback(async (username) => {
        const current = pageStack[pageStack.length - 1];
        if (!current) return;
        let added = false;
        const shown = await _fetch(username, { before: current.lastUtc }, storedFilters, (data) => {
            if (data.length === 0) return;
            // A PullPush merge replaces the entry Arctic's results added. Read
            // `added` now; React may run the updater after it changes.
            const replace = added;
            setPageStack((prev) => [...(replace ? prev.slice(0, -1) : prev), pageBounds(data)]);
            if (!replace) setPage((p) => p + 1);
            added = true;
        });
        if (shown) window.scrollTo({ top: 0, behavior: "smooth" });
    }, [_fetch, pageStack, storedFilters]);

    const goPrev = useCallback(async (username) => {
        if (pageStack.length <= 1) return;
        const newStack = pageStack.slice(0, -1);
        // The page being returned to starts where the one before it ends.
        const prevEntry = newStack[newStack.length - 2];
        let moved = false;
        const shown = await _fetch(username, prevEntry ? { before: prevEntry.lastUtc } : {}, storedFilters, (data) => {
            const stack = [...newStack];
            if (data.length > 0) stack[stack.length - 1] = pageBounds(data);
            setPageStack(stack);
            if (!moved) setPage((p) => p - 1);
            moved = true;
        });
        if (shown) window.scrollTo({ top: 0, behavior: "smooth" });
    }, [_fetch, pageStack, storedFilters]);

    // Wipe back to the empty state without touching the network. Used for blocked
    // accounts, which must render as "no results" without any archive request
    // going out — a request would both leak the lookup and let a caller infer the
    // block from the response.
    const clear = useCallback(() => {
        // Drop requests still in flight, so an earlier search's PullPush merge
        // cannot land under a blocked name.
        abortRef.current?.abort();
        seqRef.current++;
        setItems([]);
        setSources([]);
        setError(null);
        setLoading(false);
        setRetryingSources([]);
        setPullpushPending(false);
        setPage(1);
        setPageStack([]);
        setStoredFilters({});
        setArcticDown(false);
        setPullpushDown(false);
    }, []);

    return { items, sources, loading, retrying, retryingSources, pullpushPending, error, page, arcticDown, pullpushDown, reset, clear, goNext, goPrev };
}

// ─── Dino Game (shown during maintenance) ──────────────────────────────────────

function DinoGame() {
    const canvasRef = useRef(null);

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext("2d");
        const W = canvas.width;
        const H = canvas.height;
        const GROUND_Y = H - 22;
        const BG = "#1a1a1b";
        const FG = "#ff4500";
        const MUTED = "#818384";

        let state = "ready"; // ready | running | over
        const dino = { x: 28, w: 22, h: 26, y: GROUND_Y - 26, vy: 0, onGround: true };
        let obstacles = [];
        let speed = 5;
        let score = 0;
        let hi = Number(localStorage.getItem("dinoHi") || 0);
        let spawnIn = 60;
        let legFrame = 0;
        let raf;
        let last = performance.now(); // for frame-rate-independent motion

        function resetGame() {
            dino.y = GROUND_Y - dino.h;
            dino.vy = 0;
            dino.onGround = true;
            obstacles = [];
            speed = 5;
            score = 0;
            spawnIn = 60;
            legFrame = 0;
        }

        function jump() {
            if (state === "ready") { state = "running"; dino.vy = -13; dino.onGround = false; return; }
            if (state === "over") { resetGame(); state = "running"; return; }
            if (state === "running" && dino.onGround) { dino.vy = -13; dino.onGround = false; }
        }

        function spawn() {
            const h = 18 + Math.random() * 22;
            const w = 10 + Math.random() * 12;
            obstacles.push({ x: W + 10, y: GROUND_Y - h, w, h });
        }

        function drawDino() {
            const { x, y, w, h } = dino;
            ctx.fillStyle = FG;
            ctx.fillRect(x, y + 4, w - 8, h - 8);          // torso
            ctx.fillRect(x + w - 9, y, 9, 10);             // head
            ctx.fillRect(x - 3, y + 6, 4, 5);              // tail
            // legs
            ctx.fillRect(x + 2, y + h - 4, 3, 4);
            ctx.fillRect(x + w - 13, y + h - 4, 3, 4);
            if (state === "running" && dino.onGround) {
                const step = Math.floor(legFrame / 6) % 2;
                ctx.fillStyle = BG;
                if (step === 0) ctx.fillRect(x + 2, y + h - 4, 3, 4);
                else ctx.fillRect(x + w - 13, y + h - 4, 3, 4);
                ctx.fillStyle = FG;
            }
            // eye
            ctx.fillStyle = BG;
            ctx.fillRect(x + w - 4, y + 2, 2, 2);
            ctx.fillStyle = FG;
        }

        function drawCactus(o) {
            ctx.fillStyle = FG;
            ctx.fillRect(o.x + o.w / 2 - 2, o.y, 4, o.h);          // stem
            ctx.fillRect(o.x, o.y + o.h * 0.35, 3, o.h * 0.4);     // left arm
            ctx.fillRect(o.x + o.w - 3, o.y + o.h * 0.25, 3, o.h * 0.4); // right arm
        }

        function tick(now) {
            // Frame-rate-independent timestep: how many 60fps-frames this frame
            // represents. Clamped so a lag spike or 120Hz screen can't double the
            // game speed or teleport the dino through an obstacle.
            const f = Math.min(2.5, (now - last) / (1000 / 60));
            last = now;

            ctx.clearRect(0, 0, W, H);
            ctx.fillStyle = BG;
            ctx.fillRect(0, 0, W, H);

            // ground
            ctx.strokeStyle = MUTED;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(0, GROUND_Y + 0.5);
            ctx.lineTo(W, GROUND_Y + 0.5);
            ctx.stroke();

            if (state === "running") {
                dino.vy += 0.95 * f;
                dino.y += dino.vy * f;
                if (dino.y >= GROUND_Y - dino.h) { dino.y = GROUND_Y - dino.h; dino.vy = 0; dino.onGround = true; }

                spawnIn -= f;
                if (spawnIn <= 0) { spawn(); spawnIn = Math.max(45, 95 - speed * 3) + Math.random() * 45; }
                obstacles.forEach((o) => { o.x -= speed * f; });
                obstacles = obstacles.filter((o) => o.x + o.w > 0);

                for (const o of obstacles) {
                    if (dino.x < o.x + o.w && dino.x + dino.w > o.x &&
                        dino.y < o.y + o.h && dino.y + dino.h > o.y) {
                        state = "over";
                        if (score > hi) { hi = Math.floor(score); localStorage.setItem("dinoHi", String(hi)); }
                    }
                }

                score += 0.15 * f;
                speed = Math.min(18, speed + 0.006 * f);
                legFrame += f;
            }

            drawDino();
            obstacles.forEach(drawCactus);

            // score
            ctx.fillStyle = MUTED;
            ctx.font = "12px monospace";
            ctx.textAlign = "right";
            ctx.fillText(`HI ${String(Math.floor(hi)).padStart(5, "0")}  ${String(Math.floor(score)).padStart(5, "0")}`, W - 8, 16);
            ctx.textAlign = "left";

            if (state === "ready") {
                ctx.fillStyle = MUTED;
                ctx.font = "12px monospace";
                ctx.textAlign = "center";
                ctx.fillText("Press Space or tap to play", W / 2, H / 2);
                ctx.textAlign = "left";
            }
            if (state === "over") {
                ctx.fillStyle = FG;
                ctx.font = "bold 14px monospace";
                ctx.textAlign = "center";
                ctx.fillText("G A M E   O V E R", W / 2, H / 2 - 4);
                ctx.fillStyle = MUTED;
                ctx.font = "11px monospace";
                ctx.fillText("Press Space or tap to restart", W / 2, H / 2 + 14);
                ctx.textAlign = "left";
            }

            raf = requestAnimationFrame(tick);
        }

        function onKey(e) {
            const tag = e.target && e.target.tagName;
            // Don't hijack the search bar — or buttons, where Space must
            // activate the control (e.g. "Try again" right below the game).
            if (tag === "INPUT" || tag === "TEXTAREA" || tag === "BUTTON") return;
            if (e.code === "Space" || e.code === "ArrowUp") { e.preventDefault(); jump(); }
        }
        function onPointer(e) {
            e.preventDefault();
            if (document.activeElement && document.activeElement !== canvas) document.activeElement.blur();
            canvas.focus();
            jump();
        }

        window.addEventListener("keydown", onKey);
        canvas.addEventListener("pointerdown", onPointer);
        raf = requestAnimationFrame(tick);

        return () => {
            cancelAnimationFrame(raf);
            window.removeEventListener("keydown", onKey);
            canvas.removeEventListener("pointerdown", onPointer);
        };
    }, []);

    return (
        <div className="mt-6 text-center">
            <p className="text-[#818384] text-xs mb-2">Bored while you wait? Press Space or tap to jump.</p>
            <canvas
                ref={canvasRef}
                width={600}
                height={240}
                tabIndex={0}
                className="w-full max-w-md mx-auto rounded-lg border border-[#343536] cursor-pointer touch-none select-none focus:outline-none focus:border-[#ff4500]"
            />
        </div>
    );
}

// ─── Main App ─────────────────────────────────────────────────────────────────

const TABS = ["posts", "comments"];

// Keyword filter input with a search-bar style clear X (shown while non-empty).
// Used on the landing Advanced filters and above the results next to the sort.
function KeywordsInput({ keywords, setKeywords, onEnter, className = "" }) {
    return (
        <div className={`relative ${className}`}>
            <svg aria-hidden="true" className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[#818384] pointer-events-none"
                fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                    d="M21 21l-4.35-4.35M17 11A6 6 0 1 1 5 11a6 6 0 0 1 12 0z" />
            </svg>
            <input
                aria-label="Filter keywords"
                type="text"
                value={keywords}
                onChange={(e) => setKeywords(e.target.value)}
                onKeyDown={onEnter ? (e) => { if (e.key === "Enter") onEnter(); } : undefined}
                placeholder="Filter Keywords"
                className="w-full bg-[#1a1a1b] border border-[#343536] rounded pl-8 py-1 pr-7 text-[16px] sm:text-[12px] text-white placeholder-[#818384] focus:outline-none focus:border-[#ff4500] transition-colors"
            />
            {keywords && (
                <button
                    type="button"
                    aria-label="Clear keywords"
                    onClick={() => setKeywords("")}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-[#818384] hover:text-[#d7dadc] transition-colors"
                >
                    <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeWidth={2} d="M6 6l12 12M18 6L6 18" />
                    </svg>
                </button>
            )}
        </div>
    );
}

// "During" + calendar icon; the icon opens a small popup with the From/To
// date pickers. Used by both the landing Advanced filters and the results
// Filters panel; the icon turns orange while a date range is set.
function DateRangeControl({ dateFrom, dateTo, setDateFrom, setDateTo }) {
    const [open, setOpen] = useState(false);
    const ref = useRef(null);
    useEffect(() => {
        if (!open) return;
        const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
        document.addEventListener("mousedown", onDown);
        return () => document.removeEventListener("mousedown", onDown);
    }, [open]);
    return (
        <div ref={ref} className="relative flex items-center gap-1.5">
            <span className="text-[11px] text-[#818384]">During</span>
            <button
                type="button"
                aria-label="Pick date range"
                aria-expanded={open}
                onClick={() => setOpen(v => !v)}
                className={`transition-colors ${dateFrom || dateTo ? "text-[#ff4500]" : "text-[#818384] hover:text-[#d7dadc]"}`}
            >
                <IconCalendar />
            </button>
            {open && (
                <div className="absolute left-0 top-full mt-2 z-40 flex flex-col items-start gap-1 bg-[#1a1a1b] border border-[#343536] rounded p-3 shadow-lg">
                    <span className="text-[11px] text-[#818384]">From</span>
                    <input aria-label="Date from" type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)}
                        className="bg-[#0d0d0d] border border-[#343536] rounded-sm px-2 py-1 text-[16px] sm:text-[12px] text-[#d7dadc] focus:outline-none focus:border-[#ff4500] transition-colors [color-scheme:dark]" />
                    <span className="text-[11px] text-[#818384] mt-1">To</span>
                    <input aria-label="Date to" type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)}
                        className="bg-[#0d0d0d] border border-[#343536] rounded-sm px-2 py-1 text-[16px] sm:text-[12px] text-[#d7dadc] focus:outline-none focus:border-[#ff4500] transition-colors [color-scheme:dark]" />
                </div>
            )}
        </div>
    );
}

export default function App() {
    const initialParams = useMemo(() => readSearchParams(window.location.search), []);
    const initialUser = initialParams.user;
    const initialSearchStarted = useRef(false);
    const [username, setUsername] = useState(initialUser);
    const [query, setQuery] = useState(initialUser);
    const [activeTab, setActiveTab] = useState(initialParams.tab);
    const [searched, setSearched] = useState(() => !!initialUser || initialParams.dino);
    const [initialLoading, setInitialLoading] = useState(!!initialUser);
    const [dateFrom, setDateFrom] = useState(initialParams.dateFrom);
    const [dateTo, setDateTo] = useState(initialParams.dateTo);
    const [subreddit, setSubreddit] = useState(initialParams.subreddit);
    const [nsfwOnly, setNsfwOnly] = useState(initialParams.nsfwOnly); // checked = only NSFW posts
    const [deletedOnly, setDeletedOnly] = useState(initialParams.deletedOnly); // checked = only removed/deleted items
    const [keywords, setKeywords] = useState(initialParams.keywords); // full-text search within the user's history
    const [appliedSubreddit, setAppliedSubreddit] = useState(initialParams.subreddit.trim());
    const [sortOrder, setSortOrder] = useState(initialParams.sortOrder);
    const [showGraphs, setShowGraphs] = useState(false);
    const [showAdvancedFilters, setShowAdvancedFilters] = useState(
        () => Boolean(initialParams.dateFrom || initialParams.dateTo || initialParams.subreddit || initialParams.nsfwOnly || initialParams.deletedOnly || initialParams.keywords)
    );
    const [showResultsFilters, setShowResultsFilters] = useState(false);
    const [suggestionIdx, setSuggestionIdx] = useState(0);
    const EXAMPLE_USERS = ["spez", "GallowBoob", "Unidan", "kn0thing"];

    // ?dino in the URL forces the maintenance screen (which hosts the dino game)
    // so it can be tested without waiting for a real Arctic Shift outage. It
    // keeps forcing it no matter what searches or retries do — it's a test
    // hook, so it must not be clearable from the UI.
    const dinoForced = initialParams.dino;
    const [searchBlocked, setSearchBlocked] = useState(false);
    const [threadTarget, setThreadTarget] = useState(null);
    const [inputError, setInputError] = useState("");

    const posts = usePaginatedFetch("posts");
    const comments = usePaginatedFetch("comments");

    const arcticIsDown = dinoForced || posts.arcticDown || comments.arcticDown;

    // Outage state comes only from real searches. There is deliberately no
    // health ping on page load: it spent one of each visitor's Arctic Shift
    // requests before they searched, and a single failed ping showed the
    // outage banner even when searches would have worked.

    useEffect(() => {
        document.title = searched && query
            ? `u/${query} – rosint0x`
            : "rosint0x";
    }, [searched, query]);

    useEffect(() => {
        if (searched) return;
        const id = setInterval(() => setSuggestionIdx(i => (i + 1) % 4), 2500);
        return () => clearInterval(id);
    }, [searched]);

    const buildFilters = useCallback(() => {
        const f = {};
        if (dateFrom) f.dateFrom = Math.floor(new Date(dateFrom).getTime() / 1000);
        if (dateTo) f.dateTo = Math.floor(new Date(dateTo).getTime() / 1000);
        if (subreddit.trim()) f.subreddit = subreddit.trim();
        if (nsfwOnly) f.over18 = true;
        if (deletedOnly) f.deletedOnly = true;
        if (keywords.trim()) f.keywords = keywords.trim();
        return f;
    }, [dateFrom, dateTo, subreddit, nsfwOnly, deletedOnly, keywords]);

    const hasFilters = dateFrom || dateTo || subreddit.trim() || nsfwOnly || deletedOnly || keywords.trim();

    // A blocked account should be indistinguishable from one the archives simply
    // have nothing for. Announcing the block leaks that the person asked to be
    // removed, which is its own piece of information about them. So we mimic the
    // shape of a real search: the same spinner for a plausible stretch, then the
    // same empty state. Returning instantly would give it away on timing alone.
    //
    // Nothing here touches the network — posts/comments are cleared locally, and
    // UserSummary is suppressed at the render site because it would otherwise
    // fetch and display real archive counts for the account.
    const runDecoySearch = useCallback(async () => {
        posts.clear();
        comments.clear();
        setSearchBlocked(true);
        setInitialLoading(true);
        await sleep(1000 + Math.random() * 2000);
        setInitialLoading(false);
    }, [posts, comments]);

    useEffect(() => {
        if (!initialUser || initialSearchStarted.current) return;
        initialSearchStarted.current = true;
        // The initial state raises the spinner before rendering a deep link,
        // so UserSummary cannot fetch before the asynchronous block check.
        isBlockedUser(initialUser).then((blocked) => {
            if (blocked) { runDecoySearch(); return; }
            setSearchBlocked(false);
            setInitialLoading(true);
            const filters = buildFilters();
            Promise.all([posts.reset(initialUser, filters), comments.reset(initialUser, filters)]).then(() => {
                setInitialLoading(false);
            });
        });
    }, [initialUser, posts, comments, runDecoySearch, buildFilters]);

    const searchUser = useCallback(async (rawUser, { push = true, filtersOverride } = {}) => {
        const link = parseRedditLink(rawUser);
        if (link?.kind === "share") {
            posts.clear();
            comments.clear();
            setSearchBlocked(false);
            setInputError("");
            setInitialLoading(true);
            try {
                const shareUrl = /^https?:\/\//i.test(String(rawUser).trim())
                    ? String(rawUser).trim()
                    : `https://${String(rawUser).trim()}`;
                const res = await fetch(`/api/resolve-link?url=${encodeURIComponent(shareUrl)}`);
                const json = res.ok ? await res.json() : null;
                const resolved = json?.url ? parseRedditLink(json.url) : null;
                if (resolved && resolved.kind !== "share") {
                    setThreadTarget(resolved);
                    setUsername(json.url);
                    setQuery("");
                    setSearched(true);
                } else {
                    setThreadTarget(null);
                    setInputError("Could not resolve that Reddit share link. Open it in your browser and paste the /comments/… URL.");
                }
            } catch {
                setThreadTarget(null);
                setInputError("Could not resolve that Reddit share link. Open it in your browser and paste the /comments/… URL.");
            } finally {
                setInitialLoading(false);
            }
            return;
        }
        if (link) {
            posts.clear();
            comments.clear();
            setInputError("");
            setSearchBlocked(false);
            setInitialLoading(false);
            setThreadTarget(link);
            setUsername(String(rawUser || "").trim());
            setQuery("");
            setSearched(true);
            return;
        }
        setThreadTarget(null);
        const user = normalizeUsername(rawUser);
        if (!user) return;
        if (user.length < 2 || user.length > 30) {
            setInputError("Enter a Reddit username (2–30 characters) or paste a post/comment link.");
            return;
        }
        setInputError("");
        if (push) {
            const nextUrl = buildSearchUrl(window.location.href, {
                user,
                tab: activeTab,
                dateFrom,
                dateTo,
                subreddit,
                nsfwOnly,
                deletedOnly,
                keywords,
                sortOrder,
            });
            window.history.pushState({}, "", nextUrl);
        }
        setUsername(user);
        setQuery(user);
        setSearched(true);
        // Same reason as the deep-link path above: raise the spinner before the
        // async block check so UserSummary can't mount against a blocked name.
        setInitialLoading(true);
        if (await isBlockedUser(user)) { await runDecoySearch(); return; }
        setSearchBlocked(false);
        setInitialLoading(true);
        const filters = filtersOverride ?? buildFilters();
        await Promise.all([posts.reset(user, filters), comments.reset(user, filters)]);
        setAppliedSubreddit((filters.subreddit || "").trim());
        setInitialLoading(false);
    }, [buildFilters, posts, comments, subreddit, runDecoySearch, activeTab, dateFrom, dateTo, nsfwOnly, deletedOnly, keywords, sortOrder]);

    // Browser back/forward: re-run the search in the URL, or return to the landing page
    useEffect(() => {
        const onPop = () => {
            const next = readSearchParams(window.location.search);
            setActiveTab(next.tab);
            setDateFrom(next.dateFrom);
            setDateTo(next.dateTo);
            setSubreddit(next.subreddit);
            setNsfwOnly(next.nsfwOnly);
            setDeletedOnly(next.deletedOnly);
            setKeywords(next.keywords);
            setSortOrder(next.sortOrder);
            setAppliedSubreddit(next.subreddit.trim());
            if (next.user) {
                const f = {};
                if (next.dateFrom) f.dateFrom = Math.floor(new Date(next.dateFrom).getTime() / 1000);
                if (next.dateTo) f.dateTo = Math.floor(new Date(next.dateTo).getTime() / 1000);
                if (next.subreddit.trim()) f.subreddit = next.subreddit.trim();
                if (next.nsfwOnly) f.over18 = true;
                if (next.deletedOnly) f.deletedOnly = true;
                if (next.keywords.trim()) f.keywords = next.keywords.trim();
                searchUser(next.user, { push: false, filtersOverride: f });
            } else {
                setSearched(false);
                setUsername("");
                setQuery("");
            }
        };
        window.addEventListener("popstate", onPop);
        return () => window.removeEventListener("popstate", onPop);
    }, [searchUser]);

    const handleSubmit = useCallback(async (e) => {
        e.preventDefault();
        const user = username.trim();
        if (!user) return;
        await searchUser(user);
    }, [username, searchUser]);

    // Every path that can start an archive fetch has to consult the blocklist,
    // not just the two search entry points. Retry and Clear both take the name
    // from state and refetch, so without this a blocked search could be turned
    // into a real one by pressing a button that is still on screen.
    const fetchOrDecoy = useCallback(async (name, filters) => {
        // Raise the spinner first so Retry shows its loading state while
        // isBlockedUser runs.
        setInitialLoading(true);
        if (await isBlockedUser(name)) { await runDecoySearch(); return; }
        setSearchBlocked(false);
        setInitialLoading(true);
        await Promise.all([posts.reset(name, filters), comments.reset(name, filters)]);
        setInitialLoading(false);
    }, [posts, comments, runDecoySearch]);

    const handleRetry = useCallback(async () => {
        if (!query) return;
        await fetchOrDecoy(query, buildFilters());
    }, [query, buildFilters, fetchOrDecoy]);

    const clearFilters = useCallback(async () => {
        setDateFrom("");
        setDateTo("");
        setSubreddit("");
        setNsfwOnly(false);
        setDeletedOnly(false);
        setKeywords("");
        setAppliedSubreddit("");
        if (!query) return;
        window.history.replaceState({}, "", buildSearchUrl(window.location.href, {
            user: query,
            tab: activeTab,
            sortOrder,
        }));
        await fetchOrDecoy(query, {});
    }, [query, fetchOrDecoy, activeTab, sortOrder]);

    const applyFilters = useCallback(async () => {
        if (!query) return;
        setAppliedSubreddit(subreddit.trim());
        window.history.replaceState({}, "", buildSearchUrl(window.location.href, {
            user: query,
            tab: activeTab,
            dateFrom,
            dateTo,
            subreddit,
            nsfwOnly,
            deletedOnly,
            keywords,
            sortOrder,
        }));
        await fetchOrDecoy(query, buildFilters());
    }, [query, subreddit, buildFilters, fetchOrDecoy, activeTab, dateFrom, dateTo, nsfwOnly, deletedOnly, keywords, sortOrder]);

    const active = activeTab === "posts" ? posts : comments;
    const allSources = [...new Set([...posts.sources, ...comments.sources])];
    const pullpushPending = posts.pullpushPending || comments.pullpushPending;
    const sortedItems = useMemo(() => {
        return [...active.items].sort((a, b) =>
            sortOrder === "desc" ? b.created_utc - a.created_utc :
                sortOrder === "asc" ? a.created_utc - b.created_utc :
                    (b.score ?? 0) - (a.score ?? 0)
        );
    }, [active.items, sortOrder]);

    const handleExport = useCallback((format) => {
        if (searchBlocked || sortedItems.length === 0) return;
        const rows = formatExportItems(sortedItems, activeTab);
        const baseName = `rosint0x-${query}-${activeTab}-p${active.page}`;
        if (format === "csv") {
            downloadTextFile(`${baseName}.csv`, toCsv(rows), "text/csv;charset=utf-8");
        } else {
            downloadTextFile(`${baseName}.json`, toJson(rows, { username: query, tab: activeTab, page: active.page }), "application/json;charset=utf-8");
        }
    }, [searchBlocked, sortedItems, activeTab, query, active.page]);

    return (
        <div className="min-h-screen min-h-svh flex flex-col bg-[#0d0d0d] text-[#d7dadc]" style={{ fontFamily: "'Sora', sans-serif" }}>
            <style>{`
                @keyframes face-in {
                    0%   { transform: translate(-50%, -50%) scale(0.1); opacity: 0; }
                    20%  { opacity: 1; }
                    65%  { transform: translate(-50%, -50%) scale(1.15); }
                    80%  { transform: translate(-50%, -50%) scale(0.94); }
                    100% { transform: translate(-50%, -50%) scale(1); opacity: 1; }
                }

                @keyframes face-bob {
                    0%,100% { transform: translate(-50%, -52%); }
                    50%     { transform: translate(-50%, -48%); }
                }

                @keyframes blush-pulse {
                    0%,100% { opacity: 0.55; }
                    50%     { opacity: 0.85; }
                }

                @keyframes eye-blink {
                    0%,90%,100% { transform: scaleY(1); }
                    95%         { transform: scaleY(0.08); }
                }

                .anime-face-svg {
                    width: 36px;
                    height: 36px;
                    display: block;
                    opacity: 0;
                    transform: translate(-50%, -50%) scale(0.1);
                    pointer-events: none;
                    position: absolute;
                    left: 20px;
                    top: 50%;
                    z-index: 10;
                    overflow: visible;
                }

                .logo-btn:hover .anime-face-svg {
                    animation:
                        face-in 0.55s cubic-bezier(0.34, 1.56, 0.64, 1) forwards,
                        face-bob 2.2s ease-in-out 0.55s infinite;
                }

                .logo-btn:hover .face-blush {
                    animation: blush-pulse 2s ease-in-out 0.55s infinite;
                }

                .logo-btn:hover .face-eye-l,
                .logo-btn:hover .face-eye-r {
                    transform-origin: center;
                    animation: eye-blink 3.5s ease-in-out 1s infinite;
                }

                @keyframes back-arrow-in {
                    from { opacity: 0; transform: translateX(6px) scale(0.5); }
                    to   { opacity: 0.85; transform: translateX(0) scale(1); }
                }

                .back-arrow-svg {
                    /* Laid out to cover the 40px logo exactly. Every value here is
                       an integer (50% of the 40px button is 20, less the 20px
                       margin = 0), so the glyph's edges land on the same device
                       pixels as the logo's at any zoom level. Glyph size is set by
                       the padded viewBox, not by shrinking this box. */
                    width: 40px;
                    height: 40px;
                    opacity: 0.85;
                    display: block;
                    position: absolute;
                    left: 0;
                    top: 50%;
                    margin-top: -20px;
                    z-index: 11;
                    pointer-events: none;
                    /* backwards, not both: a filled animation outranks normal
                       declarations, so both would pin opacity at 1 and the hover
                       rule below could never take effect. backwards still avoids
                       a flash before the animation starts. */
                    animation: back-arrow-in 0.4s cubic-bezier(0.34, 1.56, 0.64, 1) backwards;
                    transition: opacity 0.2s ease-out;
                }

                /* Hovering reveals the face instead — get out of its way. */
                .logo-btn:hover .back-arrow-svg {
                    opacity: 0;
                }

                @media (prefers-reduced-motion: reduce) {
                    .back-arrow-svg { animation: none; }
                }
            `}</style>

            <header className="border-b border-[#1c1c1d] bg-[#0d0d0d] sticky top-0 z-20">
                <div className="max-w-3xl mx-auto px-4 py-3 flex items-center gap-3">
                    <button
                        aria-label={searched ? "Back to homepage" : "Go to homepage"}
                        onClick={() => { setSearched(false); setUsername(""); setQuery(""); setDateFrom(""); setDateTo(""); setSubreddit(""); setNsfwOnly(false); setDeletedOnly(false); setKeywords(""); window.history.pushState({}, "", "/"); }}
                        className="logo-btn group flex items-center gap-2 relative"
                    >
                        <picture>
                            <source srcSet="/bot.webp" type="image/webp" />
                            <img src="/bot.png" alt="logo" width="40" height="40" className="w-10 h-10 rounded-full object-cover flex-shrink-0" />
                        </picture>
                        <span className="text-[22px] font-semibold tracking-tight text-white whitespace-nowrap max-w-0 overflow-hidden opacity-0 group-hover:max-w-xs group-hover:opacity-100 transition-all duration-700 ease-out">
                            reddit<span className="text-[#fe5301]">OSINT</span>
                        </span>
                        <span className="text-[11px] text-[#818384] border border-[#343536] rounded px-1.5 py-0.5 flex-shrink-0">v1.0</span>
                        {searched && <BackArrow />}
                        <AnimeFace />
                    </button>
                    <div className="flex-1 flex justify-end items-center gap-4">
                        <a href="https://github.com/shishir0x/Rosint0x" target="_blank" rel="noopener noreferrer"
                            title="GitHub" className="text-[#818384] hover:text-white transition-colors">
                            <svg className="w-7 h-7" viewBox="0 0 24 24" fill="currentColor">
                                <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0 0 24 12c0-6.63-5.37-12-12-12z" />
                            </svg>
                        </a>
                    </div>
                </div>
            </header>

            <main className="flex-1">
                <div className={`max-w-3xl mx-auto px-4 transition-all duration-300 ${searched ? "pt-6" : "pt-20"}`}>
                    {!searched && (
                        <div className="text-center mb-2">
                            <h1 className="sr-only">Rosint — Search deleted Reddit posts, removed comments, and private profiles</h1>
                            <picture>
                                <source srcSet="/rosintTitle.webp" type="image/webp" />
                                <img src="/rosintTitle.png" alt="redditOSINT" width="578" height="284" fetchPriority="high" className="mx-auto mb-4" style={{ width: "578px", maxWidth: "90vw" }} />
                            </picture>
                            <p className="text-sm text-[#cccccc]">Search any Reddit username to view their <u>deleted posts</u>, <u>removed comments</u>, and <u>private profiles</u>.</p>
                        </div>
                    )}

                    <div className="relative mx-auto" style={{ maxWidth: searched ? '100%' : '690px' }}>
                        {!searched && (
                            <div className="absolute right-full top-1/2 -translate-y-1/2 mr-4 hidden sm:block" style={{ whiteSpace: 'nowrap' }}>
                                <button
                                    type="button"
                                    onClick={() => searchUser(EXAMPLE_USERS[suggestionIdx])}
                                    className="relative bg-[#1a1a1b] border border-[#343536] hover:border-[#ff4500] rounded-lg px-3 py-2 text-[12px] text-[#818384] hover:text-[#d7dadc] transition-colors group"
                                >
                                    Try <span className="text-[#ff4500]">u/{EXAMPLE_USERS[suggestionIdx]}</span>
                                    {/* tail border */}
                                    <span className="absolute left-full top-1/2 -translate-y-1/2 border-l-[#343536] group-hover:border-l-[#ff4500] transition-colors" style={{ width: 0, height: 0, borderTop: '6px solid transparent', borderBottom: '6px solid transparent', borderLeftWidth: '8px', borderLeftStyle: 'solid' }} />
                                    {/* tail fill */}
                                    <span className="absolute top-1/2 -translate-y-1/2" style={{ left: 'calc(100% - 1px)', width: 0, height: 0, borderTop: '5px solid transparent', borderBottom: '5px solid transparent', borderLeftWidth: '7px', borderLeftStyle: 'solid', borderLeftColor: '#1a1a1b' }} />
                                </button>
                            </div>
                        )}
                        <form onSubmit={handleSubmit} className="flex gap-2">
                            <div className="relative" style={{ flex: "1 1 0" }}>
                                <input aria-label="Reddit username or post/comment link" type="text" value={username} onChange={(e) => { setUsername(e.target.value); if (inputError) setInputError(""); }}
                                    placeholder="username or reddit post/comment link"
                                    className="w-full bg-[#1a1a1b] border border-[#343536] rounded px-3 py-2.5 text-base sm:text-sm text-white placeholder-[#818384] focus:outline-none focus:border-[#ff4500] transition-colors"
                                    autoFocus />
                            </div>
                            <button type="submit" disabled={!username.trim() || initialLoading}
                                className="flex items-center gap-2 bg-[#ff4500] hover:bg-[#e03d00] disabled:opacity-50 disabled:cursor-not-allowed text-white font-medium text-sm px-5 py-2.5 rounded transition-colors flex-shrink-0">
                                {initialLoading ? <IconSpinner /> : <IconSearch />}
                                {initialLoading && "Searching…"}
                            </button>
                        </form>
                        {inputError && (
                            <p role="alert" className="text-[12px] text-[#ff6a33] mt-2">
                                {inputError}
                            </p>
                        )}
                    </div>

                    {!searched && (
                        <div className="flex flex-wrap items-center gap-2 mt-3 mx-auto" style={{ maxWidth: '690px' }}>
                            <button
                                type="button"
                                onClick={() => setShowAdvancedFilters(f => !f)}
                                className="flex items-center gap-1.5 text-[12px] text-[#818384] hover:text-[#d7dadc] transition-colors"
                            >
                                Advanced filters
                                <svg aria-hidden="true" className={`w-3 h-3 transition-transform duration-200 ${showAdvancedFilters ? "rotate-180" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                                </svg>
                            </button>
                            <button
                                type="button"
                                onClick={() => setShowGraphs(g => !g)}
                                className="flex items-center gap-1.5 ml-auto text-[12px] text-[#818384] hover:text-[#d7dadc] transition-colors"
                            >
                                {showGraphs ? "Hide graphs" : "Show graphs"}
                                <svg aria-hidden="true" className={`w-3 h-3 transition-transform duration-200 ${showGraphs ? "rotate-180" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                                </svg>
                            </button>
                            {showAdvancedFilters && (
                                <div className="w-full flex flex-col gap-2 mt-1 items-start">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <DateRangeControl dateFrom={dateFrom} dateTo={dateTo} setDateFrom={setDateFrom} setDateTo={setDateTo} />
                                        <div className="flex items-center gap-2 w-full sm:w-auto">
                                            <span className="text-[11px] text-[#818384]">in</span>
                                            <div className="relative">
                                                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[#818384] text-sm font-medium select-none">r/</span>
                                                <input
                                                    aria-label="Filter by subreddit"
                                                    type="text"
                                                    value={subreddit}
                                                    onChange={(e) => setSubreddit(e.target.value.replace(/^r\//, ""))}
                                                    placeholder="subreddit"
                                                    className="bg-[#1a1a1b] border border-[#343536] rounded pl-8 pr-3 py-1 text-[16px] sm:text-[12px] text-white placeholder-[#818384] focus:outline-none focus:border-[#ff4500] transition-colors"
                                                />
                                            </div>
                                        </div>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-3">
                                        <label className="flex items-center gap-1.5 cursor-pointer select-none">
                                            <input
                                                type="checkbox"
                                                checked={nsfwOnly}
                                                onChange={(e) => setNsfwOnly(e.target.checked)}
                                                className="w-3.5 h-3.5 accent-[#ff4500] cursor-pointer"
                                            />
                                            <span className="text-[11px] text-[#818384]">NSFW only</span>
                                        </label>
                                        <label className="flex items-center gap-1.5 cursor-pointer select-none">
                                            <input
                                                type="checkbox"
                                                checked={deletedOnly}
                                                onChange={(e) => setDeletedOnly(e.target.checked)}
                                                className="w-3.5 h-3.5 accent-[#ff4500] cursor-pointer"
                                            />
                                            <span className="text-[11px] text-[#818384]">Deleted only</span>
                                        </label>
                                        <KeywordsInput keywords={keywords} setKeywords={setKeywords} className="w-[180px]" />
                                    </div>
                                </div>
                            )}
                        </div>
                    )}
                </div>

                {!searched && showGraphs && <GlobalChartsPanel compact={showAdvancedFilters} />}

                {/* Blocked accounts deliberately have no screen of their own — they
                    fall through to the normal results path and land on EmptyState,
                    so they look like any other account the archives have nothing
                    for. See runDecoySearch. */}

                {searched && !searchBlocked && arcticIsDown && (
                    <div className="max-w-md mx-auto px-4 mt-12 pb-16">
                        <div className="border border-[#3a3320] bg-[#1a1a1b] rounded-xl px-7 pt-10 pb-5 text-center shadow-lg shadow-black/30">
                            <p className="text-[#f3f4f3] text-lg font-semibold mb-2">
                                Sorry about that!
                            </p>
                            <p className="text-[#a8a8a9] text-sm leading-relaxed">
                                The archive we search is busy right now. Please try again in a few seconds. If the error persists, it may be down for a couple of hours.
                            </p>
                            <DinoGame />
                            <button
                                onClick={handleRetry}
                                disabled={initialLoading}
                                className="mt-4 px-4 py-2 rounded-md bg-[#ff4500] hover:bg-[#fe5301] text-white text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                                {initialLoading ? "Retrying…" : "Try again"}
                            </button>
                        </div>
                    </div>
                )}

                {searched && threadTarget && (
                    <ThreadView
                        target={threadTarget}
                        arcticBase={ARCTIC}
                        isBlockedUser={isBlockedUser}
                        onBack={() => {
                            setThreadTarget(null);
                            setSearched(false);
                            setUsername("");
                        }}
                    />
                )}

                {searched && !threadTarget && (searchBlocked || !arcticIsDown) && (
                    <div className="max-w-3xl mx-auto px-4 mt-4 pb-16">
                        {!initialLoading && (
                            <div className="flex items-center justify-between gap-2 mb-4">
                                <div className="text-[12px] text-[#818384]">
                                    <p>
                                        Results for <span className="text-[#ff4500] font-medium">u/{query}</span>
                                        {allSources.length > 0 && (
                                            <> · {allSources.map((src, i) => {
                                                const url = src === "Arctic Shift"
                                                    ? "https://github.com/ArthurHeitmann/arctic_shift"
                                                    : "https://pullpush.io/";
                                                return (
                                                    <span key={src}>
                                                        {i > 0 && <span className="text-[#818384]"> + </span>}
                                                        <a href={url} target="_blank" rel="noopener noreferrer"
                                                            className="text-white hover:underline transition-colors">
                                                            {src}
                                                        </a>
                                                    </span>
                                                );
                                            })}</>
                                        )}
                                    </p>
                                    {appliedSubreddit && (
                                        <p className="text-[#818384] mt-0.5">in <span className="text-[#ff4500] font-medium">r/{appliedSubreddit}</span></p>
                                    )}
                                    {/* Kept mounted (empty) so screen readers announce the note. */}
                                    <p role="status" className={`text-[11px] text-[#818384] ${(pullpushPending || (!searchBlocked && active.pullpushDown)) ? "mt-0.5" : ""}`}>
                                        {pullpushPending ? (
                                            posts.retryingSources.includes("PullPush") || comments.retryingSources.includes("PullPush")
                                                ? "Still checking PullPush (server busy, retrying)…"
                                                : "Still checking PullPush…"
                                        ) : (!searchBlocked && active.pullpushDown) ? (
                                            "PullPush unavailable — showing Arctic Shift results only."
                                        ) : null}
                                    </p>
                                </div>
                                <div className="flex items-center gap-3 ml-auto">
                                    {!searchBlocked && sortedItems.length > 0 && (
                                        <div className="flex items-center gap-1.5">
                                            <button
                                                type="button"
                                                onClick={() => handleExport("json")}
                                                title="Export loaded results as JSON"
                                                className="text-[11px] text-[#818384] hover:text-[#d7dadc] border border-[#343536] hover:border-[#818384] rounded px-2 py-0.5 transition-colors"
                                            >
                                                JSON
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => handleExport("csv")}
                                                title="Export loaded results as CSV"
                                                className="text-[11px] text-[#818384] hover:text-[#d7dadc] border border-[#343536] hover:border-[#818384] rounded px-2 py-0.5 transition-colors"
                                            >
                                                CSV
                                            </button>
                                        </div>
                                    )}
                                    <button
                                        type="button"
                                        onClick={() => setShowResultsFilters(f => !f)}
                                        className="flex items-center gap-1.5 text-[12px] text-[#818384] hover:text-[#d7dadc] transition-colors"
                                    >
                                        Filters
                                        <svg aria-hidden="true" className={`w-3 h-3 transition-transform duration-200 ${showResultsFilters ? "rotate-180" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                                        </svg>
                                    </button>
                                </div>
                            </div>
                        )}
                        {!initialLoading && showResultsFilters && (
                            <div className="flex flex-wrap items-center gap-2 mb-4">
                                <DateRangeControl dateFrom={dateFrom} dateTo={dateTo} setDateFrom={setDateFrom} setDateTo={setDateTo} />
                                <div className="flex items-center gap-2">
                                    <span className="text-[11px] text-[#818384]">in</span>
                                    <div className="relative">
                                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[#818384] text-sm font-medium select-none">r/</span>
                                        <input
                                            aria-label="Filter by subreddit"
                                            type="text"
                                            value={subreddit}
                                            onChange={(e) => setSubreddit(e.target.value.replace(/^r\//, ""))}
                                            placeholder="subreddit"
                                            className="w-[150px] bg-[#1a1a1b] border border-[#343536] rounded pl-8 pr-3 py-1 text-[16px] sm:text-[12px] text-white placeholder-[#818384] focus:outline-none focus:border-[#ff4500] transition-colors"
                                        />
                                    </div>
                                </div>
                                {/* w-full on mobile forces the two checkboxes onto
                                    their own shared line; sm+ keeps them inline. */}
                                <div className="flex items-center gap-3 w-full sm:w-auto sm:gap-2">
                                    <label className="flex items-center gap-1.5 cursor-pointer select-none">
                                        <input
                                            type="checkbox"
                                            checked={deletedOnly}
                                            onChange={(e) => setDeletedOnly(e.target.checked)}
                                            className="w-3.5 h-3.5 accent-[#ff4500] cursor-pointer"
                                        />
                                        <span className="text-[11px] text-[#818384]">Deleted only</span>
                                    </label>
                                    <label className="flex items-center gap-1.5 cursor-pointer select-none">
                                        <input
                                            type="checkbox"
                                            checked={nsfwOnly}
                                            onChange={(e) => setNsfwOnly(e.target.checked)}
                                            className="w-3.5 h-3.5 accent-[#ff4500] cursor-pointer"
                                        />
                                        <span className="text-[11px] text-[#818384]">NSFW only</span>
                                    </label>
                                </div>
                                <div className="w-full sm:w-auto sm:ml-auto flex items-center gap-2">
                                    <button onClick={applyFilters} disabled={initialLoading}
                                        className="ml-auto px-3 py-1 text-[12px] font-medium text-[#ff4500] hover:text-[#ff6a33] border border-[#343536] hover:border-[#ff4500] disabled:opacity-50 rounded-sm transition-colors">
                                        Apply
                                    </button>
                                    <button onClick={clearFilters} disabled={initialLoading}
                                        className="px-3 py-1 text-[12px] font-medium text-[#818384] hover:text-[#d7dadc] border border-[#343536] hover:border-[#818384] disabled:opacity-50 rounded-sm transition-colors">
                                        Clear
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* key remounts the card per user so stale stats never flash.
                            Skipped entirely for blocked accounts: it fetches live
                            archive counts, which would both fire a network request
                            for a name we never look up and print the real totals. */}
                        {!initialLoading && !searchBlocked && <UserSummary key={query} query={query} />}

                        <div className="flex items-center border-b border-[#1c1c1d] mb-4">
                            <div className="flex flex-1">
                                {TABS.map((tab) => (
                                    <TabBtn key={tab}
                                        label={tab.charAt(0).toUpperCase() + tab.slice(1)}
                                        count={tab === "posts" ? posts.items.length : comments.items.length}
                                        countIsPlus={tab === "posts" ? posts.items.length >= LIMIT : comments.items.length >= LIMIT}
                                        active={activeTab === tab}
                                        onClick={() => setActiveTab(tab)} />
                                ))}
                            </div>
                            <div className="flex items-center gap-2 pb-2">
                                {!initialLoading && !active.loading && active.items.length > 0 && (
                                    <>
                                        <button onClick={() => active.goPrev(query)} disabled={active.page <= 1 || active.loading} aria-label="Previous page"
                                            className="flex items-center justify-center w-7 h-7 rounded-sm border border-[#343536] hover:border-[#818384] text-[#d7dadc] transition-colors disabled:opacity-30 disabled:cursor-not-allowed">
                                            <IconChevronLeft />
                                        </button>
                                        <span className="text-[11px] text-[#818384]">
                                            {active.loading ? <IconSpinner /> : `Page ${active.page}`}
                                        </span>
                                        <button onClick={() => active.goNext(query)} disabled={active.items.length < LIMIT || active.loading} aria-label="Next page"
                                            className="flex items-center justify-center w-7 h-7 rounded-sm border border-[#343536] hover:border-[#818384] text-[#d7dadc] transition-colors disabled:opacity-30 disabled:cursor-not-allowed">
                                            <IconChevronRight />
                                        </button>
                                    </>
                                )}
                            </div>
                        </div>

                        {!initialLoading && (
                            <div className="flex items-center justify-between gap-3 mb-3">
                                <div className="flex items-center gap-2 flex-1 max-w-[300px]">
                                    <KeywordsInput keywords={keywords} setKeywords={setKeywords} onEnter={applyFilters} className="w-full" />
                                    <button onClick={applyFilters} disabled={initialLoading}
                                        className="flex-shrink-0 px-2 py-1 text-[11px] text-[#818384] hover:text-[#d7dadc] border border-[#343536] hover:border-[#818384] disabled:opacity-50 rounded transition-colors">
                                        Apply
                                    </button>
                                </div>
                                <select
                                    aria-label="Sort order"
                                    value={sortOrder}
                                    onChange={(e) => setSortOrder(e.target.value)}
                                    className="flex-shrink-0 text-[11px] text-[#818384] bg-[#1a1a1b] border border-[#343536] hover:border-[#818384] rounded px-2 py-1 transition-colors focus:outline-none focus:border-[#fe5301] cursor-pointer"
                                >
                                    <option value="desc">Newest</option>
                                    <option value="asc">Oldest</option>
                                    <option value="top">Top</option>
                                </select>
                            </div>
                        )}

                        {/* An empty page waits for PullPush rather than flashing "no results". */}
                        {initialLoading || active.loading || (active.pullpushPending && active.items.length === 0) ? (
                            <div className="flex items-center justify-center py-20 gap-3 text-[#818384]">
                                <IconSpinner />
                                <div className="flex flex-col">
                                    <span className="text-sm">Fetching from Arctic Shift + PullPush…</span>
                                    {(() => {
                                        const busySources = [...new Set([
                                            ...active.retryingSources,
                                            ...(initialLoading ? [...posts.retryingSources, ...comments.retryingSources] : []),
                                        ])];
                                        if (busySources.length === 0) return null;
                                        return (
                                            <span className="text-xs">
                                                Still trying — {busySources.join(" & ")} {busySources.length > 1 ? "are" : "is"} busy...
                                            </span>
                                        );
                                    })()}
                                </div>
                            </div>
                        ) : active.error ? (
                            <ErrorState message={active.error} onRetry={handleRetry} />
                        ) : active.items.length === 0 ? (
                            <EmptyState
                                tab={activeTab}
                                hasFilters={!!hasFilters}
                                query={query}
                                onSwitchTab={() => setActiveTab(activeTab === "posts" ? "comments" : "posts")}
                                onClearFilters={clearFilters}
                            />
                        ) : (
                            <>
                                <div className="flex flex-col gap-2">
                                    {sortedItems.map((item) => (
                                        <CardBoundary key={item.id}>
                                            {activeTab === "posts"
                                                ? <PostCard post={item} />
                                                : <CommentCard comment={item} />}
                                        </CardBoundary>
                                    ))}
                                </div>
                                <Pagination
                                    page={active.page}
                                    hasPrev={active.page > 1}
                                    hasNext={active.items.length >= LIMIT}
                                    onPrev={() => active.goPrev(query)}
                                    onNext={() => active.goNext(query)}
                                    loading={active.loading}
                                />
                            </>
                        )}
                    </div>
                )}
            </main>

            {/* In normal flow (pinned by the flex column), not position: fixed.
                A fixed footer rides up with the on-screen keyboard on small
                phones and covers the username field (issue #14). */}
            {!searched && (
                <footer className="mt-8 py-2 bg-[#0d0d0d] border-t border-[#1c1c1d]" style={{ paddingBottom: 'calc(0.5rem + env(safe-area-inset-bottom))' }}>
                    <p className="text-[11px] text-[#3a3a3b] leading-relaxed text-center">
                        Rosint0x is a free tool to search deleted Reddit posts, removed comments, and private Reddit accounts using open-source archives including{" "}
                        <a href="https://github.com/ArthurHeitmann/arctic_shift" target="_blank" rel="noopener noreferrer" className="text-[#3a3a3b] hover:underline transition-colors">Arctic Shift</a>
                        {" "}and{" "}
                        <a href="https://pullpush.io/" target="_blank" rel="noopener noreferrer" className="text-[#3a3a3b] hover:underline transition-colors">PullPush</a>.
                    </p>
                </footer>
            )}
        </div>
    );
}
