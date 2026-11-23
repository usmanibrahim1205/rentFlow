/** Marks a section as not yet built, so placeholders never pass for real features. */
export default function PlaceholderNotice({ children }) {
  return <p className="mt-8 max-w-xl border-l-2 border-line pl-4 text-sm text-muted">{children}</p>;
}
