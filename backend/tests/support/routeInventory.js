import { createRequire } from 'node:module';

/**
 * Phase 10A: builds the inventory of every registered API endpoint by
 * recording `Router#use` and `Router#route` calls while the app is created.
 * Express 5 (router@2) does not keep the original mount strings on its
 * layers, so they are captured at registration time instead.
 *
 * Usage: `const inventory = recordRoutes(() => createApp(env))`.
 * Returns `{ app, routes: [{ method, path }] }` with full `/api/v1/...` paths.
 */
const require = createRequire(import.meta.url);
const Router = require(require.resolve('router', { paths: [require.resolve('express')] }));

export function recordRoutes(build) {
  const mounts = new Map(); // parent router → [{ path, child }]
  const routes = new Map(); // router → [{ path, route }]
  const originalUse = Router.prototype.use;
  const originalRoute = Router.prototype.route;

  Router.prototype.use = function use(first, ...rest) {
    const path = typeof first === 'string' ? first : '/';
    const handlers = typeof first === 'string' ? rest : [first, ...rest];
    for (const handler of handlers.flat()) {
      // A mounted Router is a function whose prototype chain includes Router.prototype.
      if (typeof handler === 'function' && handler instanceof Router) {
        const list = mounts.get(this) ?? [];
        list.push({ path, child: handler });
        mounts.set(this, list);
      }
    }
    return originalUse.call(this, first, ...rest);
  };
  Router.prototype.route = function route(path) {
    const created = originalRoute.call(this, path);
    const list = routes.get(this) ?? [];
    list.push({ path, route: created });
    routes.set(this, list);
    return created;
  };

  let app;
  try {
    app = build();
  } finally {
    Router.prototype.use = originalUse;
    Router.prototype.route = originalRoute;
  }

  const join = (a, b) => `${a.replace(/\/$/, '')}${b === '/' ? '' : b}` || '/';
  const found = [];
  const walk = (router, prefix) => {
    for (const { path, route } of routes.get(router) ?? []) {
      for (const method of Object.keys(route.methods)) {
        if (method === '_all') continue;
        found.push({ method: method.toUpperCase(), path: join(prefix, path) });
      }
    }
    for (const { path, child } of mounts.get(router) ?? []) walk(child, join(prefix, path));
  };
  walk(app.router, '');

  const unique = new Map(found.map((r) => [`${r.method} ${r.path}`, r]));
  return {
    app,
    routes: [...unique.values()].sort((a, b) =>
      a.path === b.path ? a.method.localeCompare(b.method) : a.path.localeCompare(b.path),
    ),
  };
}
