const SHARE_RE = /^https:\/\/(?:www\.|old\.|new\.)?reddit\.com\/r\/[A-Za-z0-9_]+\/s\/[A-Za-z0-9_-]+\/?(?:\?.*)?$/;

export async function resolveRedditShareUrl(rawUrl) {
    const clean = String(rawUrl || "").trim();
    if (!SHARE_RE.test(clean)) {
        return { status: 400, body: { error: "Invalid Reddit share URL" } };
    }
    try {
        const res = await fetch(clean, {
            method: "GET",
            redirect: "manual",
            headers: {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
                Accept: "text/html",
            },
            signal: AbortSignal.timeout(8000),
        });
        const location = res.headers.get("location") || "";
        if (!location) {
            return { status: 404, body: { error: "Share link did not redirect" } };
        }
        const resolved = new URL(location, "https://www.reddit.com");
        if (!/(^|\.)reddit\.com$/i.test(resolved.hostname)) {
            return { status: 400, body: { error: "Unexpected redirect host" } };
        }
        return { status: 200, body: { url: resolved.toString() } };
    } catch {
        return { status: 502, body: { error: "Failed to resolve share link" } };
    }
}

export default async function handler(req, res) {
    const url = req.query?.url;
    const result = await resolveRedditShareUrl(url);
    res.setHeader("Cache-Control", "no-store");
    return res.status(result.status).json(result.body);
}
