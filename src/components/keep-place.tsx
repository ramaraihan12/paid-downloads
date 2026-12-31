'use client';

import { useEffect, useRef, useState } from 'react';

// A redirect back to the same page builds it anew: the focus is gone and everything open is closed.
// These two live as long as the document does, which is long enough to put the visitor back.
let sent = false;
const opened = new Set<string>();

export function MessageForm(props: React.ComponentProps<'form'>) {
  return (
    <form
      {...props}
      onSubmit={() => {
        sent = true;
      }}
    />
  );
}

/**
 * The newest result. Takes the focus after a message was sent from this page, which also has it read
 * out. Any other visit leaves the focus alone, because there may be a refund to answer first.
 */
export function Latest({ id, children }: { id: number; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (sent) ref.current?.focus();
    sent = false;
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
