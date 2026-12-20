import { toPng } from "html-to-image";

function triggerDownload(dataUrl, filename) {
    const a = document.createElement("a");
    a.href = dataUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
}

async function fetchAsDataUrl(url) {
    if (!url || url.startsWith("data:") || url.startsWith("blob:")) return null;
    try {
        const res = await fetch(`/api/proxy-media?url=${encodeURIComponent(url)}`);
        if (!res.ok) return null;
        const blob = await res.blob();
        return await new Promise((resolve) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(typeof reader.result === "string" ? reader.result : null);
            reader.onerror = () => resolve(null);
            reader.readAsDataURL(blob);
        });
    } catch {
        return null;
    }
}

function captureVideoFrame(video) {
    try {
        if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null;
        const canvas = document.createElement("canvas");
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL("image/png");
    } catch {
        return null;
    }
}

// Captures a DOM element to a PNG and downloads it locally.
// Inlines external images/GIFs/avatars through /api/proxy-media and snapshots
// video frames/posters so CORS does not blank out media inside the PNG.
export async function captureElementPng(element, filename = "rosint0x-capture.png", { width } = {}) {
    if (!element) return { ok: false, skippedImages: false };

    const baseOpts = {
        backgroundColor: "#0B1416",
        pixelRatio: 2,
        cacheBust: false,
        ...(width ? { width } : {}),
    };

    const restores = [];
    const failedImgs = new Set();

    try {
        // Inline external <img> (photos, GIFs, Snoo avatars) via proxy as data URLs
        const imgs = [...element.querySelectorAll("img")];
        await Promise.all(imgs.map(async (img) => {
            const rawSrc = img.getAttribute("src") || "";
            if (!rawSrc || rawSrc.startsWith("data:") || img.style.display === "none") return;
            const dataUrl = await fetchAsDataUrl(rawSrc);
            if (dataUrl) {
                const prevSrc = img.getAttribute("src");
                img.setAttribute("src", dataUrl);
                restores.push(() => img.setAttribute("src", prevSrc));
            } else {
                failedImgs.add(img);
            }
        }));

        // Replace <video> elements with a snapshot image (frame or proxied poster)
        const videos = [...element.querySelectorAll("video")];
        await Promise.all(videos.map(async (video) => {
            let snap = captureVideoFrame(video);
            if (!snap && video.poster) snap = await fetchAsDataUrl(video.poster);
            if (!snap) return;
            const replacement = document.createElement("img");
            replacement.src = snap;
            replacement.alt = "Video frame";
            replacement.className = video.className;
            const rect = video.getBoundingClientRect();
            if (rect.width && rect.height) {
                replacement.style.width = `${rect.width}px`;
                replacement.style.height = `${rect.height}px`;
                replacement.style.objectFit = "contain";
            }
            video.parentNode?.insertBefore(replacement, video);
            const prevDisplay = video.style.display;
            video.style.display = "none";
            restores.push(() => {
                replacement.remove();
                video.style.display = prevDisplay;
            });
        }));

        const dataUrl = await toPng(element, {
            ...baseOpts,
            filter: (node) => !failedImgs.has(node),
        });
        triggerDownload(dataUrl, filename);
        return { ok: true, skippedImages: failedImgs.size > 0 };
    } catch {
        try {
            const dataUrl = await toPng(element, {
                ...baseOpts,
                filter: (node) => node?.tagName !== "IMG" && node?.tagName !== "VIDEO",
            });
            triggerDownload(dataUrl, filename);
            return { ok: true, skippedImages: true };
        } catch {
            return { ok: false, skippedImages: false };
        }
    } finally {
        for (const restore of restores) restore();
    }
}
