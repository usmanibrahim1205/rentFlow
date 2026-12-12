import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import SearchField from '../../form/SearchField.jsx';

/**
 * Header search: submits to the equipment catalogue's own search (`?search=`),
 * the only real search this app has — there is no package search endpoint, so
 * this never claims to cover packages too.
 */
export default function HeaderSearch({ className = '', onSubmit }) {
  const [value, setValue] = useState('');
  const navigate = useNavigate();

  return (
    <form
      role="search"
      className={className}
      onSubmit={(event) => {
        event.preventDefault();
        const search = value.trim();
        navigate({ to: '/equipment', search: search ? { search } : {} });
        onSubmit?.();
      }}
    >
      <SearchField
        label="Search equipment"
        placeholder="Search equipment…"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onClear={() => setValue('')}
        className="[&_input]:min-h-10 [&_input]:rounded-full [&_input]:border-linen [&_input]:bg-porcelain [&_input]:hover:border-sf-line-hover [&_input]:focus:border-forest/60"
      />
    </form>
  );
}
