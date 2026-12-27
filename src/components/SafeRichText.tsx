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

const LINK_OR_BARE_URL_RE =
  /\[([^\]]{1,200})\]\((https?:\/\/(?:[^\s()]+|\([^\s()]*\))+)\)|(https?:\/\/[^\s<>"'`)\]]+)/g;

function trimTrailingPunctuation(rawUrl: string): { url: string; trailing: string } {
  let url = rawUrl;
  let trailing = '';
  while (/[.,;:!?]$/.test(url)) {
    trailing = url.slice(-1) + trailing;
    url = url.slice(0, -1);
  }
  return { url, trailing };
}

interface SafeRichTextProps {
  text: string;
  className?: string;
  linkClassName?: string;
  onOpenUrl?: (url: string) => void;
}

/**
 * Renders plain text with clickable citations for safe HTTP/HTTPS markdown or bare links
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
  const regex = new RegExp(LINK_OR_BARE_URL_RE.source, 'g');

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const isMarkdown = typeof match[1] === 'string' && typeof match[2] === 'string';
    const label = isMarkdown ? match[1] : match[3];
    const bareSplit = isMarkdown ? { url: match[2], trailing: '' } : trimTrailingPunctuation(match[3]);
    const safeUrl = sanitizeHref(bareSplit.url);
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
          {isMarkdown ? label : bareSplit.url}
        </a>
      );
      if (bareSplit.trailing) {
        parts.push(bareSplit.trailing);
      }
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
