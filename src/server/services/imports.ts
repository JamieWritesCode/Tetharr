/**
 * Importing existing local files into Tetharr so they are managed and pinned. Only files the user explicitly imports
 * are ever adopted: each copy record is written alongside its pin inside one database transaction, so the worker can
 * never see an imported file without a pin and try to undo it.
 */

import { HTTPException } from "hono/http-exception";
import type { Arr } from "../../schemas/arr.ts";
import * as ArrService from "./arr.ts";
import * as CopiesService from "./copies.ts";
import * as DbService from "./db.ts";
import * as FilesService from "./files.ts";
import * as LogService from "./log.ts";
import * as PathsService from "./paths.ts";
import * as PinsService from "./pins.ts";

// Compares titles the way a person reads them, matching the library grids
const { compare } = new Intl.Collator(undefined, { numeric: true });

// One unmanaged regular file found on disk, ready to be recorded in `copies`
interface Found {
  path: string;
  season: number | null;
  size: number;
}

/**
 * One title or season ready to be imported: its Arr id, display title, which season (null for a movie or a whole
 * series), its unmanaged files on disk, and their combined size.
 */
export interface Candidate {
  media: number;
  title: string;
  season: number | null;
  files: Found[];
  bytes: number;
}

/**
 * A season skipped by bulk import because it holds both unmanaged local files and streamed links. Pinning it would
 * copy the remaining streamed episodes, so it's left for the user to import on the series' own page.
 */
export interface Skipped {
  media: number;
  title: string;
  season: number;
  unmanaged: number;
  streamed: number;
  bytes: number;
}

/**
 * What bulk import would adopt for one Arr connection, and any mixed seasons it would skip.
 */
export interface Plan {
  items: Candidate[];
  files: number;
  bytes: number;
  skipped: Skipped[];
}

/**
 * Checks that a connection is active and every library folder it reports exists in Tetharr's view before scanning or
 * adopting files.
 */
async function verify(arr: Arr): Promise<void> {
  if (arr.removing) throw new HTTPException(409, { message: `${arr.name} is being removed` });

  // Safety: never act on a dead mount. Every library folder the Arr uses must exist before scanning or importing
  await PathsService.verify((await ArrService.roots(arr)).map((root) => PathsService.map(arr, root)));
}

/**
 * Scans one Arr connection for unmanaged local files eligible for bulk import. Radarr movies and 100% local Sonarr
 * series are pinned as a whole; partly local Sonarr series get pins on their fully local seasons only, while mixed
 * seasons are listed in `skipped` so bulk import never triggers unexpected copying.
 */
export async function plan(arr: Arr): Promise<Plan> {
  await verify(arr);

  const copies = new Set(CopiesService.list(arr.id).map((c) => c.path));
  const found = arr.type === "radarr" ? await scanMovies(arr, copies) : await scanSeries(arr, copies);
  found.items.sort((a, b) => compare(a.title, b.title) || (a.season ?? -1) - (b.season ?? -1));
  found.skipped.sort((a, b) => compare(a.title, b.title) || a.season - b.season);

  const files = found.items.reduce((total, item) => total + item.files.length, 0);
  const bytes = found.items.reduce((total, item) => total + item.bytes, 0);
  return { ...found, files, bytes };
}

/**
 * Finds every movie in one Radarr whose path holds an unmanaged regular file on disk.
 */
async function scanMovies(arr: Arr, copies: Set<string>): Promise<{ items: Candidate[]; skipped: Skipped[] }> {
  const items: Candidate[] = [];
  for (const movie of await ArrService.movies(arr)) {
    if (!movie.file) continue;
    const file = PathsService.map(arr, movie.file);
    if (copies.has(file)) continue;
    const size = await FilesService.size(file);
    if (size !== undefined) {
      items.push({
        media: movie.id,
        title: movie.title,
        season: null,
        files: [{ path: file, season: null, size }],
        bytes: size,
      });
    }
  }
  return { items, skipped: [] };
}

/**
 * Finds unmanaged regular files across one Sonarr. Series folders with no non-link unmanaged video files are skipped
 * before querying Sonarr for episode files, keeping large libraries fast.
 */
async function scanSeries(arr: Arr, copies: Set<string>): Promise<{ items: Candidate[]; skipped: Skipped[] }> {
  const pinned = PinsService.list(arr.id);
  const seasonsPinned = PinsService.seasons(arr.id);
  const items: Candidate[] = [];
  const skipped: Skipped[] = [];

  for (const show of await ArrService.series(arr)) {
    if (!show.files) continue;

    // Quick folder check without following links: skip series that clearly have no unmanaged local video files
    const seen = await FilesService.scan(PathsService.map(arr, show.path));
    if (!seen.some((f) => !f.link && !copies.has(f.path))) continue;

    // Inspect Sonarr's episode files for this series and group them by season
    const episodes = await Promise.all(
      (await ArrService.episodes(arr, show.id)).map(async (ep) => {
        const file = PathsService.map(arr, ep.file);
        const size = await FilesService.size(file);
        return { season: ep.season, path: file, size, managed: copies.has(file) };
      }),
    );
    const unmanaged = episodes.filter((e): e is typeof e & { size: number } => e.size !== undefined && !e.managed);
    if (!unmanaged.length) continue;

    // Every episode file in the series is local: pin the whole series so future episodes stay local too
    if (episodes.every((e) => e.size !== undefined)) {
      const files = unmanaged.map(({ path, season, size }) => ({ path, season, size }));
      items.push({
        media: show.id,
        title: show.title,
        season: null,
        files,
        bytes: files.reduce((total, f) => total + f.size, 0),
      });
      continue;
    }

    // Partly local series: adopt fully local (or already pinned) seasons individually, and skip mixed ones
    for (const season of new Set(unmanaged.map((e) => e.season))) {
      const group = episodes.filter((e) => e.season === season);
      const local = group.filter((e): e is typeof e & { size: number } => e.size !== undefined && !e.managed);
      const nonLocal = group.filter((e) => e.size === undefined).length;
      const already = pinned.has(show.id) || !!seasonsPinned.get(show.id)?.has(season);
      const bytes = local.reduce((total, f) => total + f.size, 0);

      if (!nonLocal || already) {
        items.push({
          media: show.id,
          title: show.title,
          season,
          files: local.map(({ path, size }) => ({ path, season, size })),
          bytes,
        });
      } else {
        skipped.push({ media: show.id, title: show.title, season, unmanaged: local.length, streamed: nonLocal, bytes });
      }
    }
  }
  return { items, skipped };
}

/**
 * Bulk-imports every eligible unmanaged file in one Arr connection, writing all copy records and pins in a single
 * transaction so the worker never sees an unpinned copy.
 */
export async function adoptConnection(arr: Arr) {
  const found = await plan(arr);

  // Safety: never delete a file Tetharr didn't create or adopt. Record every copy and its pin atomically so the worker
  // can never see an unpinned imported file and undo it
  DbService.transaction(() => {
    const pinned = PinsService.list(arr.id);
    for (const item of found.items) {
      for (const file of item.files) {
        CopiesService.add({
          path: file.path,
          arr: arr.id,
          media: item.media,
          season: file.season,
          target: null,
          size: file.size,
        });
      }
      if (item.season === null) PinsService.add(arr.id, item.media);
      else if (!pinned.has(item.media)) PinsService.add(arr.id, item.media, item.season);
    }
  });

  if (found.files) {
    LogService.info("imported unmanaged files", {
      arr: arr.name,
      titles: found.items.length,
      files: found.files,
      bytes: found.bytes,
      skipped: found.skipped.length,
    });
  }
  return { titles: found.items.length, files: found.files, bytes: found.bytes, skipped: found.skipped.length };
}

/**
 * Imports one movie's unmanaged local file and pins the movie in one transaction.
 */
export async function adoptMovie(arr: Arr, id: number): Promise<{ files: number; bytes: number }> {
  await verify(arr);

  const movie = (await ArrService.movies(arr)).find((m) => m.id === id);
  if (!movie) throw new HTTPException(404, { message: "No such movie in this connection" });
  if (!movie.file) throw new HTTPException(409, { message: "This movie has no file to import" });

  // Confirm the mapped path is an unmanaged regular file on disk and read its exact size
  const file = PathsService.map(arr, movie.file);
  if (CopiesService.find(file)) throw new HTTPException(409, { message: "Tetharr already manages this file" });
  const size = await FilesService.size(file);
  if (size === undefined) throw new HTTPException(409, { message: "This movie doesn't have an unmanaged local file" });

  // Safety: never delete a file Tetharr didn't create or adopt. Record the copy and pin together so the worker never
  // sees an unpinned imported file
  DbService.transaction(() => {
    CopiesService.add({ path: file, arr: arr.id, media: id, season: null, target: null, size });
    PinsService.add(arr.id, id);
  });

  LogService.info("imported movie", { arr: arr.name, title: movie.title, path: file, size });
  return { files: 1, bytes: size };
}

/**
 * Imports every unmanaged local episode file in a whole series or one season, and pins that scope in one transaction.
 * Reports whether any streamed episodes in the newly pinned scope are now queued for the worker to copy.
 */
export async function adoptSeries(
  arr: Arr,
  id: number,
  season?: number,
): Promise<{ files: number; bytes: number; queued: boolean }> {
  await verify(arr);

  const show = (await ArrService.series(arr)).find((s) => s.id === id);
  if (!show) throw new HTTPException(404, { message: "No such series in this connection" });

  const copies = new Set(CopiesService.list(arr.id).map((c) => c.path));
  const all = await ArrService.episodes(arr, id);
  const scope = season === undefined ? all : all.filter((e) => e.season === season);

  // Inspect each episode file in the chosen scope to find unmanaged regular files and any streamed links
  const unmanaged: Found[] = [];
  let queued = false;
  for (const ep of scope) {
    const file = PathsService.map(arr, ep.file);
    if (copies.has(file)) continue;
    const size = await FilesService.size(file);
    if (size !== undefined) unmanaged.push({ path: file, season: ep.season, size });
    else if ((await FilesService.state(file)) === "streamed") queued = true;
  }
  if (!unmanaged.length) throw new HTTPException(409, { message: "No unmanaged local files to import" });

  // Safety: never delete a file Tetharr didn't create or adopt. Record every copy and the matching pin together so the
  // worker never sees an unpinned imported file
  DbService.transaction(() => {
    for (const file of unmanaged) {
      CopiesService.add({
        path: file.path,
        arr: arr.id,
        media: id,
        season: file.season,
        target: null,
        size: file.size,
      });
    }
    if (season === undefined) PinsService.add(arr.id, id);
    else if (!PinsService.list(arr.id).has(id)) PinsService.add(arr.id, id, season);
  });

  const bytes = unmanaged.reduce((total, f) => total + f.size, 0);
  LogService.info("imported series files", {
    arr: arr.name,
    title: show.title,
    season: season ?? null,
    files: unmanaged.length,
    bytes,
  });
  return { files: unmanaged.length, bytes, queued };
}
