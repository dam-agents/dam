import { useCallback, useState } from "react";

export function useToggleSet<T>(initial?: () => Iterable<T>): {
  selected: ReadonlySet<T>;
  toggle: (value: T) => void;
} {
  const [selected, setSelected] = useState<ReadonlySet<T>>(
    () => new Set(initial?.()),
  );

  const toggle = useCallback((value: T) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(value)) next.delete(value);
      else next.add(value);
      return next;
    });
  }, []);

  return { selected, toggle };
}
