import { useEffect, useRef } from "react";
import { getMediaUrl, MEDIA_ATTR, prepareCardHtml } from "@/lib/audio";

const isTauri =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Renders HTML imperatively via a ref so React never re-creates the
 * inner DOM on re-renders (which would destroy any selected text node
 * inside). Card media (<img>) references bare collection-media filenames the
 * app origin can't serve, so prepareCardHtml strips those srcs (no broken-image
 * flash) and we pull each file from Anki and fade it in. */
export function HtmlContent({
  html,
  className,
}: {
  html: string;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const renderedHtml = useRef<string | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Only rewrite innerHTML when the html actually changes (avoids clobbering
    // selection); image resolution runs every invocation so StrictMode's
    // double-mount can't leave images stuck transparent. The abort signal guards
    // against the html changing before a fetch resolves.
    if (renderedHtml.current !== html) {
      renderedHtml.current = html;
      el.innerHTML = prepareCardHtml(html);
    }
    const controller = new AbortController();
    const { signal } = controller;
    const images = Array.from(el.querySelectorAll<HTMLImageElement>(`img[${MEDIA_ATTR}]`)).values();
    async function resolveImages() {
      for (const img of images) {
        const url = await getMediaUrl(img.getAttribute(MEDIA_ATTR) ?? "", signal);
        if (signal.aborted) return;
        const reveal = () => { img.style.opacity = "1"; };
        if (url) {
          img.onload = img.onerror = reveal;
          img.src = url;
        } else {
          reveal();
        }
      }
    }
    // Pull two at a time, leaving the rest unscheduled when the card changes.
    void resolveImages();
    void resolveImages();
    return () => controller.abort();
  }, [html]);
  // A card <a href> in the webview would navigate the whole app away and leave
  // it stranded. Intercept clicks on links and hand the URL to the OS browser
  // instead; other clicks (audio buttons, plain content) fall through.
  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const anchor = (e.target as HTMLElement).closest("a");
    const href = anchor?.getAttribute("href");
    if (!href) return;
    e.preventDefault();
    // Don't let a link click bubble to the card body, which would reveal the
    // answer (see study-card.tsx). A link click is a link click, nothing more.
    e.stopPropagation();
    // Hand the URL to the OS browser (matches about-dialog.tsx); fall back to a
    // new tab when running outside Tauri (e.g. dev in a plain browser).
    if (isTauri) {
      import("@tauri-apps/plugin-shell").then(({ open }) => open(href));
    } else {
      window.open(href, "_blank", "noopener");
    }
  };
  return <div ref={ref} className={className} onClick={handleClick} />;
}
