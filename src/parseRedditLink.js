const ID_RE = /^[a-z0-9]+$/i;

// Parses a pasted Reddit post, comment, or thread URL.
// Returns null for usernames or user-profile URLs so normal user search runs.
export function parseRedditLink(input) {
    const raw = String(input || "").trim();
    if (!raw || !/^https?:\/\//i.test(raw) && !/^(www\.|old\.|new\.)?(reddit\.com|redd\.it)\//i.test(raw)) {
        return null;
    }

    let url;
    try {
        url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    } catch {
        return null;
    }

    const host = url.hostname.toLowerCase();
    const parts = url.pathname.split("/").filter(Boolean);

    // Short links: https://redd.it/<postId>
    if (host === "redd.it" || host === "www.redd.it") {
        const postId = parts[0];
        if (postId && ID_RE.test(postId)) return { kind: "post", postId, subreddit: "" };
        return null;
    }

    if (!/(^|\.)reddit\.com$/.test(host)) return null;

    // Mobile share links: /r/<sub>/s/<code> (redirect-only; ID isn't in the URL)
    const shareIdx = parts.findIndex((p) => p.toLowerCase() === "s");
    if (shareIdx >= 2 && parts[shareIdx - 2].toLowerCase() === "r" && parts[shareIdx + 1]) {
        return { kind: "share", subreddit: parts[shareIdx - 1], code: parts[shareIdx + 1] };
    }

    // /r/<sub>/comments/<postId>/<slug>/<commentId>
    // /r/<sub>/comments/<postId>/comment/<commentId>
    // /comments/<postId>/_/<commentId>
    const commentsIdx = parts.findIndex((p) => p.toLowerCase() === "comments");
    if (commentsIdx === -1) return null;

    const subreddit = commentsIdx >= 2 && parts[commentsIdx - 2].toLowerCase() === "r"
        ? parts[commentsIdx - 1]
        : "";
    const postId = parts[commentsIdx + 1];
    if (!postId || !ID_RE.test(postId)) return null;

    const maybeCommentId = parts[commentsIdx + 3];
    if (maybeCommentId && ID_RE.test(maybeCommentId)) {
        return { kind: "comment", postId, commentId: maybeCommentId, subreddit };
    }

    return { kind: "post", postId, subreddit };
}
