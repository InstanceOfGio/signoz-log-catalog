import { Search } from 'lucide-react';
import { useId } from 'react';
import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react';
import styles from './Field.module.css';

interface FieldProps {
  label: string;
  hint?: string;
  /** Receives the id to wire to the label, so every control is labelled for real. */
  children: (id: string) => ReactNode;
  hidden?: boolean;
}

export function Field({ label, hint, children, hidden }: FieldProps) {
  const id = useId();
  if (hidden) return null;
  return (
    <div className={styles.field}>
      <label className={styles.label} htmlFor={id}>
        {label}
      </label>
      {children(id)}
      {hint && <span className={styles.hint}>{hint}</span>}
    </div>
  );
}

export function TextInput(props: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input {...props} spellCheck={false} className={[styles.control, props.className].filter(Boolean).join(' ')} />
  );
}

interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  options: Array<{ value: string; label: string }>;
  /** Leading option for "no filter"; omitted when the choice is mandatory. */
  placeholder?: string;
}

export function Select({ options, placeholder, ...rest }: SelectProps) {
  return (
    <select {...rest} className={[styles.control, styles.select, rest.className].filter(Boolean).join(' ')}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

interface SearchInputProps extends InputHTMLAttributes<HTMLInputElement> {
  'aria-label': string;
}

export function SearchInput(props: SearchInputProps) {
  return (
    <span className={styles.search}>
      <span className={styles.searchIcon}>
        <Search size={14} strokeWidth={1.5} aria-hidden="true" />
      </span>
      <TextInput type="search" {...props} />
    </span>
  );
}
