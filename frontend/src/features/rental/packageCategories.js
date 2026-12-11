/** Distinct catalogue categories a package includes, in component order. */
export function packageCategories(pkg) {
  const seen = new Map();
  for (const c of pkg.components) {
    const category = c.equipment.category;
    if (category?.slug && !seen.has(category.slug)) seen.set(category.slug, category);
  }
  return [...seen.values()];
}
