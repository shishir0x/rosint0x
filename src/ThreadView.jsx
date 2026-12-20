import { useEffect, useRef, useState } from "react";
import { captureElementPng } from "./screenshot.js";

function flattenTree(items, depth = 0, out = [], seen = new Set()) {
    for (const item of items || []) {
        const data = item?.kind === "t1" ? item.data : item;
        if (!data?.id || seen.has(data.id)) continue;
        seen.add(data.id);
        out.push({ ...data, _depth: Math.min(depth, 6) });
        const children = data?.replies?.data?.children;
        if (Array.isArray(children) && children.length > 0) {
            flattenTree(children, depth + 1, out, seen);
        }
    }
    return out;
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

const IMAGE_EXT_RE = /\.(jpe?g|png|gif|webp)(\?.*)?$/i;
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

    const videoUrl = post.media?.reddit_video?.fallback_url
        || post.secure_media?.reddit_video?.fallback_url
        || "";

    if (images.length === 0 && !videoUrl) {
        if (IMAGE_EXT_RE.test(post.url || "")) pushImg(post.url);
        else if (post.preview?.images?.[0]?.source?.url) pushImg(post.preview.images[0].source.url);
        else if (/^https?:\/\//i.test(post.thumbnail || "")) pushImg(post.thumbnail);
    }

    const externalLink = (!post.is_self && post.url && !videoUrl && !images.includes(post.url) && !/reddit\.com\/gallery\//i.test(post.url))
        ? post.url
        : "";

    return { images, videoUrl: unescapeUrl(videoUrl), externalLink };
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

function RichText({ text }) {
    if (!text) return null;
    const nodes = [];
    let lastIdx = 0;
    const regex = new RegExp(URL_OR_MD_SOURCE, "g");
    let match;
    while ((match = regex.exec(text)) !== null) {
        if (match.index > lastIdx) nodes.push(text.slice(lastIdx, match.index));
        const [full, giphyId, mdLabel, mdUrl, bareUrl] = match;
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
    const { images, videoUrl, externalLink } = getPostMedia(post);
    return (
        <div className="bg-[#1a1a1b] border border-[#343536] rounded p-3">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#818384] mb-1.5">
                {post.subreddit && (
                    <span className="font-semibold text-[#d7dadc]">r/{post.subreddit}</span>
                )}
                <span>·</span>
                <span>u/{post.author || "[deleted]"}</span>
                <span>·</span>
                <span>{fmtUtc(post.created_utc)}</span>
                <span>·</span>
                <span className="text-[#ff4500] font-medium">{post.score ?? 0} pts</span>
            </div>
            {post.title && (
                <h2 className="text-[15px] font-semibold text-[#f2f3f5] leading-snug mb-1.5">
                    {post.title}
                </h2>
            )}
            {post.selftext && (
                <p className="text-[13px] text-[#d7dadc] whitespace-pre-wrap break-words leading-relaxed">
                    <RichText text={post.selftext} />
                </p>
            )}
            {videoUrl && (
                <div className="mt-2">
                    <video
                        controls
                        preload="metadata"
                        src={videoUrl}
                        className="max-w-full max-h-[420px] rounded border border-[#343536] bg-black"
                    />
                </div>
            )}
            {images.length > 0 && (
                <div className={`mt-2 ${images.length > 1 ? "grid grid-cols-2 gap-1.5" : ""}`}>
                    {images.map((src, i) => (
                        <a key={src} href={src} target="_blank" rel="noopener noreferrer">
                            <img
                                src={src}
                                alt={`Post media ${i + 1}`}
                                loading="lazy"
                                className="max-w-full max-h-[420px] rounded border border-[#343536] object-contain"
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
                    className="inline-block mt-2 text-[12px] text-[#ff6a33] hover:underline break-all"
                >
                    {externalLink}
                </a>
            )}
        </div>
    );
}

function CaptureCommentCard({ comment, compact = false }) {
    const indent = compact ? 0 : (comment._depth || 0) * 14;
    const inlineImages = getCommentMedia(comment);
    return (
        <div
            style={{ marginLeft: indent }}
            className={`bg-[#1a1a1b] border border-[#343536] rounded p-2.5 ${comment._depth > 0 ? "border-l-2 border-l-[#ff4500]/60" : ""}`}
        >
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#818384] mb-1">
                <span className="font-medium text-[#d7dadc]">u/{comment.author || "[deleted]"}</span>
                {comment.subreddit && (
                    <>
                        <span>·</span>
                        <span>r/{comment.subreddit}</span>
                    </>
                )}
                <span>·</span>
                <span>{fmtUtc(comment.created_utc)}</span>
                <span>·</span>
                <span className="text-[#ff4500] font-medium">{comment.score ?? 0} pts</span>
            </div>
            <div className="text-[13px] text-[#d7dadc] whitespace-pre-wrap break-words leading-relaxed">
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
                                className="max-w-[260px] max-h-[260px] rounded border border-[#343536]"
                                onError={(e) => { e.target.style.display = "none"; }}
                            />
                        </a>
                    ))}
                </div>
            )}
        </div>
    );
}

export default function ThreadView({ target, arcticBase, isBlockedUser, onBack }) {
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [post, setPost] = useState(null);
    const [comments, setComments] = useState([]);
    const [selected, setSelected] = useState(() => new Set());
    const [capturing, setCapturing] = useState(false);
    const [notice, setNotice] = useState("");
    const captureRef = useRef(null);
    const postRef = useRef(null);
    const commentRefs = useRef(new Map());

    useEffect(() => {
        if (!target?.postId) return;
        const controller = new AbortController();
        const { signal } = controller;
        let cancelled = false;

        async function load() {
            setLoading(true);
            setError("");
            setPost(null);
            setComments([]);
            setSelected(new Set());
            setNotice("");

            try {
                const postRes = await fetch(`${arcticBase}/api/posts/ids?ids=${encodeURIComponent(target.postId)}`, {
                    headers: { Accept: "application/json" },
                    signal,
                });
                const postJson = postRes.ok ? await postRes.json() : null;
                let fetchedPost = postJson?.data?.[0] || null;
                if (fetchedPost?.author && await isBlockedUser(fetchedPost.author)) {
                    fetchedPost = null;
                }

                const treeParams = new URLSearchParams({
                    link_id: `t3_${target.postId}`,
                    limit: "50",
                });
                if (target.kind === "comment" && target.commentId) {
                    treeParams.set("parent_id", `t1_${target.commentId}`);
                }

                const [commentRes, treeRes] = await Promise.all([
                    target.kind === "comment" && target.commentId
                        ? fetch(`${arcticBase}/api/comments/ids?ids=t1_${encodeURIComponent(target.commentId)}`, {
                            headers: { Accept: "application/json" },
                            signal,
                        }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
                        : Promise.resolve(null),
                    fetch(`${arcticBase}/api/comments/tree?${treeParams.toString()}`, {
                        headers: { Accept: "application/json" },
                        signal,
                    }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
                ]);

                const combined = [];
                if (commentRes?.data?.[0]) combined.push(commentRes.data[0]);
                const flatTree = flattenTree(treeRes?.data || []);
                const seen = new Set(combined.map((c) => c.id));
                for (const c of flatTree) {
                    if (!seen.has(c.id)) {
                        seen.add(c.id);
                        combined.push(c);
                    }
                }

                // Filter out any comment authored by a blocked user.
                const visibleComments = [];
                for (const c of combined) {
                    if (c.author && c.author !== "[deleted]" && await isBlockedUser(c.author)) continue;
                    visibleComments.push(c);
                }

                if (cancelled) return;
                setPost(fetchedPost);
                setComments(visibleComments);

                const initialSelection = new Set();
                if (target.kind === "comment" && target.commentId && visibleComments.some((c) => c.id === target.commentId)) {
                    initialSelection.add(`c:${target.commentId}`);
                } else if (fetchedPost) {
                    initialSelection.add(`p:${fetchedPost.id}`);
                }
                setSelected(initialSelection);

                if (!fetchedPost && visibleComments.length === 0) {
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
        const result = await captureElementPng(el, filename);
        setCapturing(false);
        if (!result.ok) {
            setNotice("Could not generate screenshot in this browser.");
        } else if (result.skippedImages) {
            setNotice(`Saved ${filename} (external images skipped due to CORS).`);
        } else {
            setNotice(`Saved ${filename}.`);
        }
    }

    const selectedPost = post && selected.has(`p:${post.id}`) ? post : null;
    const selectedComments = comments.filter((c) => selected.has(`c:${c.id}`));
    const selectedCount = (selectedPost ? 1 : 0) + selectedComments.length;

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
                                <div ref={postRef}>
                                    <CapturePostCard post={post} />
                                </div>
                                <div className="flex justify-end mt-1">
                                    <button
                                        type="button"
                                        disabled={capturing}
                                        onClick={() => handleCapture(postRef.current, `rosint0x-post-${post.id}.png`)}
                                        className="text-[11px] text-[#818384] hover:text-[#d7dadc] border border-[#343536] hover:border-[#818384] rounded px-2 py-0.5 transition-colors disabled:opacity-40"
                                    >
                                        Download post PNG
                                    </button>
                                </div>
                            </div>
                        </div>
                    )}

                    {comments.length > 0 && (
                        <div className="flex flex-col gap-2 mt-2">
                            <p className="text-[11px] text-[#818384]">
                                {comments.length} archived {comments.length === 1 ? "reply" : "replies"}
                            </p>
                            {comments.map((c) => (
                                <div key={c.id} className="flex items-start gap-2">
                                    <input
                                        type="checkbox"
                                        aria-label={`Select comment by u/${c.author || "deleted"}`}
                                        checked={selected.has(`c:${c.id}`)}
                                        onChange={() => toggle(`c:${c.id}`)}
                                        className="mt-3 accent-[#ff4500] cursor-pointer"
                                    />
                                    <div className="flex-1 min-w-0">
                                        <div ref={(el) => {
                                            if (el) commentRefs.current.set(c.id, el);
                                            else commentRefs.current.delete(c.id);
                                        }}>
                                            <CaptureCommentCard comment={c} />
                                        </div>
                                        <div className="flex justify-end mt-1">
                                            <button
                                                type="button"
                                                disabled={capturing}
                                                onClick={() => handleCapture(commentRefs.current.get(c.id), `rosint0x-comment-${c.id}.png`)}
                                                className="text-[11px] text-[#818384] hover:text-[#d7dadc] border border-[#343536] hover:border-[#818384] rounded px-2 py-0.5 transition-colors disabled:opacity-40"
                                            >
                                                Download reply PNG
                                            </button>
                                        </div>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}

            {/* Dedicated preview & capture container for bundled multi-item screenshots */}
            {selectedCount > 0 && (
                <div className="mt-8">
                    <p className="text-[11px] text-[#818384] mb-2">Screenshot preview ({selectedCount} selected)</p>
                    <div
                        ref={captureRef}
                        className="bg-[#0d0d0d] border border-[#343536] rounded-lg p-4 flex flex-col gap-2"
                    >
                        {selectedPost && <CapturePostCard post={selectedPost} />}
                        {selectedComments.map((c) => (
                            <CaptureCommentCard key={c.id} comment={c} compact={!selectedPost} />
                        ))}
                        <div className="flex items-center justify-between pt-2 mt-1 border-t border-[#272729] text-[10px] text-[#818384]">
                            <span>Rosint0x archive capture</span>
                            <span>{target.subreddit ? `r/${target.subreddit}` : `post/${target.postId}`}</span>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
