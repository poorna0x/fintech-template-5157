import { useEffect, useMemo, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import NumberFlow from '@number-flow/react';

type FlipNumberOptions = {
  ready?: boolean;
  introFromZero?: boolean;
  replayKey?: number | string;
  animated?: boolean;
};

const INTRO_HOLD_MS = 80;
const LITE_TWEEN_MS = 420;

function detectLiteNumberMotion(): boolean {
  if (typeof window === 'undefined') return false;
  if (Capacitor.isNativePlatform()) return true;
  return (
    window.matchMedia('(max-width: 767px)').matches ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function useLiteNumberMotion(): boolean {
  const [lite, setLite] = useState(detectLiteNumberMotion);

  useEffect(() => {
    const mobile = window.matchMedia('(max-width: 767px)');
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setLite(detectLiteNumberMotion());
    mobile.addEventListener('change', update);
    reduce.addEventListener('change', update);
    return () => {
      mobile.removeEventListener('change', update);
      reduce.removeEventListener('change', update);
    };
  }, []);

  return lite;
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function useFlipNumberValue(
  value: number,
  { ready = true, introFromZero = true, replayKey = 0 }: FlipNumberOptions = {}
): { shown: number; animated: boolean } {
  const [shown, setShown] = useState(() => (introFromZero ? 0 : value));
  const [animated, setAnimated] = useState(true);
  const introPendingRef = useRef(introFromZero);
  const startedReplayRef = useRef<number | string | null>(null);
  const valueRef = useRef(value);
  valueRef.current = value;

  useEffect(() => {
    if (!introFromZero) {
      introPendingRef.current = false;
      setAnimated(false);
      setShown(valueRef.current);
      return;
    }

    if (!ready) {
      introPendingRef.current = true;
      setShown(0);
      return;
    }

    const sameReplay = startedReplayRef.current === replayKey;
    if (sameReplay && !introPendingRef.current) {
      setShown(valueRef.current);
      return;
    }

    const firstReplay = startedReplayRef.current == null;
    introPendingRef.current = true;
    if (!firstReplay && !sameReplay) setAnimated(false);
    setShown(0);
    startedReplayRef.current = replayKey;

    if (prefersReducedMotion()) {
      introPendingRef.current = false;
      setAnimated(false);
      setShown(valueRef.current);
      return;
    }

    let cancelled = false;
    let playTimer = 0;
    const holdTimer = window.setTimeout(() => {
      if (cancelled) return;
      setAnimated(true);
      playTimer = window.setTimeout(() => {
        if (cancelled) return;
        introPendingRef.current = false;
        setShown(valueRef.current);
      }, 32);
    }, INTRO_HOLD_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(holdTimer);
      window.clearTimeout(playTimer);
    };
  }, [introFromZero, ready, replayKey]);

  useEffect(() => {
    if (!ready || introPendingRef.current) return;
    setShown(value);
  }, [ready, value]);

  return { shown, animated };
}

type FlipNumberProps = FlipNumberOptions & {
  value: number;
  currency?: boolean;
  fractionDigits?: number;
  suffix?: string;
  className?: string;
};

function reservedChars(
  value: number,
  currency: boolean,
  digits: number | undefined,
  suffix?: string
): number {
  const n = digits === 0 ? Math.round(value) : value;
  const formatted = n.toLocaleString('en-IN', {
    minimumFractionDigits: digits ?? 0,
    maximumFractionDigits: digits ?? (currency ? 0 : 3),
  });
  return `${currency ? '₹ ' : ''}${formatted}${suffix ?? ''}`.length;
}

function formatLiteValue(value: number, digits: number | undefined, currency: boolean): string {
  const n = digits === 0 ? Math.round(value) : value;
  if (currency || digits != null) {
    return n.toLocaleString('en-IN', {
      minimumFractionDigits: digits ?? 0,
      maximumFractionDigits: digits ?? 0,
    });
  }
  return String(n);
}

function scheduleMotionFrame(cb: (now: number) => void): () => void {
  let done = false;
  let frame = 0;
  let timer = 0;
  const run = (now: number) => {
    if (done) return;
    done = true;
    window.cancelAnimationFrame(frame);
    window.clearTimeout(timer);
    cb(now);
  };
  frame = window.requestAnimationFrame(run);
  timer = window.setTimeout(() => run(performance.now()), 32);
  return () => {
    done = true;
    window.cancelAnimationFrame(frame);
    window.clearTimeout(timer);
  };
}

function useLiteTween(target: number, enabled: boolean, integer: boolean): number {
  const [shown, setShown] = useState(target);
  const shownRef = useRef(target);

  useEffect(() => {
    const snap = integer ? Math.round(target) : target;
    if (!enabled) {
      shownRef.current = snap;
      setShown(snap);
      return;
    }

    const from = shownRef.current;
    if (from === snap) return;

    const start = performance.now();
    let cancelFrame = () => {};
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / LITE_TWEEN_MS);
      const eased = 1 - (1 - t) ** 3;
      const next = from + (snap - from) * eased;
      const display = integer ? Math.round(next) : next;
      if (display !== shownRef.current) {
        shownRef.current = display;
        setShown(display);
      }
      if (t < 1) cancelFrame = scheduleMotionFrame(tick);
      else if (shownRef.current !== snap) {
        shownRef.current = snap;
        setShown(snap);
      }
    };
    cancelFrame = scheduleMotionFrame(tick);
    return () => cancelFrame();
  }, [enabled, integer, target]);

  return shown;
}

export function FlipNumber({
  value,
  currency = false,
  fractionDigits,
  suffix,
  className,
  ready = true,
  introFromZero = true,
  replayKey = 0,
  animated = true,
}: FlipNumberProps) {
  const lite = useLiteNumberMotion();
  const flip = useFlipNumberValue(value, { ready, introFromZero, replayKey });
  const digits = fractionDigits ?? (currency ? 0 : undefined);
  const tweenTarget = digits === 0 ? Math.round(flip.shown) : flip.shown;
  const integerLite = digits == null || digits === 0;
  const liteShown = useLiteTween(
    tweenTarget,
    lite && animated && flip.animated && ready,
    integerLite
  );
  const liteDisplayValue = integerLite ? Math.round(liteShown) : liteShown;
  const displayValue = digits === 0 ? Math.round(flip.shown) : flip.shown;
  const labelValue = digits === 0 ? Math.round(value) : value;
  const label = `${currency ? '₹ ' : ''}${labelValue}${suffix ?? ''}`;
  const format = useMemo(
    () =>
      currency || digits != null
        ? {
            minimumFractionDigits: digits ?? 0,
            maximumFractionDigits: digits ?? 0,
          }
        : undefined,
    [currency, digits]
  );
  const minWidth = `${reservedChars(value, currency, digits, suffix)}ch`;
  const liteText = formatLiteValue(lite ? liteDisplayValue : displayValue, digits, currency);

  return (
    <>
      <span className="sr-only">{ready ? label : '\u00a0'}</span>
      <span
        aria-hidden="true"
        className={`inline-block tabular-nums ${className ?? ''}`.trim()}
        style={{ minWidth }}
      >
        {currency ? '₹\u00a0' : null}
        {lite ? (
          liteText
        ) : (
          <NumberFlow
            value={displayValue}
            animated={animated && flip.animated}
            locales="en-IN"
            format={format}
            isolate
            transformTiming={{ duration: 520, easing: 'ease-out' }}
            spinTiming={{ duration: 520, easing: 'ease-out' }}
          />
        )}
        {suffix}
      </span>
    </>
  );
}
