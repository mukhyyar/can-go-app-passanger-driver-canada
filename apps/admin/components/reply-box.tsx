'use client';

import { useState } from 'react';

/** Message field. Enter sends, Shift+Enter starts a new line. */
export function ReplyBox({
  placeholder,
  onSend,
}: {
  placeholder: string;
  /** Resolves to false when the message was not sent; the text is kept then. */
  onSend: (body: string) => Promise<boolean>;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);

  async function send() {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    if (await onSend(body)) setText('');
    setBusy(false);
  }

  return (
    <form
      className="reply-box"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <textarea
        className="field"
        rows={2}
        maxLength={2000}
        placeholder={placeholder}
        aria-label={placeholder}
        value={text}
        readOnly={busy}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void send();
          }
        }}
      />
      <button type="submit" className="btn" disabled={busy || !text.trim()}>
        {busy ? 'Sending…' : 'Send'}
      </button>
    </form>
  );
}
