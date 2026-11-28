import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, Download, RefreshCw } from 'lucide-react';

export interface ExportMenuOption {
  id: string;
  label: string;
  hint?: string;
  highlight?: boolean;
}

interface ExportMenuButtonProps {
  label: string;
  options: ExportMenuOption[];
  onSelect: (id: string) => void;
  disabled?: boolean;
  busy?: boolean;
  align?: 'left' | 'right';
  placement?: 'down' | 'up';
  size?: 'xs' | 'sm';
  variant?: 'ghost' | 'primary';
  onPrefetch?: () => void;
  title?: string;
}

export const ExportMenuButton: React.FC<ExportMenuButtonProps> = ({
  label,
  options,
  onSelect,
  disabled = false,
  busy = false,
  align = 'right',
  placement = 'down',
  size = 'sm',
  variant = 'ghost',
  onPrefetch,
  title,
}) => {
  const [open, setOpen] = useState(false);
  const [effectivePlacement, setEffectivePlacement] = useState<'down' | 'up'>(placement);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const toggleMenu = () => {
    setOpen((prev) => {
      const next = !prev;
      if (next && triggerRef.current && typeof window !== 'undefined') {
        // Auto-flip upward on narrow/low viewport positions so mobile never clips bottom items
        const rect = triggerRef.current.getBoundingClientRect();
        const spaceBelow = window.innerHeight - rect.bottom;
        const estimatedHeight = Math.min(320, options.length * 46 + 16);
        setEffectivePlacement(spaceBelow < estimatedHeight && rect.top > estimatedHeight ? 'up' : placement);
      }
      return next;
    });
  };

  useEffect(() => {
    if (!open) return;

    // Move focus to first menuitem per WAI-ARIA Menu Button pattern
    requestAnimationFrame(() => {
      const first = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]');
      first?.focus();
    });

    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
        return;
      }
      const items = menuRef.current
        ? Array.from(menuRef.current.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
        : [];
      if (items.length === 0) return;
      const curIdx = items.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        items[(curIdx + 1 + items.length) % items.length]?.focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        items[(curIdx - 1 + items.length) % items.length]?.focus();
      } else if (e.key === 'Home') {
        e.preventDefault();
        items[0]?.focus();
      } else if (e.key === 'End') {
        e.preventDefault();
        items[items.length - 1]?.focus();
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const btnClasses =
    variant === 'primary'
      ? 'inline-flex min-h-[30px] items-center gap-1.5 whitespace-nowrap rounded-md bg-[var(--n-accent)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--n-accent-fg)] transition hover:bg-[var(--n-accent-hover)] disabled:cursor-not-allowed disabled:opacity-45'
      : size === 'xs'
        ? 'inline-flex min-h-[28px] items-center gap-1 whitespace-nowrap rounded-md border border-[var(--n-border)] bg-[var(--n-surface)] px-2 py-1 text-[11.5px] font-medium text-[var(--n-text)] transition hover:bg-[var(--n-hover)] disabled:cursor-not-allowed disabled:opacity-40'
        : 'inline-flex min-h-[30px] items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-[13px] font-medium text-[var(--n-muted)] transition hover:bg-[var(--n-hover)] hover:text-[var(--n-text)] disabled:cursor-not-allowed disabled:opacity-45';

  return (
    <div ref={rootRef} className="relative inline-block">
      <button
        ref={triggerRef}
        type="button"
        onClick={toggleMenu}
        onPointerEnter={onPrefetch}
        onFocus={onPrefetch}
        onKeyDown={(e) => {
          if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            toggleMenu();
          }
        }}
        disabled={disabled || busy}
        title={title}
        aria-haspopup="menu"
        aria-expanded={open}
        className={btnClasses}
      >
        {busy ? (
          <RefreshCw className={size === 'xs' ? 'h-3 w-3 animate-spin' : 'h-3.5 w-3.5 animate-spin'} />
        ) : (
          <Download className={size === 'xs' ? 'h-3 w-3' : 'h-3.5 w-3.5'} />
        )}
        <span>{busy ? 'Exporting…' : label}</span>
        <ChevronDown className="h-3 w-3 opacity-75" />
      </button>

      {open && (
        <div
          ref={menuRef}
          role="menu"
          className={`absolute z-30 max-h-[70vh] w-64 overflow-y-auto rounded-lg border border-[var(--n-border)] bg-[var(--n-bg)] p-1 shadow-lg ${
            effectivePlacement === 'up' ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
          } ${align === 'right' ? 'right-0' : 'left-0'}`}
        >
          {options.map((opt) => (
            <button
              key={opt.id}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                triggerRef.current?.focus();
                onSelect(opt.id);
              }}
              className={`flex w-full flex-col items-start rounded-md px-2.5 py-1.5 text-left transition hover:bg-[var(--n-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--n-accent)] ${
                opt.highlight ? 'bg-[var(--n-accent-soft)]' : ''
              }`}
            >
              <span
                className={`text-[12.5px] font-medium ${
                  opt.highlight ? 'text-[var(--n-accent)]' : 'text-[var(--n-text)]'
                }`}
              >
                {opt.label}
              </span>
              {opt.hint && <span className="text-[11px] text-[var(--n-muted)]">{opt.hint}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
