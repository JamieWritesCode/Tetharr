import { HTTPException } from "hono/http-exception";
import * as HttpService from "../../services/http.ts";
import * as ImportsService from "../../services/imports.ts";
import * as SettingsService from "../../services/settings.ts";

/**
 * Imports every eligible unmanaged local file in one Arr connection and pins its titles so Tetharr manages them.
 */
export const adopt = HttpService.handlers(HttpService.id, async (c) => {
  const { id } = c.req.valid("param");
  const arr = SettingsService.arrs().find((a) => a.id === id);
  if (!arr) throw new HTTPException(404, { message: "No such connection" });
  return c.json(await ImportsService.adoptConnection(arr));
});
