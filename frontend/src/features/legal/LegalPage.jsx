import { CONTAINER } from '../../components/storefront/styles.js';

/** Shared layout for the static legal pages (privacy policy, terms of service). */
export default function LegalPage({ title, updated, intro, sections }) {
  return (
    <main className={`${CONTAINER} py-10 sm:py-14`}>
      <article className="mx-auto max-w-3xl">
        <h1 className="font-serif text-3xl text-pine sm:text-4xl">{title}</h1>
        <p className="mt-2 text-sm text-pine/70">Last updated: {updated}</p>
        <p className="mt-6 leading-relaxed">{intro}</p>
        {sections.map((section) => (
          <section key={section.heading} className="mt-8">
            <h2 className="text-xl font-bold text-pine">{section.heading}</h2>
            {section.body.map((paragraph) => (
              <p key={paragraph.slice(0, 40)} className="mt-3 leading-relaxed">
                {paragraph}
              </p>
            ))}
          </section>
        ))}
      </article>
    </main>
  );
}
