import { useEffect, useRef, useState } from 'react';
import NumberFlow from '@number-flow/react';

type FlipNumberOptions = {
  ready?: boolean;
  introFromZero?: boolean;
  replayKey?: number | string;
  animated?: boolean;
};

export function useFlipNumberValue(
  value: number,
  { ready = true, introFromZero = true, replayKey = 0 }: FlipNumberOptions = {}
): number {
  const [shown, setShown] = useState(() => (introFromZero ? 0 : value));
  const introPendingRef = useRef(introFromZero);
  const valueRef = useRef(value);
  valueRef.current = value;

  useEffect(() => {
    if (!introFromZero) {
      introPendingRef.current = false;
      setShown(valueRef.current);
      return;
    }

    introPendingRef.current = true;
    setShown(0);
    if (!ready) return;

    const timer = window.setTimeout(() => {
      introPendingRef.current = false;
      setShown(valueRef.current);
    }, 40);

    return () => {
      window.clearTimeout(timer);
    };
  }, [introFromZero, ready, replayKey]);

  useEffect(() => {
    if (!ready || introPendingRef.current) return;
    setShown(value);
  }, [ready, value]);

  return shown;
}

type FlipNumberProps = FlipNumberOptions & {
  value: number;
  currency?: boolean;
  fractionDigits?: number;
  suffix?: string;
  className?: string;
};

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
  const shown = useFlipNumberValue(value, { ready, introFromZero, replayKey });
  const digits = fractionDigits ?? (currency ? 2 : undefined);
  const label = `${currency ? '₹ ' : ''}${
    digits === 0 ? Math.round(value) : value
  }${suffix ?? ''}`;

  return (
    <>
      <span className="sr-only">{ready ? label : '\u00a0'}</span>
      <span aria-hidden="true" className={className}>
        {currency ? '₹\u00a0' : null}
        <NumberFlow
          value={digits === 0 ? Math.round(shown) : shown}
          animated={animated}
          locales="en-IN"
          format={
            currency || digits != null
              ? {
                  minimumFractionDigits: digits ?? 0,
                  maximumFractionDigits: digits ?? 2,
                }
              : undefined
          }
        />
        {suffix}
      </span>
    </>
  );
}
