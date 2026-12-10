import { McpServer } from "@modelcontextprotocol/server";
import { instrumentTools, READ_ONLY_OPEN_WORLD_ANNOTATIONS } from "@iolab/mcp-kit";
import {
  getRealtimeAlertsHandler,
  getRealtimeAlertsInputShape,
  getRealtimeAlertsOutputShape,
} from "./tools/getRealtimeAlerts.js";
import {
  getVehiclePositionsHandler,
  getVehiclePositionsInputShape,
  getVehiclePositionsOutputShape,
} from "./tools/getVehiclePositions.js";
import { getTripUpdatesHandler, getTripUpdatesInputShape, getTripUpdatesOutputShape } from "./tools/getTripUpdates.js";
import {
  searchGtfsStopsHandler,
  searchGtfsStopsInputShape,
  searchGtfsStopsOutputShape,
} from "./tools/searchGtfsStops.js";
import {
  searchGtfsRoutesHandler,
  searchGtfsRoutesInputShape,
  searchGtfsRoutesOutputShape,
} from "./tools/searchGtfsRoutes.js";
import {
  searchHighwayIncidentsHandler,
  searchHighwayIncidentsInputShape,
  searchHighwayIncidentsOutputShape,
} from "./tools/searchHighwayIncidents.js";
import {
  getHighwayCamerasHandler,
  getHighwayCamerasInputShape,
  getHighwayCamerasOutputShape,
} from "./tools/getHighwayCameras.js";
import { getTrafficCountsHandler, getTrafficCountsInputShape, getTrafficCountsOutputShape } from "./tools/getTrafficCounts.js";
import {
  searchVehicleFleetHandler,
  searchVehicleFleetInputShape,
  searchVehicleFleetOutputShape,
} from "./tools/searchVehicleFleet.js";
import {
  getLicenceHolderStatsHandler,
  getLicenceHolderStatsInputShape,
  getLicenceHolderStatsOutputShape,
} from "./tools/getLicenceHolderStats.js";

/**
 * Builds this server's tools on a fresh SDK v2 `McpServer`. The gateway calls it once per request
 * (stateless serving, no Durable Object), so it must stay cheap and keep no state between calls.
 */
export function createNzTransportServer(env: Env): McpServer {
  const server = new McpServer({ name: "nz-transport-mcp", version: "0.1.0" });
  instrumentTools(server, "nz-transport", () => env);
  // --- Auckland Transport (requires the AT_SUBSCRIPTION_KEY credential) ---

  server.registerTool(
    "nz_transport_get_realtime_alerts",
    {
      description:
        "Get Auckland Transport GTFS-realtime service alerts (disruptions, detours, cancellations) that are active " +
        "right now, optionally filtered to one route. Expired and not-yet-started alerts are left out unless " +
        "include_inactive=true. Requires an Auckland Transport subscription key.",
      inputSchema: getRealtimeAlertsInputShape,
      outputSchema: getRealtimeAlertsOutputShape,
      annotations: { ...READ_ONLY_OPEN_WORLD_ANNOTATIONS, title: "Get Realtime Service Alerts" },
    },
    (rawInput) => getRealtimeAlertsHandler(rawInput, env),
  );

  server.registerTool(
    "nz_transport_get_vehicle_positions",
    {
      description:
        "Get live Auckland Transport vehicle positions (bus/train/ferry location, bearing, speed), " +
        "optionally filtered to one route. Requires an Auckland Transport subscription key.",
      inputSchema: getVehiclePositionsInputShape,
      outputSchema: getVehiclePositionsOutputShape,
      annotations: { ...READ_ONLY_OPEN_WORLD_ANNOTATIONS, title: "Get Vehicle Positions" },
    },
    (rawInput) => getVehiclePositionsHandler(rawInput, env),
  );

  server.registerTool(
    "nz_transport_get_trip_updates",
    {
      description:
        "Get live Auckland Transport trip updates (predicted arrival/departure delays per stop for in-progress " +
        "trips), optionally filtered to one route. Requires an Auckland Transport subscription key.",
      inputSchema: getTripUpdatesInputShape,
      outputSchema: getTripUpdatesOutputShape,
      annotations: { ...READ_ONLY_OPEN_WORLD_ANNOTATIONS, title: "Get Trip Updates" },
    },
    (rawInput) => getTripUpdatesHandler(rawInput, env),
  );

  server.registerTool(
    "nz_transport_search_gtfs_stops",
    {
      description:
        "Search Auckland Transport's static GTFS stop directory by name. Requires an Auckland Transport " +
        "subscription key.",
      inputSchema: searchGtfsStopsInputShape,
      outputSchema: searchGtfsStopsOutputShape,
      annotations: { ...READ_ONLY_OPEN_WORLD_ANNOTATIONS, title: "Search GTFS Stops" },
    },
    (rawInput) => searchGtfsStopsHandler(rawInput, env),
  );

  server.registerTool(
    "nz_transport_search_gtfs_routes",
    {
      description:
        "Search Auckland Transport's static GTFS route directory by short or long name. Requires an Auckland " +
        "Transport subscription key.",
      inputSchema: searchGtfsRoutesInputShape,
      outputSchema: searchGtfsRoutesOutputShape,
      annotations: { ...READ_ONLY_OPEN_WORLD_ANNOTATIONS, title: "Search GTFS Routes" },
    },
    (rawInput) => searchGtfsRoutesHandler(rawInput, env),
  );

  // --- NZTA Traffic and Travel API (public, no key) ---

  server.registerTool(
    "nz_transport_search_highway_incidents",
    {
      description:
        "Search state highway incidents (crashes, roadworks, closures, hazards) that are active right now, from " +
        "Waka Kotahi NZTA's national Traffic and Travel feed, optionally filtered to one region. Resolved, ended " +
        "and not-yet-started events are left out unless include_resolved=true. No API key required.",
      inputSchema: searchHighwayIncidentsInputShape,
      outputSchema: searchHighwayIncidentsOutputShape,
      annotations: { ...READ_ONLY_OPEN_WORLD_ANNOTATIONS, title: "Search Highway Incidents" },
    },
    (rawInput) => searchHighwayIncidentsHandler(rawInput, env),
  );

  server.registerTool(
    "nz_transport_get_highway_cameras",
    {
      description:
        "Get Waka Kotahi NZTA's national state highway traffic camera directory (location, status, still-image " +
        "URL), optionally filtered to one region. No API key required.",
      inputSchema: getHighwayCamerasInputShape,
      outputSchema: getHighwayCamerasOutputShape,
      annotations: { ...READ_ONLY_OPEN_WORLD_ANNOTATIONS, title: "Get Highway Cameras" },
    },
    (rawInput) => getHighwayCamerasHandler(rawInput, env),
  );

  // --- NZTA open ArcGIS datasets (public, no key) ---

  server.registerTool(
    "nz_transport_get_traffic_counts",
    {
      description:
        "Get daily state highway traffic volumes from Waka Kotahi NZTA's telemetry count-site network, " +
        "filterable by site reference, region, and date range. No API key required.",
      inputSchema: getTrafficCountsInputShape,
      outputSchema: getTrafficCountsOutputShape,
      annotations: { ...READ_ONLY_OPEN_WORLD_ANNOTATIONS, title: "Get State Highway Traffic Counts" },
    },
    getTrafficCountsHandler,
  );

  server.registerTool(
    "nz_transport_search_vehicle_fleet",
    {
      description:
        "Search Waka Kotahi NZTA's monthly Motor Vehicle Register snapshot of the NZ vehicle fleet by make, " +
        "fuel/motive-power type, or owner's territorial authority. This is a point-in-time snapshot, not a " +
        "live registry: VINs are truncated to 11 characters and owner detail is limited to territorial " +
        "authority for privacy. No API key required.",
      inputSchema: searchVehicleFleetInputShape,
      outputSchema: searchVehicleFleetOutputShape,
      annotations: { ...READ_ONLY_OPEN_WORLD_ANNOTATIONS, title: "Search Vehicle Fleet Register" },
    },
    searchVehicleFleetHandler,
  );

  server.registerTool(
    "nz_transport_get_licence_holder_stats",
    {
      description:
        "Get Waka Kotahi NZTA's aggregate driver licence holder statistics by region, licence class, licence " +
        "stage, age group, and financial year. This is an aggregate count dataset, not individual licence " +
        "records. No API key required.",
      inputSchema: getLicenceHolderStatsInputShape,
      outputSchema: getLicenceHolderStatsOutputShape,
      annotations: { ...READ_ONLY_OPEN_WORLD_ANNOTATIONS, title: "Get Driver Licence Holder Statistics" },
    },
    (rawInput) => getLicenceHolderStatsHandler(rawInput, env),
  );

  return server;
}
