export default function CatalogueBanner({ desktop, mobile, children }) {
  return (
    <header className="relative isolate flex min-h-37 items-center overflow-hidden rounded-[1.375rem] bg-sf-canvas px-4 py-4 sm:min-h-44 sm:px-10 lg:px-[5.5%]">
      <picture className="pointer-events-none absolute inset-0 -z-20">
        <source media="(min-width: 640px)" srcSet={desktop} />
        <img
          src={mobile}
          alt=""
          fetchPriority="high"
          className="size-full object-cover object-right sm:object-[center_55%]"
        />
      </picture>
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10 bg-[linear-gradient(90deg,#f6f5ef_0%,rgb(246_245_239/0.96)_40%,rgb(246_245_239/0.55)_68%,transparent_94%)] sm:bg-[linear-gradient(90deg,rgb(246_245_239/0.8)_0%,rgb(246_245_239/0.72)_28%,transparent_59%)]"
      />
      {children}
    </header>
  );
}
