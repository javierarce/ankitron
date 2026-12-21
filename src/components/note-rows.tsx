import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Note } from "@/lib/types";

const BLOCK = 32;
const ESTIMATED_HEIGHT = 76; // Two text lines, row padding and the gap.
type RowsProps = { notes: Note[]; children: (note: Note) => ReactNode };

/** Keep variable-height rows in normal document flow. Only large decks
 * need placeholders. The first and last blocks stay available for gg/G,
 * and focus keeps adjacent blocks mounted for Tab, arrows and Shift+J/K. */
export function NoteRows({ notes, children }: RowsProps) {
  if (notes.length <= 300 || typeof IntersectionObserver === "undefined") {
    return <div className="space-y-2">{notes.map(children)}</div>;
  }
  return <WindowedRows notes={notes}>{children}</WindowedRows>;
}

function WindowedRows({ notes, children }: RowsProps) {
  const list = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(new Set<number>());
  const [focused, setFocused] = useState<number | null>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  const blocks = Math.ceil(notes.length / BLOCK);

  useEffect(() => {
    const observer = new IntersectionObserver((entries) => {
      setVisible((prev) => {
        const next = new Set(prev);
        for (const entry of entries) {
          const index = Number((entry.target as HTMLElement).dataset.block);
          if (entry.isIntersecting) next.add(index);
          else next.delete(index);
        }
        return next;
      });
    }, { rootMargin: "1200px 0px" });
    for (const block of Array.from(list.current!.children)) observer.observe(block);
    return () => observer.disconnect();
  }, [blocks]);

  return (
    <div ref={list} className="space-y-2" onDragEndCapture={() => setDragging(null)}>
      {Array.from({ length: blocks }, (_, i) => {
        const mounted = i === 0 || i === blocks - 1 || visible.has(i) ||
          i === dragging || (focused !== null && Math.abs(i - focused) <= 1);
        return (
          <div
            key={i}
            data-block={i}
            className="space-y-2"
            onFocusCapture={() => setFocused(i)}
            onDragStartCapture={() => setDragging(i)}
          >
            <RowBlock mounted={mounted} start={i * BLOCK} notes={notes}>
              {children}
            </RowBlock>
          </div>
        );
      })}
    </div>
  );
}

function RowBlock({ mounted, start, notes, children }: RowsProps & { mounted: boolean; start: number }) {
  const [height, setHeight] = useState(BLOCK * ESTIMATED_HEIGHT - 8);
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!mounted || !content.current) return;
    const observer = new ResizeObserver(([entry]) => setHeight(entry.contentRect.height));
    observer.observe(content.current);
    return () => observer.disconnect();
  }, [mounted]);

  if (!mounted) return <div aria-hidden style={{ height }} />;
  return (
    <div ref={content} className="space-y-2">
      {notes.slice(start, start + BLOCK).map(children)}
    </div>
  );
}
