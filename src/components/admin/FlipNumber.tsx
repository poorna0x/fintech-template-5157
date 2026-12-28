import { useEffect, useMemo, useRef, useState } from 'react';
import NumberFlow from '@number-flow/react';

type FlipNumberOptions = {
  ready?: boolean;
  introFromZero?: boolean;
  replayKey?: number | string;
  animated?: boolean;
};

const INTRO_HOLD_MS = 120;

export function useFlipNumberValue(
  value: number,
  { ready = true, introFromZero = true, replayKey = 0 }: FlipNumberOptions = {}
): { shown: number; animated: boolean } {
  const [shown, setShown] = useState(() => (introFromZero ? 0 : value));
  const [animated, setAnimated] = useState(true);
  const introPendingRef = useRef(introFromZero);
  const firstReplayRef = useRef(true);
  const valueRef = useRef(value);
  valueRef.current = value;

  useEffect(() => {
    if (!introFromZero) {
      introPendingRef.current = false;
      setAnimated(true);
      setShown(valueRef.current);
      return;
    }

    const firstReplay = firstReplayRef.current;
    firstReplayRef.current = false;
    introPendingRef.current = true;
    if (!firstReplay) setAnimated(false);
    setShown(0);
    if (!ready) return;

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
  const flip = useFlipNumberValue(value, { ready, introFromZero, replayKey });
  const digits = fractionDigits ?? (currency ? 0 : undefined);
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

  return (
    <>
      <span className="sr-only">{ready ? label : '\u00a0'}</span>
      <span
        aria-hidden="true"
        className={`inline-block tabular-nums ${className ?? ''}`.trim()}
        style={{ minWidth }}
      >
        {currency ? '₹\u00a0' : null}
        <NumberFlow
          value={displayValue}
          animated={animated && flip.animated}
          locales="en-IN"
          format={format}
          willChange
        />
        {suffix}
      </span>
    </>
  );
}
