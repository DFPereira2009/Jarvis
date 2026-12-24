import React from 'react';

function sanitizeHref(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

const MARKDOWN_LINK_RE = /\[([^\]]{1,200})\]\((https?:\/\/[^\s)]+)\)/g;

interface SafeRichTextProps {
  text: string;
  className?: string;
  linkClassName?: string;
  onOpenUrl?: (url: string) => void;
}

/**
 * Renders plain text with clickable citations for safe HTTP/HTTPS markdown links
 * without using dangerouslySetInnerHTML.
 */
export function SafeRichText({
  text,
  className = 'whitespace-pre-wrap',
  linkClassName = 'text-sky-600 underline decoration-sky-400/50 underline-offset-2 hover:text-sky-500 dark:text-sky-300 dark:hover:text-sky-200',
  onOpenUrl,
}: SafeRichTextProps) {
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  const regex = new RegExp(MARKDOWN_LINK_RE.source, 'g');

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const label = match[1];
    const safeUrl = sanitizeHref(match[2]);
    if (safeUrl) {
      parts.push(
        <a
          key={`${match.index}-${safeUrl}`}
          href={safeUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={
            onOpenUrl
              ? (e) => {
                  if (!e.metaKey && !e.ctrlKey && !e.shiftKey) {
                    e.preventDefault();
                    onOpenUrl(safeUrl);
                  }
                }
              : undefined
          }
          className={linkClassName}
        >
          {label}
        </a>
      );
    } else {
      parts.push(match[0]);
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }

  return <p className={className}>{parts}</p>;
}
