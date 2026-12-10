import { HTTPException } from "hono/http-exception";
import * as HttpService from "../../services/http.ts";
import * as ImportsService from "../../services/imports.ts";
import * as SettingsService from "../../services/settings.ts";

/**
 * Imports one movie's unmanaged local file and pins the movie so Tetharr manages it.
 */
export const adopt = HttpService.handlers(HttpService.title, async (c) => {
  const { arr, id } = c.req.valid("param");
  const connection = SettingsService.arrs().find((a) => a.id === arr && a.type === "radarr");
  if (!connection) throw new HTTPException(404, { message: "No such Radarr connection" });
  return c.json(await ImportsService.adoptMovie(connection, id));
});
