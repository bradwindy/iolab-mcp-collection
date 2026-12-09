// The servers package has neither `@cloudflare/workers-types` nor a generated `wrangler types`
// output (see env.d.ts beside this file), so the one piece of the `cloudflare:workers` module its
// code uses is hand-declared here: `env`, read by the few test files that run in workerd against
// real bindings (D1). Server code itself never imports this module.
//
// This has to live in its own file, with no top-level import/export. A `declare module "..."`
// block written inside a file that's already an ES module (env.d.ts, because of its own
// `export {}`) is parsed as a *module augmentation*, which requires the named module to already
// exist elsewhere — it can't originate one. Declaring "cloudflare:workers" from scratch only works
// from an ambient *script* file like this one.
declare module "cloudflare:workers" {
  export const env: Env;
}
