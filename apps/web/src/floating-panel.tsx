import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { CaretDownIcon as CaretDown } from "@phosphor-icons/react/dist/csr/CaretDown";
import { CaretUpIcon as CaretUp } from "@phosphor-icons/react/dist/csr/CaretUp";

const MIN_WIDTH = 260;
const MAX_WIDTH = 640;
const DEFAULT_WIDTH = 430;

function stored(id: string) {
  try {
    const raw = localStorage.getItem(`edltp-panel-${id}`);
    if (!raw) return null;
    const value = JSON.parse(raw) as { width?: unknown; minimized?: unknown };
    return {
      width:
        typeof value.width === "number"
          ? Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, value.width))
          : DEFAULT_WIDTH,
      minimized: value.minimized === true,
    };
  } catch {
    return null;
  }
}

/**
 * Floating island over the map. The map, header and sidebar never move:
 * this panel only minimizes to its toolbar, or resizes by dragging its
 * right edge (desktop) / arrow keys when the handle is focused.
 */
export function FloatingPanel({
  id,
  label,
  className = "",
  defaultWidth = DEFAULT_WIDTH,
  children,
}: {
  id: string;
  label: string;
  className?: string;
  defaultWidth?: number;
  children: ReactNode;
}) {
  const [width, setWidth] = useState(defaultWidth);
  const [minimized, setMinimized] = useState(false);
  const drag = useRef<{ startX: number; startWidth: number } | null>(null);

  useEffect(() => {
    const saved = stored(id);
    if (saved) {
      setWidth(saved.width === DEFAULT_WIDTH ? defaultWidth : saved.width);
      setMinimized(saved.minimized);
    }
    // Restore once per panel.
  }, [id]);

  useEffect(() => {
    try {
      localStorage.setItem(
        `edltp-panel-${id}`,
        JSON.stringify({ width, minimized }),
      );
    } catch {
      // Storage unavailable (private mode): panel still works for the session.
    }
  }, [id, width, minimized]);

  const clamp = (next: number) =>
    Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(next)));

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (minimized) return;
    drag.current = { startX: event.clientX, startWidth: width };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    setWidth(clamp(drag.current.startWidth + event.clientX - drag.current.startX));
  };
  const endDrag = () => {
    drag.current = null;
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowRight") {
      event.preventDefault();
      setWidth((w) => clamp(w + 24));
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      setWidth((w) => clamp(w - 24));
    } else if (event.key === "Home") {
      event.preventDefault();
      setWidth(defaultWidth);
    }
  };

  return (
    <div
      className={`stack sheet floating-panel ${className}${minimized ? " panel-minimized" : ""}`}
      style={{ "--panel-width": `${width}px` } as CSSProperties}
      data-panel={id}
    >
      <div className="floating-panel-bar">
        <span className="floating-panel-grip" aria-hidden="true" />
        <span className="floating-panel-label">{label}</span>
        <button
          type="button"
          className="floating-panel-toggle"
          aria-expanded={!minimized}
          onClick={() => setMinimized(!minimized)}
        >
          {minimized ? (
            <CaretUp aria-hidden="true" />
          ) : (
            <CaretDown aria-hidden="true" />
          )}
          {minimized ? "Restore panel" : "Minimize panel"}
        </button>
      </div>
      <div className="floating-panel-body" hidden={minimized}>
        {children}
      </div>
      {!minimized && (
        <div
          className="floating-panel-resize"
          role="separator"
          aria-orientation="vertical"
          aria-label={`Resize ${label}`}
          aria-valuemin={MIN_WIDTH}
          aria-valuemax={MAX_WIDTH}
          aria-valuenow={width}
          tabIndex={0}
          title="Drag to resize panel"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onKeyDown={onKeyDown}
          onDoubleClick={() => setWidth(defaultWidth)}
        />
      )}
    </div>
  );
}
