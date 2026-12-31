'use client';

import { useFormStatus } from 'react-dom';

export function SubmitButton(props: React.ComponentProps<'button'>) {
  return <button {...props} type="submit" disabled={useFormStatus().pending} />;
}
