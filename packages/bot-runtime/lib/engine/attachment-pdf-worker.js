import { fileURLToPath } from "node:url";
import { getDocument, VerbosityLevel } from "pdfjs-dist/legacy/build/pdf.mjs";
const MAX_PDF_PAGES = 20;
const PDFJS_PACKAGE = import.meta.resolve("pdfjs-dist/package.json");
async function extractPdfText(data, maxTextBytes) {
    const task = getDocument({
        data: new Uint8Array(data),
        verbosity: VerbosityLevel.ERRORS,
        // PDF.js requires a literal trailing slash even for native Windows paths.
        cMapUrl: fileURLToPath(new URL("./cmaps", PDFJS_PACKAGE)) + "/",
        standardFontDataUrl: fileURLToPath(new URL("./standard_fonts", PDFJS_PACKAGE)) + "/",
        disableFontFace: true,
        useSystemFonts: false,
        useWorkerFetch: false,
        useWasm: false,
        stopAtErrors: true,
    });
    try {
        const pdf = await task.promise;
        if (pdf.numPages > MAX_PDF_PAGES)
            return { error: "limit" };
        const pages = [];
        let totalBytes = 0;
        let hasText = false;
        for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
            const page = await pdf.getPage(pageNumber);
            const reader = page.streamTextContent().getReader();
            const parts = [`Page ${pageNumber}\n`];
            totalBytes += Buffer.byteLength(parts[0], "utf8") + 2;
            let hasPageText = false;
            try {
                for (;;) {
                    const { value, done } = await reader.read();
                    if (done)
                        break;
                    for (const item of value.items) {
                        if (!("str" in item))
                            continue;
                        const part = `${item.str}${item.hasEOL ? "\n" : " "}`;
                        totalBytes += Buffer.byteLength(part, "utf8");
                        if (totalBytes > maxTextBytes)
                            return { error: "limit" };
                        parts.push(part);
                        hasPageText ||= item.str.trim().length > 0;
                    }
                }
            }
            finally {
                await reader.cancel().catch(() => { });
                page.cleanup();
            }
            if (!hasPageText) {
                const placeholder = "[No extractable text on this page]";
                totalBytes += Buffer.byteLength(placeholder, "utf8");
                if (totalBytes > maxTextBytes)
                    return { error: "limit" };
                parts.push(placeholder);
            }
            hasText ||= hasPageText;
            pages.push(parts.join("").trimEnd());
        }
        return hasText ? { text: pages.join("\n\n") } : { error: "no-text" };
    }
    catch {
        return { error: "invalid" };
    }
    finally {
        await task.destroy().catch(() => { });
    }
}
process.once("message", async ({ data, maxTextBytes }) => {
    const result = await extractPdfText(data, maxTextBytes).catch(() => ({ error: "invalid" }));
    process.send?.(result, () => process.disconnect());
});
