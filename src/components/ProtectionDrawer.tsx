import React, { memo, useEffect, useRef } from 'react';
import { Eye, KeyRound, RotateCcw, Shield, X } from 'lucide-react';
import { CategoryFilter, PiiCategory, RedactionResult } from '../services/piiVault';

export const CATEGORY_LABELS: { key: PiiCategory; label: string }[] = [
  { key: 'SECRET', label: 'API keys & secrets' },
  { key: 'CARD', label: 'Cards & IBAN' },
  { key: 'ID', label: 'IDs (CCCD, Student, SSN)' },
  { key: 'DOB', label: 'Dates of birth' },
  { key: 'EMAIL', label: 'Emails' },
  { key: 'PHONE', label: 'Phones' },
  { key: 'IP', label: 'IP addresses' },
  { key: 'PERSON', label: 'Names' },
  { key: 'ORG', label: 'Organizations' },
  { key: 'ADDRESS', label: 'Addresses' },
];

interface ProtectionDrawerProps {
  categories: CategoryFilter;
  onToggleCategory: (key: PiiCategory) => void;
  smartContextGuard: boolean;
  onToggleSmartContextGuard: () => void;
  redaction: RedactionResult;
  ignoredValues: string[];
  onWhitelistValue: (val: string) => void;
  onRestoreWhitelisted: (val: string) => void;
  isLocalhost: boolean;
  onOpenDebugModal: () => void;
  onClose: () => void;
}

/**
 * Lean Protection Rules & RAM Vault Drawer:
 * Contains ONLY controls that directly serve the user's document privacy workflow
 * (category toggles, smart context guard, and live local vault inspection/whitelisting).
 * Zero developer plumbing or redundant model selectors.
 */
export const ProtectionDrawer: React.FC<ProtectionDrawerProps> = memo(
  ({
    categories,
    onToggleCategory,
    smartContextGuard,
    onToggleSmartContextGuard,
    redaction,
    ignoredValues,
    onWhitelistValue,
    onRestoreWhitelisted,
    isLocalhost,
    onOpenDebugModal,
    onClose,
  }) => {
    const asideRef = useRef<HTMLElement>(null);
    const closeBtnRef = useRef<HTMLButtonElement>(null);

    useEffect(() => {
      const prevFocused = document.activeElement as HTMLElement | null;
      closeBtnRef.current?.focus();

      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          onClose();
          return;
        }
        if (e.key === 'Tab' && asideRef.current) {
          const focusables = Array.from(
            asideRef.current.querySelectorAll<HTMLElement>(
              'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
            )
          );
          if (focusables.length === 0) return;
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (e.shiftKey && (document.activeElement === first || !asideRef.current.contains(document.activeElement))) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && (document.activeElement === last || !asideRef.current.contains(document.activeElement))) {
            e.preventDefault();
            first.focus();
          }
        }
      };
      window.addEventListener('keydown', onKeyDown);
      return () => {
        window.removeEventListener('keydown', onKeyDown);
        prevFocused?.focus?.();
      };
    }, [onClose]);

    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Protection rules and local vault"
        className="fixed inset-0 z-40 flex justify-end bg-[var(--n-overlay)]"
        onClick={onClose}
      >
        <aside
          ref={asideRef}
          className="flex h-full w-full max-w-md flex-col overscroll-contain border-l border-[var(--n-border)] bg-[var(--n-bg)]"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex h-12 shrink-0 items-center justify-between border-b border-[var(--n-border)] px-5">
            <div className="flex items-center gap-2">
              <Shield className="h-4 w-4 text-[var(--n-accent)]" />
              <h2 className="text-[14px] font-semibold text-[var(--n-text)]">
                Protection rules &amp; vault
              </h2>
            </div>
            <button
              ref={closeBtnRef}
              type="button"
              onClick={onClose}
              className="rounded-md p-1.5 text-[var(--n-muted)] transition hover:bg-[var(--n-hover)] hover:text-[var(--n-text)]"
              aria-label="Close protection rules"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 space-y-6 overflow-y-auto px-5 py-5 text-[13.5px]">
            {/* 1. Categories to protect */}
            <section className="space-y-3">
              <h3 className="text-[11.5px] font-semibold uppercase tracking-wider text-[var(--n-muted)]">
                Auto-redact categories
              </h3>
              <div className="flex flex-wrap gap-1.5">
                {CATEGORY_LABELS.map((cat) => {
                  const active = categories[cat.key];
                  return (
                    <button
                      type="button"
                      key={cat.key}
                      aria-pressed={active}
                      onClick={() => onToggleCategory(cat.key)}
                      className={`rounded-md border px-2.5 py-1 text-[12.5px] font-medium transition ${
                        active
                          ? 'border-[var(--n-accent-border)] bg-[var(--n-accent-soft)] text-[var(--n-accent)]'
                          : 'border-[var(--n-border)] bg-[var(--n-bg)] text-[var(--n-muted)] hover:bg-[var(--n-hover)]'
                      }`}
                    >
                      {active ? '✓ ' : '+ '}
                      {cat.label}
                    </button>
                  );
                })}
              </div>

              <label
                htmlFor="smart-context-guard"
                className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-[var(--n-border)] bg-[var(--n-surface)] px-3 py-2.5"
              >
                <div>
                  <div className="text-[13px] font-medium text-[var(--n-text)]">
                    Smart context filter
                  </div>
                  <div className="text-[11.5px] text-[var(--n-muted)]">
                    Keep lab/sample IPs &amp; dummy test cards intact while masking real secrets
                  </div>
                </div>
                <input
                  id="smart-context-guard"
                  type="checkbox"
                  checked={smartContextGuard}
                  onChange={onToggleSmartContextGuard}
                  className="h-4 w-4 shrink-0 accent-[var(--n-accent)]"
                />
              </label>
            </section>

            {/* 2. Live RAM Vault */}
            <section className="space-y-2.5 border-t border-[var(--n-border)] pt-5">
              <div className="flex items-center justify-between">
                <h3 className="text-[11.5px] font-semibold uppercase tracking-wider text-[var(--n-muted)]">
                  Hidden in local RAM
                </h3>
                <span className="font-mono text-[12px] tabular-nums text-[var(--n-accent)]">
                  {redaction.vault.length} item{redaction.vault.length === 1 ? '' : 's'} · {redaction.bytesShielded}B
                </span>
              </div>

              <div className="max-h-72 space-y-1 overflow-y-auto rounded-lg border border-[var(--n-border)] bg-[var(--n-surface)] p-2 font-mono text-[12px]">
                {redaction.vault.length === 0 ? (
                  <p className="p-2 font-sans text-[12.5px] text-[var(--n-muted)]">
                    No private items hidden in the current document.
                  </p>
                ) : (
                  redaction.vault.map((entry) => (
                    <div
                      key={entry.token}
                      className="flex items-center justify-between gap-2 rounded px-2 py-1.5 hover:bg-[var(--n-hover)]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium text-[var(--n-accent)]">{entry.token}</span>
                          {entry.source === 'nano' && (
                            <span className="rounded bg-[var(--n-bg)] px-1 text-[10px] font-sans text-[var(--n-muted)]">
                              Nano
                            </span>
                          )}
                        </div>
                        <div className="truncate text-[11.5px] text-[var(--n-muted)]">
                          {entry.original}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onWhitelistValue(entry.original)}
                        aria-label={`Keep ${entry.token} visible`}
                        title="Keep this item visible (do not redact)"
                        className="inline-flex min-h-[26px] shrink-0 items-center gap-1 rounded border border-[var(--n-border)] bg-[var(--n-bg)] px-2 py-0.5 font-sans text-[11px] font-medium text-[var(--n-text)] transition hover:border-[var(--n-accent)]"
                      >
                        <Eye className="h-3 w-3 text-[var(--n-accent)]" />
                        Keep
                      </button>
                    </div>
                  ))
                )}
              </div>

              {ignoredValues.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  <div className="text-[11.5px] text-[var(--n-muted)]">
                    Kept visible (click to redact again):
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {ignoredValues.map((val) => (
                      <button
                        key={val}
                        type="button"
                        onClick={() => onRestoreWhitelisted(val)}
                        className="inline-flex items-center gap-1 rounded border border-[var(--n-border)] bg-[var(--n-surface)] px-2 py-0.5 font-mono text-[11px] text-[var(--n-text)] transition hover:border-[var(--n-accent)]"
                      >
                        <span className="max-w-[160px] truncate">{val}</span>
                        <RotateCcw className="h-2.5 w-2.5 text-[var(--n-accent)]" />
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </section>

            {isLocalhost && (
              <section className="border-t border-[var(--n-border)] pt-4">
                <button
                  type="button"
                  onClick={onOpenDebugModal}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[var(--n-border)] bg-[var(--n-surface)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--n-muted)] transition hover:text-[var(--n-text)]"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  Localhost App Check debug token
                </button>
              </section>
            )}
          </div>
        </aside>
      </div>
    );
  }
);

ProtectionDrawer.displayName = 'ProtectionDrawer';
