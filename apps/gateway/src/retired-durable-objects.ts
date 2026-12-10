import { DurableObject } from "cloudflare:workers";

/**
 * The Durable Object classes that used to hold one MCP session each. MCP is now served statelessly
 * (see servers.ts), so nothing calls them. They stay as empty classes, with their bindings in
 * wrangler.jsonc, only so this deploy needs no `deleted_classes` migration: that migration deletes
 * the classes' stored data for good, and a `wrangler rollback` to the old version would then find
 * no classes to run. Remove them with a `deleted_classes` migration once the stateless version has
 * run cleanly for a while.
 *
 * Each stub clears any alarm an old session left set (agents keeps sessions alive with storage
 * alarms), so a pending alarm fires once into a no-op instead of failing and retrying.
 */
class RetiredMcpSession extends DurableObject {
  override async alarm(): Promise<void> {
    await this.ctx.storage.deleteAlarm();
  }
}

export class InternetArchiveMcp extends RetiredMcpSession {}
export class NzCultureMcp extends RetiredMcpSession {}
export class NzEnvironmentMcp extends RetiredMcpSession {}
export class NzGeoMcp extends RetiredMcpSession {}
export class NzGovtMcp extends RetiredMcpSession {}
export class NzMarketsMcp extends RetiredMcpSession {}
export class NzStatsMcp extends RetiredMcpSession {}
export class NzTransportMcp extends RetiredMcpSession {}
export class WikimediaMcp extends RetiredMcpSession {}
