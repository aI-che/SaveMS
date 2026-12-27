import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { AnalyzeResponse } from '../../types/api';
import { riskStyles } from '../../lib/format';

interface MiniPopupOverlayProps {
  result: AnalyzeResponse | null;
  visible: boolean;
  onDismiss: () => void;
  onMarkSafe: (result: AnalyzeResponse) => Promise<void>;
  markingSafe: boolean;
  markedSafeSuccess: boolean;
  autoDismissOverrideMs?: number;
}

export function MiniPopupOverlay({
  result,
  visible,
  onDismiss,
  onMarkSafe,
  markingSafe,
  markedSafeSuccess,
  autoDismissOverrideMs,
}: MiniPopupOverlayProps) {
  const [hovered, setHovered] = useState(false);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [progress, setProgress] = useState(1);

  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const remainingRef = useRef<number>(7000);
  const lastFrameRef = useRef<number | null>(null);
  const totalDurationRef = useRef<number>(7000);

  const isSafePill = result?.risk_level === 'safe';

  // Reset state whenever a new scan result arrives
  useEffect(() => {
    if (!result || !visible) return;
    const duration = isSafePill
      ? 2600
      : autoDismissOverrideMs ?? result.popup?.auto_dismiss_ms ?? 7000;
    totalDurationRef.current = duration;
    remainingRef.current = duration;
    lastFrameRef.current = null;
    setProgress(1);
    setDragOffset({ x: 0, y: 0 });
    setIsDragging(false);
  }, [result, visible, isSafePill, autoDismissOverrideMs]);

  // Smooth auto-dismiss countdown (pauses on hover, drag, or while saving)
  useEffect(() => {
    if (!visible || !result) return;
    if (hovered || isDragging || markingSafe) {
      lastFrameRef.current = null;
      return;
    }

    let rafId = 0;
    const tick = (now: number) => {
      if (lastFrameRef.current === null) {
        lastFrameRef.current = now;
      }
      const delta = now - lastFrameRef.current;
      lastFrameRef.current = now;
      remainingRef.current = Math.max(0, remainingRef.current - delta);
      const ratio = remainingRef.current / Math.max(1, totalDurationRef.current);
      setProgress(ratio);

      if (remainingRef.current <= 0) {
        onDismiss();
        return;
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [visible, result, hovered, isDragging, markingSafe, onDismiss]);

  if (!visible || !result) return null;

  const styles = riskStyles(result.risk_level);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    dragStartRef.current = { x: e.clientX, y: e.clientY };
    setIsDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current) return;
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;
    // Allow swiping right (positive dx) or downward (positive dy) to dismiss
    const clampedX = dx < 0 ? dx * 0.2 : dx;
    const clampedY = dy < 0 ? dy * 0.2 : dy;
    setDragOffset({ x: clampedX, y: clampedY });
  };

  const handlePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const shouldDismiss = dragOffset.x > 80 || dragOffset.y > 42;
    dragStartRef.current = null;
    setIsDragging(false);
    if (shouldDismiss) {
      onDismiss();
    } else {
      setDragOffset({ x: 0, y: 0 });
    }
  };

  const dragDistance = Math.max(
    Math.max(0, dragOffset.x) / 140,
    Math.max(0, dragOffset.y) / 85,
  );
  const opacity = Math.max(0.25, 1 - dragDistance * 0.75);

  // Brief compact Safe badge anchored right at the incoming message zone (bottom-left)
  if (isSafePill) {
    return (
      <div className="pointer-events-none absolute bottom-[66px] left-3 right-8 z-30 flex justify-start">
        <div
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
          style={{
            transform: `translate3d(${dragOffset.x}px, ${dragOffset.y}px, 0)`,
            opacity,
            transition: isDragging ? 'none' : 'transform 180ms ease, opacity 180ms ease',
            backgroundColor: styles.bg,
            borderColor: styles.border,
            color: styles.fg,
            boxShadow: 'var(--shadow-overlay)',
          }}
          className="pointer-events-auto relative overflow-hidden rounded-[8px] border px-2.5 py-1.5 flex items-center gap-1.5 cursor-grab active:cursor-grabbing select-none"
        >
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" strokeWidth={1.9} />
          <span className="text-[11px] font-semibold tracking-[-0.01em]">
            Güvenli mesaj
          </span>
          <span className="text-[10.5px] opacity-80">· Risk tespit edilmedi</span>
          <button
            type="button"
            onClick={onDismiss}
            className="ml-1 rounded p-0.5 opacity-65 hover:opacity-100 cursor-pointer"
            aria-label="Kapat"
          >
            <X className="h-3 w-3" />
          </button>
          <div
            className="absolute bottom-0 left-0 h-[2px]"
            style={{
              width: `${progress * 100}%`,
              backgroundColor: styles.fg,
              opacity: 0.45,
            }}
          />
        </div>
      </div>
    );
  }

  // Concise short reason (at most 2 brief cues — zero detail clutter)
  const shortReason = result.otp_exception_triggered
    ? 'Doğrulama kodu (OTP) talebi'
    : result.summary_reasons.length > 0
      ? result.summary_reasons.slice(0, 2).join(' · ')
      : result.popup?.subtitle || 'Şüpheli mesaj örüntüsü';

  const verdictLabel = result.risk_level === 'high' ? 'Riskli Mesaj' : 'Şüpheli Mesaj';

  // Message-anchored contextual overlay card (bottom-left incoming message zone, NOT top banner ad)
  return (
    <div className="pointer-events-none absolute bottom-[66px] left-3 right-8 z-30">
      <div
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        style={{
          transform: `translate3d(${dragOffset.x}px, ${dragOffset.y}px, 0)`,
          opacity,
          transition: isDragging
            ? 'none'
            : 'transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1), opacity 180ms ease',
          backgroundColor: 'var(--bg-surface)',
          borderColor: styles.border,
          boxShadow: 'var(--shadow-overlay)',
        }}
        className="pointer-events-auto relative rounded-[9px] border select-none cursor-grab active:cursor-grabbing"
        role="alert"
      >
        {/* Subtle top-left pointer caret linking the warning to the incoming message bubble above */}
        <div
          className="absolute -top-[5px] left-5 h-2.5 w-2.5 rotate-45 border-l border-t"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: styles.border,
          }}
        />

        {/* Overflow-clipped inner body for crisp left accent stripe + progress bar */}
        <div className="relative overflow-hidden rounded-[8px]">
          <div
            className="absolute inset-y-0 left-0 w-[3.5px]"
            style={{ backgroundColor: styles.fg }}
          />

          <div className="pl-3.5 pr-2.5 py-2">
            {/* Row 1: Risk verdict + compact "Güvenli" + close */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                {result.risk_level === 'high' ? (
                  <ShieldAlert
                    className="h-3.5 w-3.5 shrink-0"
                    style={{ color: styles.fg }}
                    strokeWidth={1.9}
                  />
                ) : (
                  <AlertTriangle
                    className="h-3.5 w-3.5 shrink-0"
                    style={{ color: styles.fg }}
                    strokeWidth={1.9}
                  />
                )}
                <span
                  className="text-[11.5px] font-bold tracking-[-0.01em] truncate"
                  style={{ color: styles.fg }}
                >
                  {verdictLabel}
                </span>
                <span
                  className="font-mono text-[10.5px] font-semibold tabular-nums px-1.5 py-[1px] rounded-[4px] shrink-0"
                  style={{
                    backgroundColor: styles.bg,
                    color: styles.fg,
                  }}
                >
                  %{result.final_score}
                </span>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                {markedSafeSuccess || result.allowlisted ? (
                  <span
                    className="inline-flex items-center gap-0.5 rounded-[4px] px-1.5 py-0.5 text-[10px] font-medium"
                    style={{
                      backgroundColor: 'var(--safe-bg)',
                      color: 'var(--safe-fg)',
                    }}
                  >
                    <CheckCircle2 className="h-2.5 w-2.5" />
                    Güvenli
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={markingSafe}
                    onClick={() => onMarkSafe(result)}
                    className="inline-flex items-center gap-0.5 rounded-[4px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors cursor-pointer disabled:opacity-60"
                    style={{
                      backgroundColor: 'var(--bg-inset)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--ink-secondary)',
                    }}
                    title="Yanlış alarm ise güvenli işaretle"
                  >
                    <Check className="h-2.5 w-2.5" />
                    <span>{markingSafe ? '...' : 'Güvenli'}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={onDismiss}
                  className="flex h-5 w-5 items-center justify-center rounded-[4px] hover:opacity-80 cursor-pointer"
                  style={{ color: 'var(--ink-muted)' }}
                  aria-label="Kapat"
                >
                  <X className="h-3.5 w-3.5" strokeWidth={1.8} />
                </button>
              </div>
            </div>

            {/* Row 2: Short, clear reason why it is risky */}
            <p
              className="mt-1 text-[11.5px] leading-[1.35] line-clamp-2"
              style={{ color: 'var(--ink-primary)' }}
            >
              {shortReason}
            </p>
          </div>

          {/* Thin auto-dismiss bar */}
          <div
            className="h-[2px] w-full"
            style={{ backgroundColor: 'var(--bg-subtle)' }}
          >
            <div
              className="h-full"
              style={{
                width: `${progress * 100}%`,
                backgroundColor: styles.fg,
                opacity: hovered ? 0.35 : 0.8,
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
