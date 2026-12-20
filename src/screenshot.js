import { toPng } from "html-to-image";

function triggerDownload(dataUrl, filename) {
    const a = document.createElement("a");
    a.href = dataUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
}

// Captures a DOM element to a PNG and downloads it locally.
// Retries once without <img> tags if cross-origin Reddit media blocks export.
export async function captureElementPng(element, filename = "rosint0x-capture.png") {
    if (!element) return { ok: false, skippedImages: false };

    const baseOpts = {
        backgroundColor: "#0d0d0d",
        pixelRatio: 2,
        cacheBust: false,
    };

    try {
        const dataUrl = await toPng(element, baseOpts);
        triggerDownload(dataUrl, filename);
        return { ok: true, skippedImages: false };
    } catch {
        try {
            const dataUrl = await toPng(element, {
                ...baseOpts,
                filter: (node) => node?.tagName !== "IMG",
            });
            triggerDownload(dataUrl, filename);
            return { ok: true, skippedImages: true };
        } catch {
            return { ok: false, skippedImages: false };
        }
    }
}
