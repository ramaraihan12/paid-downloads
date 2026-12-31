'use client';

import { useEffect, useRef, useState } from 'react';

// A redirect back to the same page builds it anew: the focus is gone and everything open is closed.
// These two live as long as the document does, which is long enough to put the visitor back.
let seen: number | undefined;
const opened = new Set<string>();

/** The newest result. Takes the focus when it changes, which also has it read out. */
export function Latest({ id, children }: { id: number; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (seen !== undefined && seen !== id) ref.current?.focus();
    seen = id;
  }, [id]);
  return (
    <div ref={ref} role="status" tabIndex={-1}>
      {children}
    </div>
  );
}

export function Details({ id, children }: { id: string; children: React.ReactNode }) {
  const [open] = useState(() => opened.has(id));
  return (
    <details
      open={open}
      onToggle={({ currentTarget }) => opened[currentTarget.open ? 'add' : 'delete'](id)}
    >
      {children}
    </details>
  );
}
