/* global Buffer */
const ALLOWED_HOSTS = new Set([
    "i.redd.it",
    "preview.redd.it",
    "external-preview.redd.it",
    "i.giphy.com",
    "media.giphy.com",
    "media0.giphy.com",
    "media1.giphy.com",
    "media2.giphy.com",
    "media3.giphy.com",
    "media4.giphy.com",
    "www.redditstatic.com",
]);

export function isAllowedMediaUrl(rawUrl) {
    try {
        const u = new URL(String(rawUrl || "").trim());
        return u.protocol === "https:" && ALLOWED_HOSTS.has(u.hostname.toLowerCase());
    } catch {
        return false;
    }
}

export async function fetchMediaProxy(rawUrl) {
    const clean = String(rawUrl || "").trim();
    if (!isAllowedMediaUrl(clean)) {
        return { status: 400, contentType: "application/json", body: Buffer.from(JSON.stringify({ error: "Disallowed media URL" })) };
    }
    try {
        const res = await fetch(clean, {
            headers: {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
                Accept: "image/*,*/*;q=0.8",
            },
            signal: AbortSignal.timeout(12000),
        });
        if (!res.ok) {
            return { status: res.status, contentType: "application/json", body: Buffer.from(JSON.stringify({ error: "Media fetch failed" })) };
        }
        const contentType = res.headers.get("content-type") || "application/octet-stream";
        if (!contentType.startsWith("image/")) {
            return { status: 415, contentType: "application/json", body: Buffer.from(JSON.stringify({ error: "Not an image" })) };
        }
        const buf = Buffer.from(await res.arrayBuffer());
        return { status: 200, contentType, body: buf };
    } catch {
        return { status: 502, contentType: "application/json", body: Buffer.from(JSON.stringify({ error: "Proxy error" })) };
    }
}

export default async function handler(req, res) {
    const result = await fetchMediaProxy(req.query?.url);
    res.setHeader("Content-Type", result.contentType);
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", result.status === 200 ? "public, max-age=86400" : "no-store");
    return res.status(result.status).send(result.body);
}
