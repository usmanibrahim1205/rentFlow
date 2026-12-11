import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

/**
 * Phase 10D release guard for DEP-10A-01.
 *
 * sharp < 0.35.6 bundles libvips / libheif / librsvg versions with HIGH
 * upstream advisories (GHSA-f88m-g3jw-g9cj, GHSA-rgj7-g3m4-5g8c,
 * GHSA-wq5f-xc86-pv6w). RentFlow decodes images with sharp in two places, both
 * reachable only by authenticated vendors: the AI inspection copies of private
 * evidence and the metadata-stripping of public equipment photos.
 *
 * While the installed sharp is unpatched, a production process refuses to
 * start, so neither image path can be exposed by an externally accessible
 * deployment. Development and tests are unaffected (the patched native binary
 * cannot be loaded on the development machine: see docs/RELEASE-READINESS.md).
 * The only exception is PRODUCTION_LOCAL_VERIFICATION, which forces a loopback
 * listener and localhost origins (config/env.js), i.e. a process no other
 * machine can reach. There is no other override.
 */
export const SHARP_MIN_PATCHED = '0.35.6';

const require = createRequire(import.meta.url);

/**
 * The version of the sharp package that `import 'sharp'` really loads. sharp >= 0.35 no
 * longer exports `sharp/package.json`, so its manifest is located from the resolved entry
 * point (the nearest package.json named "sharp" above it). Reading the manifest does not
 * load the native binary. Any failure throws: an unknown version is never treated as patched.
 */
export function installedSharpVersion() {
  let dir = path.dirname(require.resolve('sharp'));
  for (let i = 0; i < 6; i += 1) {
    const manifest = path.join(dir, 'package.json');
    if (existsSync(manifest)) {
      const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
      if (pkg.name === 'sharp' && typeof pkg.version === 'string') return pkg.version;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('Cannot determine the installed sharp version');
}

/** Numeric x.y.z comparison (pre-release suffixes count as older than the release). */
export function versionAtLeast(version, minimum) {
  const parse = (v) => {
    const [core, pre] = String(v).split('-');
    return { parts: core.split('.').map((n) => Number.parseInt(n, 10) || 0), pre: Boolean(pre) };
  };
  const a = parse(version);
  const b = parse(minimum);
  for (let i = 0; i < 3; i += 1) {
    if ((a.parts[i] ?? 0) !== (b.parts[i] ?? 0)) return (a.parts[i] ?? 0) > (b.parts[i] ?? 0);
  }
  return !a.pre || b.pre;
}

export function imageProcessingStatus(version = installedSharpVersion()) {
  const patched = versionAtLeast(version, SHARP_MIN_PATCHED);
  return { library: 'sharp', version, minimumPatched: SHARP_MIN_PATCHED, patched };
}

/**
 * Throws in production when the image library is unpatched. Returns the
 * status otherwise (callers may log it).
 */
export function assertProductionDependencySafety(
  env,
  status = imageProcessingStatus(),
  logger = console,
) {
  if (env.isProduction && !status.patched && env.PRODUCTION_LOCAL_VERIFICATION) {
    // Loopback-only local check (forced 127.0.0.1 listener, localhost origins): it can
    // never be reached from outside this machine, so the blocker does not apply.
    logger.warn(
      `WARNING: sharp ${status.version} is unpatched (DEP-10A-01). Allowed only because ` +
        'PRODUCTION_LOCAL_VERIFICATION=true (loopback only). A real deployment refuses to start.',
    );
    return status;
  }
  if (env.isProduction && !status.patched) {
    throw new Error(
      `Release blocker DEP-10A-01: sharp ${status.version} has unresolved HIGH advisories. ` +
        `Upgrade to sharp >= ${status.minimumPatched} and re-run the image tests before a ` +
        'production deployment (docs/DEPLOYMENT-GUIDE.md, "Resolve the sharp blocker").',
    );
  }
  return status;
}
