'use client';

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ErpMaterial, ErpSite, ErpSupplier, ErpWarehouse } from '@/lib/erp/types';
import {
  fmtMaterialPackagingBadge,
  fmtUnitBg,
  fmtUnitPricePerUom,
} from '@/lib/erp/unitFormat';

export interface ErpComboboxOption {
  value: string;
  label: string;
  code?: string;
  subtitle?: string;
  badge?: string;
  badgeTone?: 'blue' | 'green' | 'amber' | 'slate';
  priceTag?: string;
  searchKeywords?: string;
  disabled?: boolean;
}

export interface ErpSyntheticChangeEvent {
  target: { value: string };
  currentTarget: { value: string };
  preventDefault: () => void;
  stopPropagation: () => void;
}

export interface ErpComboboxProps {
  value?: string | number;
  onChange?: (e: ErpSyntheticChangeEvent) => void;
  onValueChange?: (val: string) => void;
  options?: ErpComboboxOption[];
  children?: React.ReactNode;
  placeholder?: string;
  searchPlaceholder?: string;
  searchable?: boolean;
  clearable?: boolean;
  clearValue?: string;
  disabled?: boolean;
  className?: string;
  style?: React.CSSProperties;
  size?: 'sm' | 'md' | 'lg';
  variant?: 'default' | 'topbar' | 'proto';
  popoverMinWidth?: number;
  title?: string;
  'aria-label'?: string;
  id?: string;
}

/**
 * Extracts flat ErpComboboxOption items from JSX <option> / <optgroup> children
 * and automatically detects common ERP code / UoM / EIK patterns when `options` prop is not passed directly.
 */
function extractOptionsFromChildren(children: React.ReactNode): ErpComboboxOption[] {
  const result: ErpComboboxOption[] = [];

  const visit = (node: React.ReactNode, groupLabel?: string) => {
    React.Children.forEach(node, (child) => {
      if (!React.isValidElement(child)) return;
      const el = child as React.ReactElement<{
        value?: string | number;
        disabled?: boolean;
        label?: string;
        children?: React.ReactNode;
      }>;

      if (el.type === React.Fragment) {
        visit(el.props.children, groupLabel);
        return;
      }

      if (el.type === 'optgroup') {
        visit(el.props.children, el.props.label);
        return;
      }

      if (el.type === 'option') {
        const rawText = flattenText(el.props.children).replace(/\s+/g, ' ').trim();
        const val =
          el.props.value !== undefined ? String(el.props.value) : rawText;

        const parsed = autoEnrichOptionLabel(rawText, groupLabel);
        result.push({
          value: val,
          label: parsed.label,
          code: parsed.code,
          subtitle: parsed.subtitle,
          badge: parsed.badge,
          badgeTone: parsed.badgeTone,
          priceTag: parsed.priceTag,
          searchKeywords: rawText,
          disabled: Boolean(el.props.disabled),
        });
      }
    });
  };

  visit(children);
  return result;
}

function flattenText(node: React.ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(flattenText).join('');
  if (React.isValidElement(node)) {
    const el = node as React.ReactElement<{ children?: React.ReactNode }>;
    return flattenText(el.props.children);
  }
  return '';
}

/**
 * Smart parser that turns plain option text like:
 * - "MAT-01 · Арматура B500B Ф12 (т) · €890"
 * - "Арматура B500B Ф12 (ARM-B500B-12) - т [1 т = 112 пръти]"
 * - "AVG-01 · Сграда Авигея · ж.к. Дружба"
 * - "Метал Инвест АД (ЕИК: 121889900)"
 * into structured { code, label, subtitle, badge, priceTag } for Acumatica-style display.
 */
function autoEnrichOptionLabel(
  rawText: string,
  groupLabel?: string
): {
  label: string;
  code?: string;
  subtitle?: string;
  badge?: string;
  badgeTone?: 'blue' | 'green' | 'amber' | 'slate';
  priceTag?: string;
} {
  if (!rawText) return { label: '' };

  // Pattern 1: fmtMatOption -> "Name (CODE) - unit [1 unit = X pack]"
  const matOptMatch = rawText.match(
    /^(.+?)\s+\(([A-ZА-Я0-9_-]{3,})\)\s+-\s+([^\[\]]+?)(?:\s+\[(.+)\])?$/
  );
  if (matOptMatch) {
    const [, name, code, unitRaw, conv] = matOptMatch;
    return {
      code: code.trim(),
      label: name.trim(),
      badge: fmtUnitBg(unitRaw.trim()),
      badgeTone: 'blue',
      subtitle: [conv?.trim(), groupLabel].filter(Boolean).join(' · ') || undefined,
    };
  }

  // Pattern 2: "CODE · Name (unit)" e.g. "ARM-B500B-12 · Арматура B500B Ф12 (т)"
  const codeNameUnitMatch = rawText.match(
    /^([A-ZА-Я0-9]{2,6}-[A-ZА-Я0-9-]{2,14})\s*(?:·|—|-)\s*(.+?)\s+\((т|л\.м\.|м³|м²|бр\.?|лист|ролка|торба|кг|компл\.?)\)$/i
  );
  if (codeNameUnitMatch) {
    const [, code, name, uRaw] = codeNameUnitMatch;
    return {
      code: code.trim(),
      label: name.trim(),
      badge: fmtUnitBg(uRaw.trim()),
      badgeTone: 'blue',
      subtitle: groupLabel,
    };
  }

  // Pattern 3: "CODE · Label" or "CODE - Label" (where CODE is uppercase/digits like AVG-01, MAT-01, WH-CS, РД-2026-001)
  const codePrefixMatch = rawText.match(
    /^([A-ZА-Я]{2,5}-[A-ZА-Я0-9-]{1,12})\s*(?:·|—|-)\s*(.+)$/
  );
  if (codePrefixMatch) {
    const [, code, rest] = codePrefixMatch;
    return {
      code: code.trim(),
      label: rest.trim(),
      subtitle: groupLabel,
    };
  }

  // Pattern 4: Supplier with EIK -> "Name (ЕИК: 123456789)" or "Name · ЕИК 123456789"
  const eikMatch =
    rawText.match(/^(.+?)\s*\((?:ЕИК:?|EIK:?)\s*([0-9]{8,13})(.*)\)$/i) ||
    rawText.match(/^(.+?)\s*(?:·|-)\s*(?:ЕИК:?|EIK:?)\s*([0-9]{8,13})(.*)$/i);
  if (eikMatch) {
    const [, name, eik, extra] = eikMatch;
    return {
      label: name.trim(),
      subtitle: [`ЕИК: ${eik}${extra ? ` ${extra.trim()}` : ''}`, groupLabel]
        .filter(Boolean)
        .join(' · '),
    };
  }

  // Pattern 5: "Name (CODE)" e.g. "Сграда Авигея (OBJ-003)" or "Арматура B500B Ф12 (ARM-0001)"
  const trailingCodeMatch = rawText.match(
    /^(.+?)\s+\(([A-ZА-Я]{2,5}-[A-ZА-Я0-9-]{2,12})\)$/
  );
  if (trailingCodeMatch) {
    const [, name, code] = trailingCodeMatch;
    return {
      code: code.trim(),
      label: name.trim(),
      subtitle: groupLabel,
    };
  }

  return {
    label: rawText,
    subtitle: groupLabel,
  };
}

function renderHighlightedText(text: string, query: string): React.ReactNode {
  const q = query.trim();
  if (!q || !text) return text;
  const lowerText = text.toLowerCase();
  const lowerQ = q.toLowerCase();
  const idx = lowerText.indexOf(lowerQ);
  if (idx < 0) return text;

  const before = text.slice(0, idx);
  const match = text.slice(idx, idx + q.length);
  const after = text.slice(idx + q.length);
  return (
    <>
      {before}
      <mark className="erp-cb-mark">{match}</mark>
      {after}
    </>
  );
}

export function ErpCombobox({
  value,
  onChange,
  onValueChange,
  options: propOptions,
  children,
  placeholder = 'Изберете...',
  searchPlaceholder = 'Търси по име, код, ЕИК или мярка...',
  searchable,
  clearable = false,
  clearValue = 'all',
  disabled = false,
  className = '',
  style,
  size = 'md',
  variant = 'default',
  popoverMinWidth,
  title,
  'aria-label': ariaLabel,
  id,
}: ErpComboboxProps) {
  const reactId = useId();
  const listboxId = `erp-cb-list-${reactId}`;
  const triggerRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const normalizedValue = value !== undefined && value !== null ? String(value) : '';

  const allOptions = useMemo<ErpComboboxOption[]>(() => {
    if (propOptions && propOptions.length > 0) return propOptions;
    return extractOptionsFromChildren(children);
  }, [propOptions, children]);

  // By default, enable live search for lists with >4 options (or when explicitly requested)
  const isSearchable = searchable !== undefined ? searchable : allOptions.length > 4;

  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [highlightIdx, setHighlightIdx] = useState(0);
  const [coords, setCoords] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    width: number;
    maxListHeight: number;
    flipUp: boolean;
  } | null>(null);

  const selectedOption = useMemo(
    () => allOptions.find((o) => o.value === normalizedValue) || null,
    [allOptions, normalizedValue]
  );

  const filteredOptions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return allOptions;
    return allOptions.filter((opt) => {
      const haystack = [
        opt.label,
        opt.code,
        opt.subtitle,
        opt.badge,
        opt.priceTag,
        opt.searchKeywords,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [allOptions, searchQuery]);

  const computeCoords = useCallback(() => {
    const el = triggerRef.current;
    if (!el || typeof window === 'undefined') return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const spaceBelow = vh - rect.bottom - 10;
    const spaceAbove = rect.top - 10;
    const flipUp = spaceBelow < 230 && spaceAbove > spaceBelow;

    const defaultMinW =
      popoverMinWidth ??
      (variant === 'topbar' || variant === 'proto'
        ? 340
        : isSearchable
          ? Math.max(rect.width, 320)
          : rect.width);
    const width = Math.min(vw - 16, Math.max(rect.width, defaultMinW));
    const left = Math.max(8, Math.min(rect.left, vw - width - 8));
    const availHeight = flipUp ? spaceAbove : spaceBelow;
    const maxListHeight = Math.max(140, Math.min(310, availHeight - (isSearchable ? 56 : 16)));

    if (flipUp) {
      setCoords({
        bottom: vh - rect.top + 4,
        left,
        width,
        maxListHeight,
        flipUp: true,
      });
    } else {
      setCoords({
        top: rect.bottom + 4,
        left,
        width,
        maxListHeight,
        flipUp: false,
      });
    }
  }, [isSearchable, popoverMinWidth, variant]);

  const openPopover = useCallback(
    (initialQuery = '') => {
      if (disabled) return;
      computeCoords();
      setSearchQuery(initialQuery);
      const currentIdx = allOptions.findIndex((o) => o.value === normalizedValue);
      setHighlightIdx(currentIdx >= 0 ? currentIdx : 0);
      setIsOpen(true);
    },
    [allOptions, computeCoords, disabled, normalizedValue]
  );

  const closePopover = useCallback((returnFocus = false) => {
    setIsOpen(false);
    setSearchQuery('');
    if (returnFocus) {
      requestAnimationFrame(() => {
        triggerRef.current?.focus();
      });
    }
  }, []);

  const commitValue = useCallback(
    (nextVal: string) => {
      onValueChange?.(nextVal);
      if (onChange) {
        onChange({
          target: { value: nextVal },
          currentTarget: { value: nextVal },
          preventDefault: () => {},
          stopPropagation: () => {},
        });
      }
    },
    [onChange, onValueChange]
  );

  // Focus the single search input at the top of the popover when opened
  useEffect(() => {
    if (!isOpen) return;
    computeCoords();
    if (isSearchable) {
      const raf = requestAnimationFrame(() => {
        const inp = searchInputRef.current;
        if (inp) {
          inp.focus();
          const len = inp.value.length;
          inp.setSelectionRange(len, len);
        }
      });
      return () => cancelAnimationFrame(raf);
    }
  }, [isOpen, isSearchable, computeCoords]);

  const safeHighlightIdx =
    filteredOptions.length === 0
      ? 0
      : Math.min(highlightIdx, filteredOptions.length - 1);

  // Scroll highlighted option into view inside listRef
  useEffect(() => {
    if (!isOpen || !listRef.current) return;
    const itemEl = listRef.current.querySelector<HTMLElement>(
      `[data-cb-idx="${safeHighlightIdx}"]`
    );
    if (itemEl && typeof itemEl.scrollIntoView === 'function') {
      itemEl.scrollIntoView({ block: 'nearest' });
    }
  }, [safeHighlightIdx, isOpen]);

  // Reposition on window resize / outer scroll and close on outside click
  useEffect(() => {
    if (!isOpen) return;

    const handleScrollOrResize = (e: Event) => {
      if (
        popoverRef.current &&
        e.target instanceof Node &&
        popoverRef.current.contains(e.target)
      ) {
        return;
      }
      computeCoords();
    };

    const handlePointerDownOutside = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target)) return;
      if (popoverRef.current?.contains(target)) return;
      closePopover(false);
    };

    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('scroll', handleScrollOrResize, true);
    document.addEventListener('mousedown', handlePointerDownOutside, true);

    return () => {
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('scroll', handleScrollOrResize, true);
      document.removeEventListener('mousedown', handlePointerDownOutside, true);
    };
  }, [isOpen, computeCoords, closePopover]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;

    if (!isOpen) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        openPopover('');
        return;
      }
      // Direct typing while trigger is focused opens the popover and sends the character to the single search input
      if (
        isSearchable &&
        e.key.length === 1 &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey
      ) {
        e.preventDefault();
        e.stopPropagation();
        openPopover(e.key);
        return;
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closePopover(true);
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      if (filteredOptions.length > 0) {
        setHighlightIdx((prev) => (prev + 1) % filteredOptions.length);
      }
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      if (filteredOptions.length > 0) {
        setHighlightIdx((prev) => (prev - 1 + filteredOptions.length) % filteredOptions.length);
      }
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      const chosen = filteredOptions[safeHighlightIdx];
      if (chosen && !chosen.disabled) {
        commitValue(chosen.value);
        closePopover(true);
      }
      return;
    }

    if (e.key === 'Tab') {
      closePopover(false);
    }
  };

  const fullTooltip = useMemo(() => {
    if (title) return title;
    if (!selectedOption) return placeholder;
    return [
      selectedOption.code,
      selectedOption.label,
      selectedOption.badge ? `(${selectedOption.badge})` : '',
      selectedOption.priceTag,
      selectedOption.subtitle,
    ]
      .filter(Boolean)
      .join(' · ');
  }, [placeholder, selectedOption, title]);

  const showClearBtn =
    clearable &&
    !disabled &&
    Boolean(normalizedValue) &&
    normalizedValue !== clearValue &&
    allOptions.some((o) => o.value === clearValue);

  return (
    <>
      <div
        ref={triggerRef}
        id={id}
        role="combobox"
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        aria-controls={listboxId}
        aria-label={ariaLabel || fullTooltip}
        aria-disabled={disabled}
        tabIndex={disabled ? -1 : 0}
        title={fullTooltip}
        style={style}
        className={`erp-combobox-trigger variant-${variant} size-${size} ${isOpen ? 'open' : ''} ${
          disabled ? 'disabled' : ''
        } ${className}`}
        onClick={(e) => {
          e.stopPropagation();
          if (disabled) return;
          if (isOpen) closePopover(false);
          else openPopover('');
        }}
        onKeyDown={handleKeyDown}
      >
        <div className="erp-cb-trigger-content">
          {selectedOption ? (
            <>
              {selectedOption.code && (
                <span className="erp-cb-code-chip">{selectedOption.code}</span>
              )}
              <span className="erp-cb-label-text">{selectedOption.label}</span>
              {selectedOption.badge && (
                <span className={`erp-cb-uom-chip ${selectedOption.badgeTone || 'blue'}`}>
                  {selectedOption.badge}
                </span>
              )}
              {selectedOption.priceTag && (
                <span className="erp-cb-price-chip">{selectedOption.priceTag}</span>
              )}
            </>
          ) : (
            <span className="erp-cb-placeholder">{placeholder}</span>
          )}
        </div>

        <div className="erp-cb-trigger-icons">
          {showClearBtn && (
            <button
              type="button"
              className="erp-cb-clear-btn"
              title="Изчисти филтъра"
              aria-label="Изчисти филтъра"
              onClick={(e) => {
                e.stopPropagation();
                commitValue(clearValue);
              }}
            >
              ×
            </button>
          )}
          {isSearchable && (
            <svg
              width={12}
              height={12}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2.1}
              strokeLinecap="round"
              strokeLinejoin="round"
              className="erp-cb-lupa-icon"
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
          )}
          <span className="erp-cb-chevron" aria-hidden="true">
            ▾
          </span>
        </div>
      </div>

      {isOpen &&
        coords &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            className="arteks-erp-root erp-combobox-portal"
            style={{
              position: 'fixed',
              top: coords.top,
              bottom: coords.bottom,
              left: coords.left,
              width: coords.width,
              minWidth: coords.width,
              minHeight: 'auto',
              zIndex: 100050,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="erp-cb-popover">
              {isSearchable && (
                <div className="erp-cb-search-bar">
                  <svg
                    width={14}
                    height={14}
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2.2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="erp-cb-search-icon"
                    aria-hidden="true"
                  >
                    <circle cx="11" cy="11" r="7" />
                    <path d="m20 20-3.5-3.5" />
                  </svg>
                  <input
                    ref={searchInputRef}
                    type="text"
                    className="erp-cb-search-input"
                    placeholder={searchPlaceholder}
                    value={searchQuery}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setHighlightIdx(0);
                    }}
                    onKeyDown={handleKeyDown}
                    aria-label="Търсене в списъка"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      className="erp-cb-search-clear"
                      title="Изчисти търсенето"
                      onClick={() => {
                        setSearchQuery('');
                        searchInputRef.current?.focus();
                      }}
                    >
                      ×
                    </button>
                  )}
                </div>
              )}

              <div
                ref={listRef}
                id={listboxId}
                role="listbox"
                className="erp-cb-options-list"
                style={{ maxHeight: coords.maxListHeight }}
              >
                {filteredOptions.length === 0 ? (
                  <div className="erp-cb-empty">
                    <div className="erp-cb-empty-text">
                      Няма намерени резултати за „<strong>{searchQuery}</strong>“
                    </div>
                    {searchQuery && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          setSearchQuery('');
                          searchInputRef.current?.focus();
                        }}
                      >
                        Изчисти търсенето
                      </button>
                    )}
                  </div>
                ) : (
                  filteredOptions.map((opt, idx) => {
                    const isSelected = opt.value === normalizedValue;
                    const isHighlighted = idx === safeHighlightIdx;
                    return (
                      <div
                        key={`${opt.value}-${idx}`}
                        data-cb-idx={idx}
                        role="option"
                        aria-selected={isSelected}
                        aria-disabled={opt.disabled}
                        className={`erp-cb-option ${isSelected ? 'selected' : ''} ${
                          isHighlighted ? 'highlighted' : ''
                        } ${opt.disabled ? 'disabled' : ''}`}
                        onMouseEnter={() => setHighlightIdx(idx)}
                        onMouseDown={(e) => {
                          // Prevent blur before selection
                          e.preventDefault();
                        }}
                        onClick={() => {
                          if (opt.disabled) return;
                          commitValue(opt.value);
                          closePopover(true);
                        }}
                      >
                        <div className="erp-cb-option-main">
                          <div className="erp-cb-option-top">
                            {opt.code && (
                              <span className="erp-cb-code-chip">
                                {renderHighlightedText(opt.code, searchQuery)}
                              </span>
                            )}
                            <span className="erp-cb-option-label">
                              {renderHighlightedText(opt.label, searchQuery)}
                            </span>
                          </div>
                          {opt.subtitle && (
                            <div className="erp-cb-option-sub">
                              {renderHighlightedText(opt.subtitle, searchQuery)}
                            </div>
                          )}
                        </div>

                        {(opt.badge || opt.priceTag) && (
                          <div className="erp-cb-option-right">
                            {opt.badge && (
                              <span className={`erp-cb-uom-chip ${opt.badgeTone || 'blue'}`}>
                                {opt.badge}
                              </span>
                            )}
                            {opt.priceTag && (
                              <span className="erp-cb-price-chip">{opt.priceTag}</span>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}

/* ============================================================================
 * REUSABLE DECIMAL UoM QUANTITY INPUT ([  0  |  т  ]) WITHOUT SPINNERS
 * Supports typing decimal numbers with dot (0.5) or comma (0,5).
 * ========================================================================== */

export function parseFlexibleDecimal(raw: string): number {
  const cleaned = raw.replace(/\s+/g, '').replace(',', '.');
  if (!cleaned || cleaned === '.' || cleaned === '-') return 0;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : 0;
}

export function ErpUomQtyInput({
  value,
  onValueChange,
  unit,
  placeholder = '0',
  disabled = false,
  minWidth = 104,
  height = 30,
  ariaLabel,
}: {
  value: number | string | undefined;
  onValueChange: (num: number) => void;
  unit: string;
  placeholder?: string;
  disabled?: boolean;
  minWidth?: number;
  height?: number;
  ariaLabel?: string;
}) {
  const numericProp =
    value === '' || value === undefined || value === null ? 0 : Number(value);
  const [draft, setDraft] = useState<string>(() =>
    value === '' || value === undefined || value === null || numericProp === 0
      ? ''
      : String(value)
  );
  const [focused, setFocused] = useState(false);

  const uomLabel = fmtUnitBg(unit) || 'бр.';

  return (
    <div
      className={`erp-uom-qty-group ${disabled ? 'disabled' : ''}`}
      style={{ minWidth, height }}
      onClick={(e) => e.stopPropagation()}
    >
      <input
        type="text"
        inputMode="decimal"
        disabled={disabled}
        className="erp-uom-qty-field"
        placeholder={placeholder}
        aria-label={ariaLabel || `Количество в ${uomLabel}`}
        value={focused ? draft : numericProp > 0 ? String(numericProp) : ''}
        onFocus={() => {
          setFocused(true);
          setDraft(numericProp > 0 ? String(numericProp) : '');
        }}
        onBlur={() => {
          setFocused(false);
          const parsed = parseFlexibleDecimal(draft);
          onValueChange(parsed);
        }}
        onChange={(e) => {
          const raw = e.target.value;
          // Allow digits, one dot or comma
          if (!/^[0-9]*[.,]?[0-9]*$/.test(raw)) return;
          setDraft(raw);
          onValueChange(parseFlexibleDecimal(raw));
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            (e.currentTarget as HTMLInputElement).blur();
          }
        }}
      />
      <span className="erp-uom-qty-addon" title={`Мерна единица: ${uomLabel}`}>
        {uomLabel}
      </span>
    </div>
  );
}

/* ============================================================================
 * RICH ACUMATICA LOOKUP OPTION BUILDERS FOR MATERIALS, SUPPLIERS, SITES & WH
 * ========================================================================== */

export function buildMaterialComboboxOptions(
  materials: ErpMaterial[],
  opts?: {
    canSeePrices?: boolean;
    getCsStock?: (materialId: string) => number;
    includeAllOption?: { value?: string; label?: string };
  }
): ErpComboboxOption[] {
  const canSeePrices = opts?.canSeePrices ?? true;
  const list: ErpComboboxOption[] = [];

  if (opts?.includeAllOption) {
    list.push({
      value: opts.includeAllOption.value ?? 'all',
      label: opts.includeAllOption.label ?? 'Всички материали',
    });
  }

  for (const m of materials) {
    const u = fmtUnitBg(m.unit) || 'бр.';
    const pack = fmtMaterialPackagingBadge(m);
    const csQty = opts?.getCsStock ? opts.getCsStock(m.id) : undefined;
    const subParts: string[] = [];
    if (pack) subParts.push(pack);
    if (csQty !== undefined) subParts.push(`ЦС: ${csQty.toLocaleString('bg-BG')} ${u}`);
    if (m.buyerRoleOwner) subParts.push(m.buyerRoleOwner);

    list.push({
      value: m.id,
      code: m.code,
      label: m.name,
      badge: u,
      badgeTone: 'blue',
      priceTag: canSeePrices ? fmtUnitPricePerUom(m.unitPriceEur, m.unit, true) : undefined,
      subtitle: subParts.join(' · ') || undefined,
      searchKeywords: [
        m.code,
        m.name,
        u,
        pack,
        m.category,
        m.productGroup,
        ...(m.supplierMappings || []),
      ]
        .filter(Boolean)
        .join(' '),
    });
  }

  return list;
}

export function buildSupplierComboboxOptions(
  suppliers: ErpSupplier[],
  opts?: { includeAllOption?: { value?: string; label?: string } }
): ErpComboboxOption[] {
  const list: ErpComboboxOption[] = [];
  if (opts?.includeAllOption) {
    list.push({
      value: opts.includeAllOption.value ?? 'all',
      label: opts.includeAllOption.label ?? 'Всички доставчици',
    });
  }
  for (const s of suppliers) {
    list.push({
      value: s.id,
      label: s.name,
      subtitle: `ЕИК: ${s.eik}${s.category ? ` · ${s.category}` : ''}`,
      badge: s.paymentTermsDays ? `${s.paymentTermsDays} дни` : undefined,
      badgeTone: 'slate',
      searchKeywords: `${s.name} ${s.eik} ${s.category || ''} ${s.contactName || ''}`,
    });
  }
  return list;
}

export function buildSiteComboboxOptions(
  sites: ErpSite[],
  opts?: {
    includeAllOption?: { value?: string; label?: string };
    includeCentralWhOption?: { value?: string; label?: string };
  }
): ErpComboboxOption[] {
  const list: ErpComboboxOption[] = [];
  if (opts?.includeAllOption) {
    list.push({
      value: opts.includeAllOption.value ?? 'all',
      label: opts.includeAllOption.label ?? `Всички обекти (${sites.length})`,
    });
  }
  if (opts?.includeCentralWhOption) {
    list.push({
      value: opts.includeCentralWhOption.value ?? 'WH-CS',
      code: 'WH-CS',
      label: opts.includeCentralWhOption.label ?? 'Централен склад (ЦС)',
      subtitle: 'Централна складова база · София',
    });
  }
  for (const s of sites) {
    list.push({
      value: s.id,
      code: s.code,
      label: s.name,
      subtitle: `${s.location || s.address} · ТР: ${s.technicalManager}`,
      badge: s.limitMode === 'hard' ? 'Твърд лимит' : 'Мек лимит',
      badgeTone: s.limitMode === 'hard' ? 'amber' : 'green',
      searchKeywords: `${s.code} ${s.name} ${s.location} ${s.address} ${s.technicalManager}`,
    });
  }
  return list;
}

export function buildWarehouseComboboxOptions(
  warehouses: ErpWarehouse[],
  opts?: { includeAllOption?: { value?: string; label?: string } }
): ErpComboboxOption[] {
  const list: ErpComboboxOption[] = [];
  if (opts?.includeAllOption) {
    list.push({
      value: opts.includeAllOption.value ?? 'all',
      label: opts.includeAllOption.label ?? 'Всички складове',
    });
  }
  for (const w of warehouses) {
    list.push({
      value: w.id,
      code: w.code,
      label: w.name,
      subtitle: `${w.location} · Отговорник: ${w.managerName}`,
      searchKeywords: `${w.code} ${w.name} ${w.location} ${w.managerName}`,
    });
  }
  return list;
}

export interface ErpInlineAutocompletePortalProps {
  anchorRef: React.RefObject<HTMLElement | null>;
  open: boolean;
  minWidth?: number;
  maxHeight?: number;
  children: React.ReactNode;
}

/**
 * Renders an inline autocomplete dropdown via React Portal (`document.body`)
 * with `position: fixed`, viewport edge clamping, and automatic upward flip so
 * quick-add material pickers in Offers, Orders, and Requests are never clipped.
 */
export function ErpInlineAutocompletePortal({
  anchorRef,
  open,
  minWidth = 420,
  maxHeight = 320,
  children,
}: ErpInlineAutocompletePortalProps) {
  const [box, setBox] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    width: number;
    maxH: number;
  } | null>(null);

  useEffect(() => {
    if (!open) return;
    let rafId = 0;
    const measure = () => {
      const el = anchorRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const spaceBelow = vh - rect.bottom - 10;
      const spaceAbove = rect.top - 10;
      const flipUp = spaceBelow < 220 && spaceAbove > spaceBelow;
      const width = Math.min(vw - 16, Math.max(rect.width, minWidth));
      const left = Math.max(8, Math.min(rect.left, vw - width - 8));
      const avail = flipUp ? spaceAbove : spaceBelow;
      const maxH = Math.max(150, Math.min(maxHeight, avail));
      setBox(
        flipUp
          ? { bottom: vh - rect.top + 4, left, width, maxH }
          : { top: rect.bottom + 4, left, width, maxH }
      );
    };
    rafId = requestAnimationFrame(measure);
    window.addEventListener('scroll', measure, true);
    window.addEventListener('resize', measure);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', measure, true);
      window.removeEventListener('resize', measure);
    };
  }, [anchorRef, open, minWidth, maxHeight]);

  if (!open || !box || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="arteks-erp-root erp-inline-autocomplete-portal"
      style={{
        position: 'fixed',
        top: box.top,
        bottom: box.bottom,
        left: box.left,
        width: box.width,
        minWidth: box.width,
        zIndex: 100060,
      }}
    >
      <div className="erp-inline-ac-list" style={{ maxHeight: box.maxH }}>
        {children}
      </div>
    </div>,
    document.body
  );
}
