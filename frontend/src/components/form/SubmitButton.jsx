import Button from '../ui/Button.jsx';

/** Full-width form submit (auth and short forms). Built on <Button>. */
export default function SubmitButton({ pending, pendingLabel, children }) {
  return (
    <Button
      type="submit"
      size="lg"
      className="w-full"
      loading={pending}
      loadingLabel={pendingLabel}
    >
      {children}
    </Button>
  );
}
