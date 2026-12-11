import React, { useEffect, useId, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { ModSummary } from '../types/submodhub';
import { useI18n } from '../i18n';

interface Props {
  value: string;
  options: ModSummary[];
  /** 控件的无障碍名称；调用方已经翻译好。 */
  label: string;
  onInput?: (value: string) => void;
  onCommit: (value: string) => void;
  onSelect: (mod: ModSummary) => void;
}

/** 依赖名输入 + 站内模组建议列表；只挑名称，不改依赖自身的版本区间。 */
export const DependencyNamePicker: React.FC<Props> = ({ value, options, label, onInput, onCommit, onSelect }) => {
  const { t } = useI18n();
  const [input, setInput] = useState(value);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const listId = useId();

  useEffect(() => setInput(value), [value]);

  const query = input.trim().toLocaleLowerCase();
  const matches = options.filter((mod) =>
    !query || mod.title.toLocaleLowerCase().includes(query) || mod.id.toLocaleLowerCase().includes(query),
  );

  const select = (mod: ModSummary) => {
    setInput(mod.title);
    setOpen(false);
    onSelect(mod);
  };

  return (
    <div className="relative min-w-56 flex-1">
      <div className="flex rounded border border-neutral-700 bg-neutral-900 focus-within:border-emerald-600">
        <input
          role="combobox"
          aria-label={label}
          aria-autocomplete="list"
          aria-controls={listId}
          aria-expanded={open}
          value={input}
          onFocus={() => setOpen(true)}
          onChange={(event) => {
            setInput(event.target.value);
            setActiveIndex(0);
            setOpen(true);
            onInput?.(event.target.value);
          }}
          onBlur={() => {
            setOpen(false);
            if (input !== value) onCommit(input);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setOpen(false);
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              setOpen(true);
              setActiveIndex((index) => Math.min(index + 1, matches.length - 1));
            }
            if (event.key === 'ArrowUp') {
              event.preventDefault();
              setActiveIndex((index) => Math.max(index - 1, 0));
            }
            if (event.key === 'Enter' && open && matches[activeIndex]) {
              event.preventDefault();
              select(matches[activeIndex]);
            }
          }}
          placeholder={t('dependency.placeholder')}
          className="w-full min-w-0 px-2 py-1.5 text-xs outline-none"
        />
        <button
          type="button"
          title={t('dependency.pick')}
          aria-label={t('dependency.pick')}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setOpen((current) => !current)}
          className="shrink-0 border-l border-neutral-800 px-2 text-neutral-300 hover:bg-neutral-800 active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
        >
          <ChevronDown className="h-4 w-4" />
        </button>
      </div>
      {open && (
        <div id={listId} role="listbox" className="absolute left-0 right-0 z-30 mt-1 max-h-48 overflow-y-auto rounded border border-neutral-800 bg-neutral-900 shadow-lg">
          {matches.length ? matches.map((mod, index) => (
            <button
              key={mod.id}
              type="button"
              role="option"
              aria-selected={index === activeIndex}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => select(mod)}
              className={`block w-full px-3 py-2 text-left text-xs ${index === activeIndex ? 'bg-emerald-950' : 'hover:bg-neutral-950'} active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400`}
            >
              <span className="block font-medium text-neutral-100">{mod.title}</span>
              <span className="block font-mono text-[10px] text-neutral-400">{mod.id}</span>
            </button>
          )) : <div className="px-3 py-2 text-xs text-neutral-400">{t('dependency.empty')}</div>}
        </div>
      )}
    </div>
  );
};
