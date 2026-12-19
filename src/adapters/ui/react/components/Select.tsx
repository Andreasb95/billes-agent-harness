import React from 'react';
import * as RadixSelect from '@radix-ui/react-select';
import { Check, ChevronDown } from 'lucide-react';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

interface SelectProps {
  id?: string;
  value: string;
  onValueChange: (value: string) => void;
  options: SelectOption[];
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
}

const EMPTY_SENTINEL = '__RADIX_SELECT_EMPTY__';

export const Select: React.FC<SelectProps> = ({
  id,
  value,
  onValueChange,
  options,
  placeholder = 'Select...',
  disabled = false,
  ariaLabel,
  className,
}) => {
  const internalValue = value === '' ? EMPTY_SENTINEL : value;

  return (
    <RadixSelect.Root
      value={internalValue}
      onValueChange={(next) => onValueChange(next === EMPTY_SENTINEL ? '' : next)}
      disabled={disabled}
    >
      <RadixSelect.Trigger
        id={id}
        className={`radix-select-trigger${className ? ` ${className}` : ''}`}
        aria-label={ariaLabel}
      >
        <RadixSelect.Value placeholder={placeholder} />
        <RadixSelect.Icon className="radix-select-icon">
          <ChevronDown size={14} strokeWidth={2} aria-hidden="true" />
        </RadixSelect.Icon>
      </RadixSelect.Trigger>

      <RadixSelect.Portal>
        <RadixSelect.Content className="radix-select-content" position="popper" sideOffset={5}>
          <RadixSelect.Viewport className="radix-select-viewport">
            {options.map((opt) => {
              const itemVal = opt.value === '' ? EMPTY_SENTINEL : opt.value;
              return (
                <RadixSelect.Item
                  key={itemVal}
                  value={itemVal}
                  disabled={opt.disabled}
                  className="radix-select-item"
                >
                  <RadixSelect.ItemText>{opt.label}</RadixSelect.ItemText>
                  <RadixSelect.ItemIndicator className="radix-select-indicator">
                    <Check size={13} strokeWidth={2.4} aria-hidden="true" />
                  </RadixSelect.ItemIndicator>
                </RadixSelect.Item>
              );
            })}
          </RadixSelect.Viewport>
        </RadixSelect.Content>
      </RadixSelect.Portal>
    </RadixSelect.Root>
  );
};
