import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

export interface ResizeHandleProps {
  id?: string;
  orientation: "vertical" | "horizontal";
  ariaLabel: string;
  className?: string;
  style?: CSSProperties;
  valueNow?: number;
  valueMin?: number;
  valueMax?: number;
  /** Called once when a pointer drag starts. */
  onDragStart?: () => void;
  /** Called continuously during pointer drag with total pixel delta from drag start. */
  onDragMove: (totalDeltaPx: number) => void;
  /** Called once when a pointer drag finishes or cancels. */
  onDragEnd?: () => void;
  /** Called on keyboard arrow adjustment (+16px / -16px, or 48px with Shift). */
  onStepPx: (stepPx: number) => void;
  /** Called on double-click to reset this divider to its default value. */
  onReset: () => void;
}

const KEYBOARD_STEP_PX = 16;
const KEYBOARD_LARGE_STEP_PX = 48;

export function ResizeHandle({
  id,
  orientation,
  ariaLabel,
  className,
  style,
  valueNow,
  valueMin,
  valueMax,
  onDragStart,
  onDragMove,
  onDragEnd,
  onStepPx,
  onReset,
}: ResizeHandleProps) {
  const [dragging, setDragging] = useState(false);
  const dragOriginRef = useRef<{ pointerId: number; startPos: number } | null>(
    null,
  );
  const prevBodyStyleRef = useRef<{
    cursor: string;
    userSelect: string;
  } | null>(null);

  const restoreBodyStyle = useCallback(() => {
    if (prevBodyStyleRef.current && typeof document !== "undefined") {
      document.body.style.cursor = prevBodyStyleRef.current.cursor;
      document.body.style.userSelect = prevBodyStyleRef.current.userSelect;
      prevBodyStyleRef.current = null;
    }
  }, []);

  const endDrag = useCallback(
    (target?: EventTarget | null, pointerId?: number) => {
      if (!dragOriginRef.current) {
        return;
      }
      if (
        target instanceof HTMLElement &&
        typeof pointerId === "number" &&
        typeof target.releasePointerCapture === "function"
      ) {
        try {
          if (target.hasPointerCapture?.(pointerId)) {
            target.releasePointerCapture(pointerId);
          }
        } catch {
          // Ignore release failures on synthetic/detached pointers
        }
      }
      dragOriginRef.current = null;
      setDragging(false);
      restoreBodyStyle();
      onDragEnd?.();
    },
    [onDragEnd, restoreBodyStyle],
  );

  useEffect(() => {
    return () => {
      dragOriginRef.current = null;
      restoreBodyStyle();
    };
  }, [restoreBodyStyle]);

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) {
      return;
    }
    e.preventDefault();
    const startPos = orientation === "vertical" ? e.clientX : e.clientY;
    dragOriginRef.current = { pointerId: e.pointerId, startPos };
    setDragging(true);

    if (typeof document !== "undefined") {
      prevBodyStyleRef.current = {
        cursor: document.body.style.cursor,
        userSelect: document.body.style.userSelect,
      };
      document.body.style.cursor =
        orientation === "vertical" ? "col-resize" : "row-resize";
      document.body.style.userSelect = "none";
    }

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Fallback safely in environments without pointer capture
    }
    onDragStart?.();
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    if (!origin || origin.pointerId !== e.pointerId) {
      return;
    }
    const currentPos = orientation === "vertical" ? e.clientX : e.clientY;
    onDragMove(currentPos - origin.startPos);
  };

  const handlePointerUpOrCancel = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (dragOriginRef.current?.pointerId !== e.pointerId) {
      return;
    }
    endDrag(e.currentTarget, e.pointerId);
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? KEYBOARD_LARGE_STEP_PX : KEYBOARD_STEP_PX;
    if (orientation === "vertical") {
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        onStepPx(-step);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        onStepPx(step);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      onStepPx(-step);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      onStepPx(step);
    }
  };

  return (
    <div
      id={id}
      role="separator"
      aria-orientation={orientation}
      aria-label={ariaLabel}
      aria-valuenow={
        typeof valueNow === "number" ? Math.round(valueNow) : undefined
      }
      aria-valuemin={
        typeof valueMin === "number" ? Math.round(valueMin) : undefined
      }
      aria-valuemax={
        typeof valueMax === "number" ? Math.round(valueMax) : undefined
      }
      tabIndex={0}
      data-dragging={dragging ? "true" : "false"}
      className={`resize-handle resize-handle-${orientation}${className ? ` ${className}` : ""}`}
      style={style}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUpOrCancel}
      onPointerCancel={handlePointerUpOrCancel}
      onLostPointerCapture={(e) => endDrag(e.currentTarget, e.pointerId)}
      onDoubleClick={(e) => {
        e.preventDefault();
        onReset();
      }}
      onKeyDown={handleKeyDown}
    />
  );
}
