import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { VaultEntry } from '../services/piiVault';

const TOKEN_REGEX = /(\[[A-Z][A-Z0-9]*_\d+\])/g;
const EXACT_TOKEN_REGEX = /^\[[A-Z][A-Z0-9]*_\d+\]$/;

/**
 * Calm Notion-style inline pill colors (subtle pastel in Light mode, muted tint in Dark mode).
 */
function tokenStyle(token: string): string {
  if (token.startsWith('[SECRET_'))
    return 'bg-[#FBE4E4] text-[#9B2C2C] dark:bg-[#3A2222] dark:text-[#FCA5A5]';
  if (token.startsWith('[CARD_'))
    return 'bg-[#FAEBDD] text-[#9A4D0B] dark:bg-[#38291A] dark:text-[#FCD34D]';
  if (token.startsWith('[ID_'))
    return 'bg-[#FBF3DB] text-[#8A5A00] dark:bg-[#352C18] dark:text-[#FDE68A]';
  if (token.startsWith('[DOB_'))
    return 'bg-[#F3E8FF] text-[#6B21A8] dark:bg-[#2E1F3D] dark:text-[#D8B4FE]';
  if (token.startsWith('[EMAIL_'))
    return 'bg-[#DDEBF1] text-[#1D5B79] dark:bg-[#1B2F3A] dark:text-[#7DD3FC]';
  if (token.startsWith('[PHONE_'))
    return 'bg-[#EAE4F2] text-[#5B3B8C] dark:bg-[#2C2338] dark:text-[#C4B5FD]';
  if (token.startsWith('[IP_'))
    return 'bg-[#E1F2F0] text-[#0F685B] dark:bg-[#19322E] dark:text-[#6EE7B7]';
  if (token.startsWith('[ORG_') || token.startsWith('[ADDRESS_') || token.startsWith('[LOCATION_'))
    return 'bg-[#E8ECF5] text-[#2F4578] dark:bg-[#1F293D] dark:text-[#93C5FD]';
  return 'bg-[#DDEDEA] text-[#0B5D51] dark:bg-[#1A332D] dark:text-[#6EE7B7]';
}

function sourceLabel(source: VaultEntry['source']): string {
  if (source === 'nano') return 'Nano';
  if (source === 'manual') return 'manual';
  return 'regex';
}

interface TokenChipProps {
  token: string;
  vaultLookup?: Record<string, VaultEntry>;
  isHistorical?: boolean;
}

const InteractiveTokenChip: React.FC<TokenChipProps> = memo(
  ({ token, vaultLookup, isHistorical }) => {
    const [peek, setPeek] = useState(false);
    const buttonRef = useRef<HTMLButtonElement>(null);

    useEffect(() => {
      if (!peek) return;
      const onPointerDown = (e: PointerEvent) => {
        if (buttonRef.current && !buttonRef.current.contains(e.target as Node)) {
          setPeek(false);
        }
      };
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          setPeek(false);
        }
      };
      document.addEventListener('pointerdown', onPointerDown);
      document.addEventListener('keydown', onKeyDown);
      return () => {
        document.removeEventListener('pointerdown', onPointerDown);
        document.removeEventListener('keydown', onKeyDown);
      };
    }, [peek]);

    if (isHistorical) {
      return (
        <span
          translate="no"
          title="Anonymized placeholder from saved cloud snapshot (original value was never persisted)"
          className={`mx-0.5 inline-flex items-baseline gap-1 rounded px-1.5 py-0.5 font-mono text-[12px] font-medium ${tokenStyle(token)}`}
        >
          <span>{token}</span>
        </span>
      );
    }

    const entry = vaultLookup?.[token];

    if (!entry) {
      return (
        <span
          translate="no"
          title={`Token ${token} is not in your local vault (hallucinated or stale placeholder)`}
          className="mx-0.5 inline-flex items-baseline gap-1 rounded border border-dashed border-[var(--n-border-strong)] bg-[var(--n-surface)] px-1.5 py-0.5 font-mono text-[12px] font-medium text-[var(--n-muted)]"
        >
          <span>{token}</span>
          <span className="font-sans text-[10px] font-normal">unknown token</span>
        </span>
      );
    }

    return (
      <button
        ref={buttonRef}
        type="button"
        translate="no"
        aria-expanded={peek}
        onClick={() => setPeek((v) => !v)}
        title={
          peek
            ? `Click to hide again (detected by ${sourceLabel(entry.source)})`
            : `Click to peek original value locally (detected by ${sourceLabel(entry.source)})`
        }
        className={`mx-0.5 inline-flex items-baseline gap-1 rounded px-1.5 py-0.5 font-mono text-[12px] font-medium transition ${
          peek
            ? 'bg-[var(--n-warn-soft)] text-[var(--n-warn)] ring-1 ring-[var(--n-warn-border)]'
            : `${tokenStyle(token)} hover:opacity-85`
        }`}
      >
        <span>{peek ? entry.original : token}</span>
        <span className="font-sans text-[9.5px] font-medium opacity-90">
          {sourceLabel(entry.source)}
        </span>
      </button>
    );
  }
);

InteractiveTokenChip.displayName = 'InteractiveTokenChip';

function renderInline(
  text: string,
  vaultLookup?: Record<string, VaultEntry>,
  isHistorical?: boolean
): React.ReactNode[] {
  const parts = text.split(
    /(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`]+`|\[[A-Z][A-Z0-9]*_\d+\])/g
  );
  return parts.map((part, idx) => {
    if (!part) return null;
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-[var(--n-text)]">
          {renderInline(part.slice(2, -2), vaultLookup, isHistorical)}
        </strong>
      );
    }
    if (part.startsWith('*') && part.endsWith('*') && !part.startsWith('**') && part.length > 2) {
      return (
        <em key={idx} className="italic text-[var(--n-muted)]">
          {renderInline(part.slice(1, -1), vaultLookup, isHistorical)}
        </em>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={idx}
          className="rounded bg-[var(--n-surface)] px-1.5 py-0.5 font-mono text-[12.5px] text-[var(--n-danger)]"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (EXACT_TOKEN_REGEX.test(part)) {
      return (
        <InteractiveTokenChip
          key={idx}
          token={part}
          vaultLookup={vaultLookup}
          isHistorical={isHistorical}
        />
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export const HighlightedRedactedText = memo(
  ({
    text,
    vaultLookup,
    inline = false,
  }: {
    text: string;
    vaultLookup?: Record<string, VaultEntry>;
    inline?: boolean;
  }) => {
    const parts = useMemo(() => text.split(TOKEN_REGEX), [text]);
    const Wrapper = inline ? 'span' : 'div';
    return (
      <Wrapper className={inline ? 'break-words' : 'whitespace-pre-wrap break-words'}>
        {parts.map((part, idx) => {
          if (EXACT_TOKEN_REGEX.test(part)) {
            return <InteractiveTokenChip key={idx} token={part} vaultLookup={vaultLookup} />;
          }
          return <React.Fragment key={idx}>{part}</React.Fragment>;
        })}
      </Wrapper>
    );
  }
);

HighlightedRedactedText.displayName = 'HighlightedRedactedText';

type MdBlock =
  | { type: 'code'; lang: string; content: string }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'line'; raw: string };

function parseMarkdownBlocks(markdown: string): MdBlock[] {
  const lines = markdown.split('\n');
  const blocks: MdBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i].trim();

    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      blocks.push({ type: 'code', lang, content: codeLines.join('\n') });
      i += 1;
      continue;
    }

    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
    ) {
      const splitRow = (row: string) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());

      const headers = splitRow(lines[i]);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim().includes('|')) {
        rows.push(splitRow(lines[i]));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    blocks.push({ type: 'line', raw: lines[i] });
    i += 1;
  }

  return blocks;
}

const CopyableCodeBlock: React.FC<{ lang: string; content: string }> = memo(({ lang, content }) => {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  }

  return (
    <div className="overflow-x-auto rounded-md border border-[var(--n-border)] bg-[var(--n-code-bg)]">
      <div className="flex items-center justify-between border-b border-[var(--n-border)] px-3 py-1.5">
        <span className="font-mono text-[11px] text-[var(--n-muted)]">{lang || 'code'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-[var(--n-muted)] transition hover:bg-[var(--n-hover)] hover:text-[var(--n-text)]"
        >
          {copied ? (
            <Check className="h-3 w-3 text-[var(--n-accent)]" />
          ) : (
            <Copy className="h-3 w-3" />
          )}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="p-3.5 font-mono text-[12.5px] leading-relaxed text-[var(--n-text)]">
        <code>{content}</code>
      </pre>
    </div>
  );
});

CopyableCodeBlock.displayName = 'CopyableCodeBlock';

export const RichOutput = memo(
  ({
    markdown,
    vaultLookup,
    isHistorical,
  }: {
    markdown: string;
    vaultLookup?: Record<string, VaultEntry>;
    isHistorical?: boolean;
  }) => {
    const blocks = useMemo(() => parseMarkdownBlocks(markdown), [markdown]);

    return (
      <div className="space-y-2.5 text-[15px] leading-[1.65] text-[var(--n-text)]">
        {blocks.map((block, i) => {
          if (block.type === 'code') {
            return <CopyableCodeBlock key={i} lang={block.lang} content={block.content} />;
          }

          if (block.type === 'table') {
            return (
              <div
                key={i}
                className="overflow-x-auto rounded-md border border-[var(--n-border)] bg-[var(--n-bg)]"
              >
                <table className="w-full border-collapse text-left text-[13.5px]">
                  <thead>
                    <tr className="border-b border-[var(--n-border)] bg-[var(--n-surface)] text-[var(--n-text)]">
                      {block.headers.map((h, hi) => (
                        <th key={hi} className="px-3 py-2 font-semibold">
                          {renderInline(h, vaultLookup, isHistorical)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--n-border)]">
                    {block.rows.map((row, ri) => (
                      <tr key={ri} className="hover:bg-[var(--n-surface)]">
                        {row.map((cell, ci) => (
                          <td key={ci} className="px-3 py-2 text-[var(--n-text)]">
                            {renderInline(cell, vaultLookup, isHistorical)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          }

          const line = block.raw.trim();
          if (!line) return <div key={i} className="h-1" />;

          if (line.startsWith('### ')) {
            return (
              <h5 key={i} className="pt-3 text-[16px] font-semibold tracking-tight text-[var(--n-text)]">
                {renderInline(line.slice(4), vaultLookup, isHistorical)}
              </h5>
            );
          }
          if (line.startsWith('## ')) {
            return (
              <h4 key={i} className="pt-3 text-[18px] font-semibold tracking-tight text-[var(--n-text)]">
                {renderInline(line.slice(3), vaultLookup, isHistorical)}
              </h4>
            );
          }
          if (line.startsWith('# ')) {
            return (
              <h3 key={i} className="pt-3 text-[20px] font-bold tracking-tight text-[var(--n-text)]">
                {renderInline(line.slice(2), vaultLookup, isHistorical)}
              </h3>
            );
          }
          if (line.startsWith('> ')) {
            return (
              <blockquote
                key={i}
                className="border-l-[3px] border-[var(--n-border-strong)] pl-3.5 text-[var(--n-muted)]"
              >
                {renderInline(line.slice(2), vaultLookup, isHistorical)}
              </blockquote>
            );
          }
          if (/^[-*•]\s+/.test(line)) {
            return (
              <div key={i} className="flex gap-2.5 pl-1">
                <span className="mt-2.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--n-muted)]" />
                <div className="flex-1">
                  {renderInline(line.replace(/^[-*•]\s+/, ''), vaultLookup, isHistorical)}
                </div>
              </div>
            );
          }
          const numMatch = line.match(/^(\d+)\.\s+(.*)$/);
          if (numMatch) {
            return (
              <div key={i} className="flex gap-2.5 pl-1">
                <span className="font-mono text-[13px] font-medium text-[var(--n-muted)]">
                  {numMatch[1]}.
                </span>
                <div className="flex-1">{renderInline(numMatch[2], vaultLookup, isHistorical)}</div>
              </div>
            );
          }
          return <p key={i}>{renderInline(line, vaultLookup, isHistorical)}</p>;
        })}
      </div>
    );
  }
);

RichOutput.displayName = 'RichOutput';
