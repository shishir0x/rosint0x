import { useEffect, useMemo, useRef, useState } from "react";
import { captureElementPng } from "./screenshot.js";
import { fetchWithBackoff } from "./postLookup.js";

function sortSiblings(items, sortMode) {
    const arr = [...(items || [])];
    const dataOf = (item) => (item?.kind === "t1" ? item.data : item);
    if (sortMode === "top") {
        arr.sort((a, b) => {
            const da = dataOf(a);
            const db = dataOf(b);
            return ((db?.score ?? 0) - (da?.score ?? 0)) || ((db?.created_utc ?? 0) - (da?.created_utc ?? 0));
        });
    } else if (sortMode === "new") {
        arr.sort((a, b) => (dataOf(b)?.created_utc ?? 0) - (dataOf(a)?.created_utc ?? 0));
    } else if (sortMode === "old") {
        arr.sort((a, b) => (dataOf(a)?.created_utc ?? 0) - (dataOf(b)?.created_utc ?? 0));
    }
    return arr;
}

function flattenTree(items, sortMode = "top", depth = 0, out = [], seen = new Set()) {
    for (const item of sortSiblings(items, sortMode)) {
        const data = item?.kind === "t1" ? item.data : item;
        if (!data?.id) continue;
        if (!seen.has(data.id)) {
            seen.add(data.id);
            out.push({ ...data, _depth: Math.min(depth, 6) });
        }
        const children = data?.replies?.data?.children;
        if (Array.isArray(children) && children.length > 0) {
            flattenTree(children, sortMode, depth + 1, out, seen);
        }
    }
    return out;
}

async function pruneBlockedTree(items, isBlockedUser) {
    const kept = [];
    for (const item of items || []) {
        const data = item?.kind === "t1" ? item.data : item;
        if (!data?.id) continue;
        if (data.author && data.author !== "[deleted]" && await isBlockedUser(data.author)) continue;
        const children = data?.replies?.data?.children;
        if (Array.isArray(children) && children.length > 0) {
            const prunedChildren = await pruneBlockedTree(children, isBlockedUser);
            const nextData = { ...data, replies: { ...data.replies, data: { ...data.replies.data, children: prunedChildren } } };
            kept.push(item?.kind === "t1" ? { ...item, data: nextData } : nextData);
        } else {
            kept.push(item);
        }
    }
    return kept;
}

function fmtUtc(utc) {
    if (!utc) return "";
    return new Date(utc * 1000).toLocaleString([], {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
    });
}

function timeAgo(utc) {
    if (!utc) return "";
    const diff = Math.max(0, Math.floor(Date.now() / 1000) - Number(utc));
    if (diff < 60) return `${diff}s ago`;
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    if (diff < 2592000) return `${Math.floor(diff / 86400)}d ago`;
    if (diff < 31536000) return `${Math.floor(diff / 2592000)}mo ago`;
    return `${Math.floor(diff / 31536000)}y ago`;
}

const AVATAR_COLORS = [
    "#D93900", "#0079D3", "#46D160", "#FFB000", "#7193FF",
    "#FF4500", "#94E044", "#FF66AC", "#0DD3BB", "#B89900",
];

function avatarColor(name = "") {
    let hash = 0;
    for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) | 0;
    return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

function RedditAvatar({ author, src = "", size = 32 }) {
    const [imgFailed, setImgFailed] = useState(false);
    const bg = avatarColor(author || "deleted");
    if (src && !imgFailed) {
        return (
            <img
                src={src}
                alt=""
                width={size}
                height={size}
                style={{ width: size, height: size }}
                onError={() => setImgFailed(true)}
                className="rounded-full flex-shrink-0 object-cover bg-[#1A282D] select-none"
                loading="lazy"
            />
        );
    }
    return (
        <div
            style={{ width: size, height: size, backgroundColor: bg }}
            className="rounded-full flex items-center justify-center flex-shrink-0 overflow-hidden select-none"
            aria-hidden="true"
        >
            <svg viewBox="0 0 24 24" style={{ width: size * 0.68, height: size * 0.68 }} fill="rgba(255,255,255,0.9)">
                <circle cx="12" cy="13.2" r="6.2" />
                <circle cx="5.2" cy="12.5" r="1.9" />
                <circle cx="18.8" cy="12.5" r="1.9" />
                <path d="M12 7.2l1.6-3.4 3.1.7" fill="none" stroke="rgba(255,255,255,0.9)" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                <circle cx="17.2" cy="4.7" r="1.5" />
                <circle cx="9.8" cy="12.8" r="1.05" fill={bg} />
                <circle cx="14.2" cy="12.8" r="1.05" fill={bg} />
                <path d="M9.6 15.6c.7.7 1.5 1 2.4 1s1.7-.3 2.4-1" fill="none" stroke={bg} strokeWidth="1.2" strokeLinecap="round" />
            </svg>
        </div>
    );
}

const IconUp = () => (
    <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 4l-7 8h4v8h6v-8h4z" />
    </svg>
);

const IconDown = () => (
    <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 20l7-8h-4V4H9v8H5z" />
    </svg>
);

const IconReply = () => (
    <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
    </svg>
);

const IconAward = () => (
    <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="8.5" r="5" />
        <path d="M9.5 13l-1 8 3.5-2 3.5 2-1-8" />
    </svg>
);

const IconShare = () => (
    <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M14 5l7 7-7 7" />
        <path d="M21 12H9a6 6 0 0 0-6 6v1" />
    </svg>
);

const IMAGE_EXT_RE = /\.(jpe?g|png|gif|webp)(\?.*)?$/i;
const VIDEO_EXT_RE = /\.(mp4|webm|mov)(\?.*)?$/i;
const URL_OR_MD_SOURCE = String.raw`!\[gif\]\(giphy\|([a-zA-Z0-9_-]+)\)|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<]+)`;

function unescapeUrl(url) {
    if (typeof url !== "string") return "";
    return url.replace(/&amp;/g, "&");
}

function getPostMedia(post) {
    const images = [];
    const seen = new Set();
    const pushImg = (u) => {
        const clean = unescapeUrl(u);
        if (clean && /^https?:\/\//i.test(clean) && !seen.has(clean)) {
            seen.add(clean);
            images.push(clean);
        }
    };

    if (post.is_gallery && post.media_metadata) {
        const order = post.gallery_data?.items?.map((i) => i.media_id) || Object.keys(post.media_metadata);
        for (const id of order) {
            const meta = post.media_metadata[id];
            if (!meta || meta.status !== "valid") continue;
            pushImg(meta.s?.gif || meta.s?.u);
        }
    }

    const crosspost = post.crosspost_parent_list?.[0];
    const videoUrl = post.media?.reddit_video?.fallback_url
        || post.secure_media?.reddit_video?.fallback_url
        || post.preview?.reddit_video_preview?.fallback_url
        || crosspost?.media?.reddit_video?.fallback_url
        || crosspost?.secure_media?.reddit_video?.fallback_url
        || crosspost?.preview?.reddit_video_preview?.fallback_url
        || (VIDEO_EXT_RE.test(post.url || "") ? post.url : "")
        || "";

    const posterUrl = post.preview?.images?.[0]?.source?.url
        || crosspost?.preview?.images?.[0]?.source?.url
        || (/^https?:\/\//i.test(post.thumbnail || "") ? post.thumbnail : "");

    if (images.length === 0 && !videoUrl) {
        if (IMAGE_EXT_RE.test(post.url || "")) pushImg(post.url);
        else if (post.preview?.images?.[0]?.source?.url) pushImg(post.preview.images[0].source.url);
        else if (/^https?:\/\//i.test(post.thumbnail || "")) pushImg(post.thumbnail);
    }

    const externalLink = (!post.is_self && post.url && !videoUrl && !images.includes(post.url) && !/reddit\.com\/gallery\//i.test(post.url))
        ? post.url
        : "";

    return { images, videoUrl: unescapeUrl(videoUrl), posterUrl: unescapeUrl(posterUrl), externalLink };
}

function getCommentMedia(comment) {
    const images = [];
    const seen = new Set();
    const pushImg = (u) => {
        const clean = unescapeUrl(u);
        if (clean && /^https?:\/\//i.test(clean) && !seen.has(clean)) {
            seen.add(clean);
            images.push(clean);
        }
    };

    if (comment.media_metadata) {
        for (const meta of Object.values(comment.media_metadata)) {
            if (!meta || (meta.status && meta.status !== "valid")) continue;
            pushImg(meta.s?.gif || meta.s?.u);
        }
    }
    return images;
}

const REDDIT_INLINE_VIDEO_RE = /^https?:\/\/(?:www\.|old\.|new\.)?reddit\.com\/link\/[a-z0-9]+\/video\/([a-z0-9]+)\/player\/?(?:\?.*)?$/i;

function RedditInlineVideo({ videoId, fallbackUrl }) {
    const [attempt, setAttempt] = useState(0);
    const sources = [
        `https://v.redd.it/${videoId}/CMAF_720.mp4`,
        `https://v.redd.it/${videoId}/CMAF_480.mp4`,
        `https://v.redd.it/${videoId}/CMAF_360.mp4`,
        `https://v.redd.it/${videoId}/CMAF_270.mp4`,
        `https://v.redd.it/${videoId}/DASH_720.mp4`,
        `https://v.redd.it/${videoId}/DASH_480.mp4`,
        `https://v.redd.it/${videoId}/DASH_360.mp4`,
    ];
    if (attempt >= sources.length) {
        return (
            <a href={fallbackUrl} target="_blank" rel="noopener noreferrer"
               className="inline-block my-1.5 text-[13px] text-[#64B5F6] hover:underline break-all">
                {fallbackUrl}
            </a>
        );
    }
    return (
        <video
            controls
            preload="metadata"
            src={sources[attempt]}
            onError={() => setAttempt((a) => a + 1)}
            className="block max-w-full max-h-[360px] rounded-xl my-1.5 border border-[#243238] bg-black"
        />
    );
}

function RichText({ text }) {
    if (!text) return null;
    const nodes = [];
    let lastIdx = 0;
    const regex = new RegExp(URL_OR_MD_SOURCE, "g");
    let match;
    while ((match = regex.exec(text)) !== null) {
        if (match.index > lastIdx) nodes.push(text.slice(lastIdx, match.index));
        const [full, giphyId, mdLabel, mdUrl, bareUrl] = match;
        const inlineVideoMatch = bareUrl ? bareUrl.match(REDDIT_INLINE_VIDEO_RE) : null;
        if (giphyId) {
            const gifUrl = `https://i.giphy.com/media/${giphyId}/giphy.gif`;
            nodes.push(
                <img
                    key={match.index}
                    src={gifUrl}
                    alt="GIF"
                    loading="lazy"
                    className="block max-w-[260px] max-h-[260px] rounded my-1.5 border border-[#343536]"
                    onError={(e) => { e.target.style.display = "none"; }}
                />
            );
        } else if (inlineVideoMatch) {
            nodes.push(
                <RedditInlineVideo key={match.index} videoId={inlineVideoMatch[1]} fallbackUrl={bareUrl} />
            );
        } else if (mdUrl) {
            nodes.push(
                <a key={match.index} href={mdUrl} target="_blank" rel="noopener noreferrer"
                   className="text-[#ff6a33] hover:underline break-all">
                    {mdLabel}
                </a>
            );
        } else if (bareUrl) {
            nodes.push(
                <a key={match.index} href={bareUrl} target="_blank" rel="noopener noreferrer"
                   className="text-[#ff6a33] hover:underline break-all">
                    {bareUrl}
                </a>
            );
        } else {
            nodes.push(full);
        }
        lastIdx = match.index + full.length;
    }
    if (lastIdx < text.length) nodes.push(text.slice(lastIdx));
    return <>{nodes}</>;
}

function CapturePostCard({ post }) {
    const { images, videoUrl, posterUrl, externalLink } = getPostMedia(post);
    const redditUrl = typeof post.permalink === "string" && post.permalink.startsWith("/")
        ? `https://www.reddit.com${post.permalink}`
        : `https://www.reddit.com/comments/${post.id}/`;
    return (
        <div className="bg-[#0B1416] text-[#F2F4F5] rounded-xl p-4 font-sans">
            <div className="flex items-center gap-2 mb-2">
                <RedditAvatar author={post.subreddit || post.author} size={28} />
                <div className="flex flex-wrap items-center gap-1.5 text-[12px] leading-tight">
                    {post.subreddit && (
                        <span className="font-bold text-[#F2F4F5]">r/{post.subreddit}</span>
                    )}
                    <span className="text-[#8BA2AD]">•</span>
                    <span className="text-[#8BA2AD]" title={fmtUtc(post.created_utc)}>{timeAgo(post.created_utc)}</span>
                    <div className="w-full text-[11px] text-[#8BA2AD]">
                        u/{post.author || "[deleted]"}
                    </div>
                </div>
            </div>
            {post.title && (
                <h2 className="text-[18px] font-semibold text-[#F2F4F5] leading-snug mb-2">
                    {post.title}
                </h2>
            )}
            {post.selftext && (
                <div className="text-[14px] text-[#DBE4E9] whitespace-pre-wrap break-words leading-relaxed mb-2">
                    <RichText text={post.selftext} />
                </div>
            )}
            {videoUrl && (
                <div className="mt-2">
                    <video
                        controls
                        preload="metadata"
                        poster={posterUrl || undefined}
                        src={videoUrl}
                        className="max-w-full max-h-[420px] rounded-xl border border-[#243238] bg-black"
                    />
                </div>
            )}
            {images.length > 0 && (
                <div className={`mt-2 ${images.length > 1 ? "grid grid-cols-1 sm:grid-cols-2 gap-1.5" : ""}`}>
                    {images.map((src, i) => (
                        <a key={src} href={src} target="_blank" rel="noopener noreferrer">
                            <img
                                src={src}
                                alt={`Post media ${i + 1}`}
                                loading="lazy"
                                className="max-w-full max-h-[460px] rounded-xl border border-[#243238] object-contain"
                                onError={(e) => { e.target.style.display = "none"; }}
                            />
                        </a>
                    ))}
                </div>
            )}
            {externalLink && (
                <a
                    href={externalLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-block mt-2 text-[13px] text-[#64B5F6] hover:underline break-all"
                >
                    {externalLink}
                </a>
            )}
            <div className="flex flex-wrap items-center gap-2 mt-3 text-[12px] font-semibold text-[#F2F4F5]">
                <div className="inline-flex items-center gap-1.5 bg-[#1A282D] rounded-full px-2.5 py-1.5">
                    <IconUp />
                    <span>{post.score ?? 0}</span>
                    <IconDown />
                </div>
                <div className="inline-flex items-center gap-1.5 bg-[#1A282D] rounded-full px-3 py-1.5">
                    <IconReply />
                    <span>{post.num_comments ?? 0}</span>
                </div>
                <a
                    href={redditUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 bg-[#1A282D] hover:bg-[#223238] rounded-full px-3 py-1.5 transition-colors"
                >
                    <IconShare />
                    <span>Share</span>
                </a>
            </div>
        </div>
    );
}

function useIsMobile() {
    const [mobile, setMobile] = useState(() => (typeof window !== "undefined" ? window.innerWidth < 640 : false));
    useEffect(() => {
        if (typeof window === "undefined" || !window.matchMedia) return;
        const mq = window.matchMedia("(max-width: 639px)");
        const onChange = (e) => setMobile(e.matches);
        mq.addEventListener("change", onChange);
        return () => mq.removeEventListener("change", onChange);
    }, []);
    return mobile;
}

function CaptureCommentCard({ comment, postAuthor = "", compact = false, isMobile = false, ancestorGuides = [], hasChildren = false }) {
    const depth = compact ? 0 : (comment._depth || 0);
    const avatarSize = isMobile ? 24 : 32;
    const indentStep = isMobile ? 20 : 36;
    const avatarCenter = 8 + avatarSize / 2; // px-2 (8px) + half avatar width
    const indent = depth * indentStep;
    const inlineImages = getCommentMedia(comment);
    const isOp = postAuthor && comment.author && comment.author !== "[deleted]" && comment.author === postAuthor;

    return (
        <div style={{ marginLeft: indent }} className="relative bg-[#0B1416] text-[#F2F4F5] font-sans">
            {/* Continuous vertical guide lines for any ancestor with another sibling below */}
            {!compact && ancestorGuides.map((draw, d) => {
                if (!draw || d >= depth - 1) return null;
                const leftPx = (d - depth) * indentStep + avatarCenter;
                return (
                    <div
                        key={d}
                        aria-hidden="true"
                        style={{ left: leftPx }}
                        className="pointer-events-none absolute top-0 bottom-0 w-[1px] bg-[#2D3B40]"
                    />
                );
            })}
            {/* Parent-to-child connector curve aligned to exact avatar center */}
            {depth > 0 && (
                <>
                    <div
                        aria-hidden="true"
                        style={{ left: -indentStep + avatarCenter, width: indentStep - avatarCenter + 8 }}
                        className="pointer-events-none absolute -top-1 h-[22px] sm:h-[26px] border-l border-b border-[#2D3B40] rounded-bl-xl"
                    />
                    {ancestorGuides[depth - 1] && (
                        <div
                            aria-hidden="true"
                            style={{ left: -indentStep + avatarCenter }}
                            className="pointer-events-none absolute top-0 bottom-0 w-[1px] bg-[#2D3B40]"
                        />
                    )}
                </>
            )}
            <div className="flex gap-2 sm:gap-2.5 py-1.5 px-2">
                <div style={{ width: avatarSize }} className="flex flex-col items-center flex-shrink-0">
                    <RedditAvatar author={comment.author} src={unescapeUrl(comment.profile_img || "")} size={avatarSize} />
                    {hasChildren && (
                        <div className="flex-1 w-[1px] bg-[#2D3B40] mt-1" aria-hidden="true" />
                    )}
                </div>
                <div className="flex-1 min-w-0 pb-1">
                    <div className="flex flex-wrap items-center gap-1.5 text-[12px] leading-tight mt-1 mb-1">
                        <span className="font-bold text-[#F2F4F5]">{comment.author || "[deleted]"}</span>
                        {isOp && (
                            <span className="text-[11px] font-bold text-[#648CFF] tracking-tight">OP</span>
                        )}
                        <span className="text-[#8BA2AD]">•</span>
                        <span className="text-[#8BA2AD]" title={fmtUtc(comment.created_utc)}>{timeAgo(comment.created_utc)}</span>
                    </div>
                    <div className="text-[14px] text-[#F2F4F5] whitespace-pre-wrap break-words leading-relaxed">
                        {comment.body ? <RichText text={comment.body} /> : "(no content)"}
                    </div>
                    {inlineImages.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 mt-1.5">
                            {inlineImages.map((src, i) => (
                                <a key={src} href={src} target="_blank" rel="noopener noreferrer">
                                    <img
                                        src={src}
                                        alt={`Comment media ${i + 1}`}
                                        loading="lazy"
                                        className="max-w-[260px] max-h-[260px] rounded-lg border border-[#243238]"
                                        onError={(e) => { e.target.style.display = "none"; }}
                                    />
                                </a>
                            ))}
                        </div>
                    )}
                    <div className="flex flex-wrap items-center gap-3 sm:gap-4 mt-2 text-[11px] sm:text-[12px] font-semibold text-[#8BA2AD]">
                        <span className="inline-flex items-center gap-1">
                            <IconUp />
                            <span className="text-[#F2F4F5]">{comment.score ?? 0}</span>
                            <IconDown />
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                            <IconReply />
                            <span>Reply</span>
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                            <IconAward />
                            <span>Award</span>
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                            <IconShare />
                            <span>Share</span>
                        </span>
                    </div>
                </div>
            </div>
        </div>
    );
}

export default function ThreadView({ target, arcticBase, isBlockedUser, onBack }) {
    const isMobile = useIsMobile();
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [post, setPost] = useState(null);
    const [rawTree, setRawTree] = useState([]);
    const [targetComment, setTargetComment] = useState(null);
    const [selected, setSelected] = useState(() => new Set());
    const [capturing, setCapturing] = useState(false);
    const [notice, setNotice] = useState("");
    const captureRef = useRef(null);

    useEffect(() => {
        if (!target?.postId) return;
        const controller = new AbortController();
        const { signal } = controller;
        let cancelled = false;

        async function load() {
            setLoading(true);
            setError("");
            setPost(null);
            setRawTree([]);
            setTargetComment(null);
            setSelected(new Set());
            setNotice("");

            try {
                const reqInit = { headers: { Accept: "application/json" }, signal };
                const postRes = await fetchWithBackoff(`${arcticBase}/api/posts/ids?ids=${encodeURIComponent(target.postId)}`, { init: reqInit });
                const postJson = postRes ? await postRes.json() : null;
                let fetchedPost = postJson?.data?.[0] || null;
                if (fetchedPost?.author && await isBlockedUser(fetchedPost.author)) {
                    fetchedPost = null;
                }

                const treeParams = new URLSearchParams({
                    link_id: `t3_${target.postId}`,
                    limit: "100",
                });
                if (target.kind === "comment" && target.commentId) {
                    treeParams.set("parent_id", `t1_${target.commentId}`);
                }

                const [commentRes, treeRes] = await Promise.all([
                    target.kind === "comment" && target.commentId
                        ? fetchWithBackoff(`${arcticBase}/api/comments/ids?ids=t1_${encodeURIComponent(target.commentId)}`, { init: reqInit })
                            .then((r) => (r ? r.json() : null)).catch(() => null)
                        : Promise.resolve(null),
                    fetchWithBackoff(`${arcticBase}/api/comments/tree?${treeParams.toString()}`, { init: reqInit })
                        .then((r) => (r ? r.json() : null)).catch(() => null),
                ]);

                let fetchedTargetComment = commentRes?.data?.[0] || null;
                if (fetchedTargetComment?.author && fetchedTargetComment.author !== "[deleted]" && await isBlockedUser(fetchedTargetComment.author)) {
                    fetchedTargetComment = null;
                }
                const prunedTree = await pruneBlockedTree(treeRes?.data || [], isBlockedUser);
                const flatCheck = flattenTree(prunedTree, "top");

                if (cancelled) return;
                setPost(fetchedPost);
                setTargetComment(fetchedTargetComment);
                setRawTree(prunedTree);

                const hasTarget = fetchedTargetComment && fetchedTargetComment.id === target.commentId;
                const initialSelection = new Set();
                if (target.kind === "comment" && target.commentId && (hasTarget || flatCheck.some((c) => c.id === target.commentId))) {
                    initialSelection.add(`c:${target.commentId}`);
                } else if (fetchedPost) {
                    initialSelection.add(`p:${fetchedPost.id}`);
                }
                setSelected(initialSelection);

                if (!fetchedPost && !fetchedTargetComment && flatCheck.length === 0) {
                    setError("Nothing found in the archive for that Reddit link (it may be missing or restricted).");
                }
            } catch (err) {
                if (!cancelled && err?.name !== "AbortError") {
                    setError("Could not reach Arctic Shift right now. Please try again.");
                }
            } finally {
                if (!cancelled) setLoading(false);
            }
        }

        load();
        return () => {
            cancelled = true;
            controller.abort();
        };
    }, [target, arcticBase, isBlockedUser]);

    function toggle(key) {
        setSelected((prev) => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    }

    function selectAll() {
        const next = new Set();
        if (post) next.add(`p:${post.id}`);
        for (const c of comments) next.add(`c:${c.id}`);
        setSelected(next);
    }

    function clearSelection() {
        setSelected(new Set());
    }

    async function handleCapture(el, filename) {
        if (!el || capturing) return;
        setCapturing(true);
        setNotice("");
        const result = await captureElementPng(el, filename, { width: 720 });
        setCapturing(false);
        if (!result.ok) {
            setNotice("Could not generate screenshot in this browser.");
        } else if (result.skippedImages) {
            setNotice(`Saved ${filename} (external images skipped due to CORS).`);
        } else {
            setNotice(`Saved ${filename}.`);
        }
    }

    const comments = useMemo(() => {
        const seen = new Set();
        const out = [];
        if (targetComment?.id) {
            seen.add(targetComment.id);
            out.push({ ...targetComment, _depth: 0 });
        }
        return flattenTree(rawTree, "top", 0, out, seen);
    }, [rawTree, targetComment]);

    const selectedPost = post && selected.has(`p:${post.id}`) ? post : null;
    const selectedComments = comments.filter((c) => selected.has(`c:${c.id}`));
    const selectedCount = (selectedPost ? 1 : 0) + selectedComments.length;

    const computeGuides = (list) => {
        const meta = [];
        for (let i = 0; i < list.length; i++) {
            const d = list[i]._depth || 0;
            const hasChildren = i + 1 < list.length && (list[i + 1]._depth || 0) > d;
            const ancestorGuides = [];
            for (let a = 0; a < d; a++) {
                let hasLaterSibling = false;
                for (let j = i + 1; j < list.length; j++) {
                    const jd = list[j]._depth || 0;
                    if (jd < a) break;
                    if (jd === a + 1) {
                        hasLaterSibling = true;
                        break;
                    }
                    if (jd === a) break;
                }
                ancestorGuides.push(hasLaterSibling);
            }
            meta.push({ ancestorGuides, hasChildren });
        }
        return meta;
    };

    const commentGuides = useMemo(() => computeGuides(comments), [comments]);
    const selectedGuides = useMemo(() => computeGuides(selectedComments), [selectedComments]);
    const desktopSelectedCount = selectedCount;

    return (
        <div className="max-w-3xl mx-auto px-4 mt-4 pb-16">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4 pb-3 border-b border-[#272729]">
                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        onClick={onBack}
                        className="text-[12px] text-[#818384] hover:text-[#d7dadc] border border-[#343536] hover:border-[#818384] rounded px-2.5 py-1 transition-colors"
                    >
                        ← Back
                    </button>
                    <span className="text-[12px] text-[#818384]">
                        {target.kind === "comment" ? "Comment / Reply" : "Post / Thread"}{" "}
                        <span className="text-[#ff4500] font-medium">{target.postId}</span>
                    </span>
                </div>

                {!loading && !error && (
                    <div className="flex flex-wrap items-center gap-1.5">
                        <button
                            type="button"
                            onClick={selectAll}
                            className="text-[11px] text-[#818384] hover:text-[#d7dadc] border border-[#343536] rounded px-2 py-1 transition-colors"
                        >
                            Select all
                        </button>
                        <button
                            type="button"
                            onClick={clearSelection}
                            className="text-[11px] text-[#818384] hover:text-[#d7dadc] border border-[#343536] rounded px-2 py-1 transition-colors"
                        >
                            Clear
                        </button>
                        <button
                            type="button"
                            disabled={capturing || selectedCount === 0}
                            onClick={() => handleCapture(captureRef.current, `rosint0x-${target.postId}-selected.png`)}
                            className="text-[11px] font-medium text-white bg-[#ff4500] hover:bg-[#fe5301] disabled:opacity-40 disabled:cursor-not-allowed rounded px-2.5 py-1 transition-colors"
                        >
                            {capturing ? "Saving PNG…" : `Screenshot selected (${selectedCount})`}
                        </button>
                    </div>
                )}
            </div>

            {notice && (
                <p role="status" className="text-[11px] text-[#d7dadc] bg-[#1a1a1b] border border-[#343536] rounded px-3 py-1.5 mb-3">
                    {notice}
                </p>
            )}

            {loading ? (
                <p className="text-sm text-[#818384] py-16 text-center">Fetching thread from Arctic Shift…</p>
            ) : error ? (
                <div className="bg-[#1a1a1b] border border-[#343536] rounded p-6 text-center text-sm text-[#818384]">
                    {error}
                </div>
            ) : (
                <div className="flex flex-col gap-3">
                    {post && (
                        <div className="flex items-start gap-2">
                            <input
                                type="checkbox"
                                aria-label="Select post for screenshot"
                                checked={selected.has(`p:${post.id}`)}
                                onChange={() => toggle(`p:${post.id}`)}
                                className="mt-3 accent-[#ff4500] cursor-pointer"
                            />
                            <div className="flex-1 min-w-0">
                                <CapturePostCard post={post} />
                            </div>
                        </div>
                    )}

                    {comments.length > 0 && (
                        <div className="flex flex-col gap-0.5 mt-2">
                            <p className="text-[11px] text-[#818384] mb-1.5">
                                {comments.length} archived {comments.length === 1 ? "reply" : "replies"}
                            </p>
                            {comments.map((c, i) => (
                                <div key={c.id} className="flex items-start gap-2">
                                    <input
                                        type="checkbox"
                                        aria-label={`Select comment by u/${c.author || "deleted"}`}
                                        checked={selected.has(`c:${c.id}`)}
                                        onChange={() => toggle(`c:${c.id}`)}
                                        className="mt-3 accent-[#ff4500] cursor-pointer"
                                    />
                                    <div className="flex-1 min-w-0">
                                        <CaptureCommentCard
                                            comment={c}
                                            postAuthor={post?.author || ""}
                                            isMobile={isMobile}
                                            ancestorGuides={commentGuides[i]?.ancestorGuides || []}
                                            hasChildren={commentGuides[i]?.hasChildren || false}
                                        />
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}

            {/* Visible responsive preview */}
            {selectedCount > 0 && (
                <div className="mt-8">
                    <p className="text-[11px] text-[#818384] mb-2">Screenshot preview ({selectedCount} selected — exports as desktop 720px PNG)</p>
                    <div className="overflow-x-auto">
                        <div className="bg-[#0B1416] border border-[#243238] rounded-xl p-2.5 sm:p-4 flex flex-col gap-1">
                            {selectedPost && <CapturePostCard post={selectedPost} />}
                            {selectedComments.map((c, i) => (
                                <CaptureCommentCard
                                    key={c.id}
                                    comment={c}
                                    postAuthor={post?.author || ""}
                                    compact={!selectedPost}
                                    isMobile={isMobile}
                                    ancestorGuides={selectedGuides[i]?.ancestorGuides || []}
                                    hasChildren={selectedGuides[i]?.hasChildren || false}
                                />
                            ))}
                        </div>
                    </div>
                </div>
            )}

            {/* Off-screen fixed desktop-width (720px) container used for PNG export on all devices */}
            {desktopSelectedCount > 0 && (
                <div
                    aria-hidden="true"
                    className="pointer-events-none fixed -left-[9999px] top-0"
                    style={{ width: 720 }}
                >
                    <div
                        ref={captureRef}
                        style={{ width: 720 }}
                        className="bg-[#0B1416] border border-[#243238] rounded-xl p-4 flex flex-col gap-1 box-border"
                    >
                        {selectedPost && <CapturePostCard post={selectedPost} />}
                        {selectedComments.map((c, i) => (
                            <CaptureCommentCard
                                key={c.id}
                                comment={c}
                                postAuthor={post?.author || ""}
                                compact={!selectedPost}
                                isMobile={false}
                                ancestorGuides={selectedGuides[i]?.ancestorGuides || []}
                                hasChildren={selectedGuides[i]?.hasChildren || false}
                            />
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}
