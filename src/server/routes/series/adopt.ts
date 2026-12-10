import { HTTPException } from "hono/http-exception";
import * as HttpService from "../../services/http.ts";
import * as ImportsService from "../../services/imports.ts";
import * as SettingsService from "../../services/settings.ts";
import { kick } from "../../worker.ts";

/**
 * Imports every unmanaged local episode file in a whole series or one season, and pins that scope. Starts the worker
 * straight away if any remaining streamed episodes in that scope now need copying.
 */
export const adopt = HttpService.handlers(HttpService.season, async (c) => {
  const { arr, id, season } = c.req.valid("param");
  const connection = SettingsService.arrs().find((a) => a.id === arr && a.type === "sonarr");
  if (!connection) throw new HTTPException(404, { message: "No such Sonarr connection" });
  const result = await ImportsService.adoptSeries(connection, id, season);
  if (result.queued) kick();
  return c.json(result);
});
