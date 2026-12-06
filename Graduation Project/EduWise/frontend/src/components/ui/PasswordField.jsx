import { useId, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';

export function PasswordField({ label, value, onChange, autoComplete, name, minLength, maxLength = 128, showLabel, hideLabel }) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="password-wrap">
        <input
          id={id}
          placeholder="••••••••"
          name={name}
          type={visible ? 'text' : 'password'}
          dir="ltr"
          autoComplete={autoComplete}
          required
          minLength={minLength}
          maxLength={maxLength}
          value={value}
          onChange={e => onChange(e.target.value)}
        />
        <button
          type="button"
          className="password-toggle" aria-controls={id} aria-pressed={visible}
          aria-label={visible ? hideLabel : showLabel}
          onClick={() => setVisible(v => !v)}
        >
          {visible ? <EyeOff size={17} /> : <Eye size={17} />}
        </button>
      </div>
    </div>
  );
}
