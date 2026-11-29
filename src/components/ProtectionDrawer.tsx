import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Eye, KeyRound, Plus, RotateCcw, Search, Shield, X } from 'lucide-react';
import { CategoryFilter, PiiCategory, RedactionResult } from '../services/piiVault';
import type { MaskStyle, RedactionProfile } from '../services/sensitivityEngine';
import type { NanoAvailability } from '../services/hybridHelpers';

const PROFILE_OPTIONS: { id: RedactionProfile; label: string; desc: string }[] = [
  { id: 'standard', label: 'Standard', desc: 'Best for AI — hides PII, keeps dates & totals' },
  { id: 'strict', label: 'Strict share', desc: 'Public release — hides all PII, salaries & deals' },
  { id: 'dev_logs', label: 'Dev logs', desc: 'Debug mode — hides keys, tokens, emails & public IPs' },
];

export const CATEGORY_LABELS: { key: PiiCategory; label: string }[] = [
  { key: 'SECRET', label: 'API keys & secrets' },
  { key: 'CARD', label: 'Cards & IBAN' },
  { key: 'ID', label: 'IDs (CCCD, Student, Bank, BHYT)' },
  { key: 'DOB', label: 'Dates of birth' },
  { key: 'EMAIL', label: 'Emails' },
  { key: 'PHONE', label: 'Phones' },
  { key: 'IP', label: 'IP addresses' },
  { key: 'PERSON', label: 'Names' },
  { key: 'ORG', label: 'Organizations' },
  { key: 'ADDRESS', label: 'Addresses' },
];

interface ProtectionDrawerProps {
  redactionProfile: RedactionProfile;
  onSelectProfile: (profile: RedactionProfile) => void;
  maskStyle: MaskStyle;
  onSelectMaskStyle: (style: MaskStyle) => void;
  categories: CategoryFilter;
  onToggleCategory: (key: PiiCategory) => void;
  smartContextGuard: boolean;
  onToggleSmartContextGuard: () => void;
  customTerms: string[];
  onAddCustomTerm: (term: string) => void;
  onRemoveCustomTerm: (term: string) => void;
  redaction: RedactionResult;
  ignoredValues: string[];
  onWhitelistValue: (val: string) => void;
  onRestoreWhitelisted: (val: string) => void;
  nanoStatus: NanoAvailability;
  isLocalhost: boolean;
  onOpenDebugModal: () => void;
  onClose: () => void;
}

/**
 * Lean Protection Rules & RAM Vault Drawer:
 * Category toggles, smart context filter, quick session-only custom word hiding,
 * and searchable local RAM vault inspection/whitelisting.
 */
export const ProtectionDrawer: React.FC<ProtectionDrawerProps> = memo(
  ({
    redactionProfile,
    onSelectProfile,
    maskStyle,
    onSelectMaskStyle,
    categories,
    onToggleCategory,
    smartContextGuard,
    onToggleSmartContextGuard,
    customTerms,
    onAddCustomTerm,
    onRemoveCustomTerm,
    redaction,
    ignoredValues,
    onWhitelistValue,
    onRestoreWhitelisted,
    nanoStatus,
    isLocalhost,
    onOpenDebugModal,
    onClose,
  }) => {
    const asideRef = useRef<HTMLElement>(null);
    const closeBtnRef = useRef<HTMLButtonElement>(null);
    const [customInput, setCustomInput] = useState('');
    const [vaultSearch, setVaultSearch] = useState('');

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

    const filteredVault = useMemo(() => {
      const q = vaultSearch.trim().toLowerCase();
      if (!q) return redaction.vault;
      return redaction.vault.filter(
        (entry) =>
          entry.original.toLowerCase().includes(q) ||
          entry.token.toLowerCase().includes(q) ||
          entry.category.toLowerCase().includes(q)
      );
    }, [redaction.vault, vaultSearch]);

    function handleCustomSubmit(e: React.FormEvent) {
      e.preventDefault();
      const trimmed = customInput.trim();
      if (trimmed.length < 2) return;
      onAddCustomTerm(trimmed);
      setCustomInput('');
    }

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
            {/* 0. Smart Protection Profile & Mask Style */}
            <section className="space-y-3">
              <h3 className="text-[11.5px] font-semibold uppercase tracking-wider text-[var(--n-muted)]">
                Protection profile
              </h3>
              <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="Protection profile">
                {PROFILE_OPTIONS.map((p) => {
                  const active = redactionProfile === p.id;
                  return (
                    <button
                      type="button"
                      key={p.id}
                      aria-pressed={active}
                      onClick={() => onSelectProfile(p.id)}
                      title={p.desc}
                      className={`rounded-md border px-2 py-1.5 text-center text-[12px] font-medium transition ${
                        active
                          ? 'border-[var(--n-accent-border)] bg-[var(--n-accent-soft)] text-[var(--n-accent)]'
                          : 'border-[var(--n-border)] bg-[var(--n-surface)] text-[var(--n-muted)] hover:bg-[var(--n-hover)] hover:text-[var(--n-text)]'
                      }`}
                    >
                      {p.label}
                    </button>
                  );
                })}
              </div>
              <p className="text-[11.5px] text-[var(--n-muted)]">
                {PROFILE_OPTIONS.find((p) => p.id === redactionProfile)?.desc}
              </p>

              <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--n-border)] bg-[var(--n-surface)] px-3 py-2">
                <span className="text-[12.5px] font-medium text-[var(--n-text)]">Output mask style</span>
                <div role="group" aria-label="Output mask style" className="inline-flex rounded-md border border-[var(--n-border)] bg-[var(--n-bg)] p-0.5">
                  <button
                    type="button"
                    aria-pressed={maskStyle === 'token'}
                    onClick={() => onSelectMaskStyle('token')}
                    className={`rounded px-2 py-0.5 font-mono text-[11px] font-medium transition ${
                      maskStyle === 'token'
                        ? 'bg-[var(--n-accent-soft)] text-[var(--n-accent)]'
                        : 'text-[var(--n-muted)] hover:text-[var(--n-text)]'
                    }`}
                  >
                    [TOKEN_1]
                  </button>
                  <button
                    type="button"
                    aria-pressed={maskStyle === 'blackout'}
                    onClick={() => onSelectMaskStyle('blackout')}
                    className={`rounded px-2 py-0.5 font-mono text-[11px] font-medium transition ${
                      maskStyle === 'blackout'
                        ? 'bg-[var(--n-accent-soft)] text-[var(--n-accent)]'
                        : 'text-[var(--n-muted)] hover:text-[var(--n-text)]'
                    }`}
                  >
                    ██████
                  </button>
                </div>
              </div>
            </section>

            {/* 1. Categories to protect */}
            <section className="space-y-3 border-t border-[var(--n-border)] pt-5">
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
                      className={`rounded-md border px-2.5 py-1 text-[12.5px] font-medium transition ${active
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

              {/* Lean 1-line custom word / codename redactor */}
              <form onSubmit={handleCustomSubmit} className="flex items-center gap-1.5 pt-1">
                <input
                  id="custom-hide-term"
                  name="customHideTerm"
                  type="text"
                  value={customInput}
                  onChange={(e) => setCustomInput(e.target.value)}
                  placeholder="Hide custom word (e.g. project codename, class ID)…"
                  aria-label="Hide custom word or phrase"
                  className="min-w-0 flex-1 rounded-md border border-[var(--n-border)] bg-[var(--n-surface)] px-2.5 py-1.5 text-[12.5px] text-[var(--n-text)] placeholder:text-[var(--n-muted)] focus:border-[var(--n-accent)] focus:bg-[var(--n-bg)] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={customInput.trim().length < 2}
                  className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-md bg-[var(--n-accent)] px-2.5 py-1 text-[12px] font-medium text-[var(--n-accent-fg)] transition hover:bg-[var(--n-accent-hover)] disabled:opacity-40"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Hide
                </button>
              </form>

              {customTerms.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {customTerms.map((term) => (
                    <span
                      key={term}
                      className="inline-flex items-center gap-1 rounded border border-[var(--n-accent-border)] bg-[var(--n-accent-soft)] px-2 py-0.5 font-mono text-[11px] text-[var(--n-accent)]"
                    >
                      <span className="max-w-[180px] truncate">{term}</span>
                      <button
                        type="button"
                        onClick={() => onRemoveCustomTerm(term)}
                        aria-label={`Remove custom term ${term}`}
                        className="rounded p-0.5 hover:bg-[var(--n-bg)]"
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </section>

            {/* 2. Live Searchable RAM Vault */}
            <section className="space-y-2.5 border-t border-[var(--n-border)] pt-5">
              <div className="flex items-center justify-between">
                <h3 className="text-[11.5px] font-semibold uppercase tracking-wider text-[var(--n-muted)]">
                  Hidden in local RAM
                </h3>
                <span className="font-mono text-[12px] tabular-nums text-[var(--n-accent)]">
                  {redaction.vault.length} item{redaction.vault.length === 1 ? '' : 's'} · {redaction.bytesShielded}B
                </span>
              </div>

              {redaction.breakdown.length > 1 && (
                <div className="flex flex-wrap gap-1 font-mono text-[10.5px] text-[var(--n-muted)]">
                  {redaction.breakdown.map((b) => (
                    <span
                      key={b.category}
                      className="rounded border border-[var(--n-border)] bg-[var(--n-surface)] px-1.5 py-0.5 tabular-nums"
                    >
                      {b.category}: {b.count}
                    </span>
                  ))}
                </div>
              )}

              {redaction.vault.length > 6 && (
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--n-muted)]" />
                  <input
                    id="vault-search"
                    name="vaultSearch"
                    type="search"
                    value={vaultSearch}
                    onChange={(e) => setVaultSearch(e.target.value)}
                    placeholder="Filter hidden items by name, ID, or token…"
                    aria-label="Filter hidden vault items"
                    className="w-full rounded-md border border-[var(--n-border)] bg-[var(--n-surface)] py-1.5 pl-8 pr-2.5 text-[12px] text-[var(--n-text)] placeholder:text-[var(--n-muted)] focus:border-[var(--n-accent)] focus:bg-[var(--n-bg)] focus:outline-none"
                  />
                </div>
              )}

              <div className="max-h-72 space-y-1 overflow-y-auto rounded-lg border border-[var(--n-border)] bg-[var(--n-surface)] p-2 font-mono text-[12px]">
                {filteredVault.length === 0 ? (
                  <p className="p-2 font-sans text-[12.5px] text-[var(--n-muted)]">
                    {redaction.vault.length === 0
                      ? 'No private items hidden in the current document.'
                      : `No hidden items match "${vaultSearch.trim()}".`}
                  </p>
                ) : (
                  filteredVault.map((entry) => (
                    <div
                      key={entry.token}
                      className="flex items-center justify-between gap-2 rounded px-2 py-1.5 hover:bg-[var(--n-hover)]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium text-[var(--n-accent)]">{entry.token}</span>
                          {entry.source !== 'regex' && (
                            <span className="rounded bg-[var(--n-bg)] px-1 text-[10px] font-sans text-[var(--n-muted)]">
                              {entry.source === 'nano' ? 'Nano' : 'Custom'}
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

            <section className="border-t border-[var(--n-border)] pt-4">
              <div className="rounded-md border border-[var(--n-border)] bg-[var(--n-surface)] px-3 py-2 text-[11.5px] text-[var(--n-muted)]">
                <div className="font-medium text-[var(--n-text)]">
                  {nanoStatus === 'available'
                    ? 'Engine: Local Context Guard + Chrome Gemini Nano'
                    : nanoStatus === 'downloading'
                      ? 'Engine: Local Context Guard (Gemini Nano downloading…)'
                      : 'Engine: Deterministic Local Context Guard (Tier 0 / 1 / 1.5)'}
                </div>
                <div className="mt-0.5 text-[11px]">
                  {nanoStatus === 'available'
                    ? 'On-device semantic discovery is active for free-form names, organizations & addresses.'
                    : 'Chrome Built-in Gemini Nano is unavailable in this browser. Deterministic VI+EN rules, schema-aware tables & manual cover boxes remain 100% local.'}
                </div>
              </div>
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
