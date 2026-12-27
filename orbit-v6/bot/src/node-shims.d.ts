// Ambient typings for the one Node API ORBIT imports directly.
//
// Runtime: available through nodejs_compat, which Cloudflare enables by
// default for compatibility dates ≥ 2026-08-04 (ours is 2026-12-04) —
// no wrangler flag needed. Types: @cloudflare/workers-types does not cover
// node:* modules, and pulling in all of @types/node would globalize Node
// globals across the worker, so we declare exactly the surface we use.

declare module "node:async_hooks" {
  export class AsyncLocalStorage<T> {
    /** The store of the current async context, or undefined outside a run. */
    getStore(): T | undefined;
    /** Run `callback` with `store` as the current context. */
    run<R>(store: T, callback: () => R): R;
  }
}
