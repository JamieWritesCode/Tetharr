import { HTTPException } from "hono/http-exception";
import * as HttpService from "../../services/http.ts";
import * as ImportsService from "../../services/imports.ts";
import * as SettingsService from "../../services/settings.ts";

/**
 * Scans one Arr connection for unmanaged local files and returns what a bulk import would adopt and pin, plus any
 * mixed Sonarr seasons that would be skipped. Nothing on disk or in the database changes.
 */
export const preview = HttpService.handlers(HttpService.id, async (c) => {
  const { id } = c.req.valid("param");
  const arr = SettingsService.arrs().find((a) => a.id === id);
  if (!arr) throw new HTTPException(404, { message: "No such connection" });

  const found = await ImportsService.plan(arr);
  return c.json({
    items: found.items.map(({ media, title, season, files, bytes }) => ({
      media,
      title,
      season,
      files: files.length,
      bytes,
    })),
    files: found.files,
    bytes: found.bytes,
    skipped: found.skipped,
  });
});
