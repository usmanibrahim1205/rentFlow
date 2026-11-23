export default function SubmitButton({ pending, pendingLabel, children }) {
  return (
    <button
      type="submit"
      disabled={pending}
      className="w-full rounded-md bg-ink px-4 py-2.5 text-sm font-medium text-paper hover:bg-ink-soft disabled:cursor-wait disabled:opacity-70"
    >
      {pending ? pendingLabel : children}
    </button>
  );
}
