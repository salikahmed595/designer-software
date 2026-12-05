/**
 * The sellable-file check (idea E7) at the final review. It shrinks the finished preview to the emote sizes
 * clients see (Twitch 28/56/112, Discord 128), shows each on a light and a dark chat background, and reads the
 * Illustrator structure data (when the connector sends it) for line weights, stray points, open fills, empty or
 * hidden items and layer names.
 *
 * Advisory: it writes logs/sellable-run-<n>.json and the small PNGs in logs/sellable-run-<n>/, and never blocks or
 * throws. Whatever it has no data for is "not checked", never "clean".
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { StructureReport } from '../src/state/quality';
import {
  BACKGROUNDS, EMOTE_SIZES, PLATFORM_LIMITS, detailCount, fileSizeItems, hygieneItems, isEmoteSize, layerNamingItem, lineWeightItem,
  readabilityItem, sellableWarnings, silhouetteContrast, thinnestLineItem, type Background, type SellableItem, type SellableReport, type SellableSize,
} from '../src/state/sellable';
import { decodePng, encodePng, flattenOn, resizeRgba } from './raster';

export interface SellableInput {
  /** production/output (holds preview.png) */
  out: string;
  /** the job's logs folder */
  logs: string;
  run: number;
  /** this run's structure report, or null when the structure check did not run */
  structure: StructureReport | null;
  templateId?: string | null;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

export async function runSellableCheck(i: SellableInput): Promise<SellableReport> {
  const emoteSize = isEmoteSize(i.templateId);
  const dir = path.join(i.logs, `sellable-run-${i.run}`);
  const sizes: SellableSize[] = [];
  let rasterError: string | null = null;
  try {
    const preview = decodePng(await fs.readFile(path.join(i.out, 'preview.png')));
    await fs.mkdir(dir, { recursive: true });
    for (const size of EMOTE_SIZES) {
      const small = resizeRgba(preview, size);
      const bytes = encodePng(small).length;
      const details = detailCount(small);
      for (const background of Object.keys(BACKGROUNDS) as Background[]) {
        const file = `emote-${size}-${background}.png`;
        await fs.writeFile(path.join(dir, file), encodePng(flattenOn(small, BACKGROUNDS[background].rgb)));
        sizes.push({ size, background, contrast: Math.round(silhouetteContrast(small, BACKGROUNDS[background].rgb) * 1000) / 1000, details, bytes, file: `logs/sellable-run-${i.run}/${file}` });
      }
    }
  } catch (e) {
    rasterError = (e as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'There is no preview.png to shrink.' : `Could not read preview.png: ${errText(e)}`;
    sizes.length = 0;
  }

  const hygiene = i.structure?.hygiene ?? null;
  const readability: SellableItem = rasterError
    ? { ...readabilityItem([], emoteSize), detail: rasterError }
    : readabilityItem(sizes, emoteSize);
  const uniqueSizes = [...new Map(sizes.map((s) => [s.size, { size: s.size, bytes: s.bytes }])).values()];
  const items: SellableItem[] = [
    readability,
    thinnestLineItem(hygiene),
    lineWeightItem(hygiene),
    ...hygieneItems(hygiene),
    layerNamingItem(i.structure ? i.structure.layers : null),
    ...fileSizeItems(uniqueSizes),
  ];
  const report: SellableReport = { run: i.run, at: new Date().toISOString(), emoteSize, sizes, items, warnings: sellableWarnings(items), limits: PLATFORM_LIMITS };
  try {
    await fs.mkdir(i.logs, { recursive: true });
    await fs.writeFile(path.join(i.logs, `sellable-run-${i.run}.json`), `${JSON.stringify(report, null, 2)}\n`);
  } catch {
    /* advisory: a log that cannot be written never stops the job */
  }
  return report;
}
