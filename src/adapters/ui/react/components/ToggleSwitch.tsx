import React from 'react';

interface ToggleSwitchProps {
  id?: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: React.ReactNode;
  disabled?: boolean;
}

export const ToggleSwitch: React.FC<ToggleSwitchProps> = ({
  id,
  checked,
  onCheckedChange,
  label,
  disabled = false,
}) => {
  return (
    <label className={`ui-switch-row${disabled ? ' disabled' : ''}`} htmlFor={id}>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        className={`ui-switch${checked ? ' checked' : ''}`}
        onClick={() => onCheckedChange(!checked)}
      >
        <span className="ui-switch-thumb" />
      </button>
      <span className="ui-switch-label">{label}</span>
    </label>
  );
};
