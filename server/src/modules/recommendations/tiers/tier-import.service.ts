import { constants } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { BadRequestException, ConflictException, Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';

import type { MultipartRequest } from '../../../common/types/multipart-request';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { DiscoverStoreRepository } from '../discover-store.repository';
import { discoverListsConfig } from '../lists/list.config';
import { MAX_TIER_FILE_BYTES } from './tier-csv';
import { parseTierData } from './tier-data';
import { tierStats, type TierStats } from './tier-score';
import { TierStoreRepository } from './tier-store.repository';

const FILENAMES = ['inkdrake-tierlists.csv', 'inkdrake-series.csv'] as const;
type TierFiles = [Buffer, Buffer];
type ImportRecord = Awaited<ReturnType<TierStoreRepository['replace']>>;

async function readCsv(path: string): Promise<Buffer> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_TIER_FILE_BYTES) throw new BadRequestException('Invalid tier CSV file size or type');
    const buffer = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, null);
      if (!bytesRead) return buffer.subarray(0, offset);
      offset += bytesRead;
    }
    throw new BadRequestException('Tier CSV changed during import');
  } finally {
    await handle.close();
  }
}

async function uploadedCsv(request: MultipartRequest): Promise<TierFiles> {
  const files = new Map<string, Buffer>();
  try {
    for await (const part of request.parts({ limits: { fileSize: MAX_TIER_FILE_BYTES, files: 2, fields: 0, parts: 3 } })) {
      if (part.type !== 'file' || !['tierlists', 'series'].includes(part.fieldname) || files.has(part.fieldname)) {
        throw new BadRequestException('Upload one tierlists file and one series file');
      }
      files.set(part.fieldname, await part.toBuffer());
      if (part.file.truncated) throw new BadRequestException('Tier CSV exceeds the file size limit');
    }
  } catch (error) {
    if (error instanceof BadRequestException) throw error;
    throw new BadRequestException('Invalid tier CSV upload or upload limits exceeded');
  }
  const tierlists = files.get('tierlists');
  const series = files.get('series');
  if (!tierlists || !series) throw new BadRequestException('Upload one tierlists file and one series file');
  return [tierlists, series];
}

@Injectable()
export class TierImportService {
  private readonly logger = new Logger(TierImportService.name);
  private importing = false;
  private cached?: { version: string; pending: Promise<TierStats | undefined> };

  constructor(
    @Inject(discoverListsConfig.KEY) private readonly config: ConfigType<typeof discoverListsConfig>,
    private readonly store: TierStoreRepository,
    private readonly discover: DiscoverStoreRepository,
  ) {}

  private async directoryFiles() {
    if (!this.config.tierListsPath) return undefined;
    const files = FILENAMES.map((filename) => join(this.config.tierListsPath!, filename));
    const available = await Promise.all(
      files.map((path) =>
        stat(path).then(
          (info) => info.isFile(),
          () => false,
        ),
      ),
    );
    return available.every(Boolean) ? files : undefined;
  }

  private importStatus(enabled: boolean, record?: ImportRecord) {
    return {
      enabled,
      lists: record?.lists ?? 0,
      ratings: record?.ratings ?? 0,
      series: record?.series ?? 0,
      importedAt: record?.importedAt.toISOString() ?? null,
    };
  }

  async status() {
    const record = await this.store.current();
    return this.importStatus(record?.uploaded === true || !!(await this.directoryFiles()), record);
  }

  async stats(): Promise<TierStats | undefined> {
    const record = await this.store.current();
    if (!record?.lists || (!record.uploaded && !(await this.directoryFiles()))) return undefined;
    if (this.cached?.version === record.version) return this.cached.pending;
    const pending = this.store.snapshot(record.version).then((data) => data && tierStats(data));
    const cached = { version: record.version, pending };
    this.cached = cached;
    try {
      const stats = await pending;
      if (!stats && this.cached === cached) this.cached = undefined;
      return stats;
    } catch (error) {
      if (this.cached === cached) this.cached = undefined;
      throw error;
    }
  }

  async import(request: MultipartRequest) {
    if (this.importing) throw new ConflictException('A tier import is already in progress');
    this.importing = true;
    const startedAt = Date.now();
    const uploaded = request.isMultipart();
    this.logger.log(`[discover.tier_import] [start] uploaded=${uploaded} - tier import started`);
    try {
      let files: TierFiles;
      if (uploaded) {
        files = await uploadedCsv(request);
      } else {
        const paths = await this.directoryFiles();
        if (!paths) throw new BadRequestException('Tier CSV directory is disabled or missing files');
        try {
          files = await Promise.all([readCsv(paths[0]), readCsv(paths[1])]);
        } catch (error) {
          if (error instanceof BadRequestException) throw error;
          throw new BadRequestException('Could not read tier CSV files');
        }
      }
      const data = parseTierData(...files);
      const record = await this.store.replace(data, uploaded);
      this.cached = undefined;
      await this.discover.markAllDue(new Date());
      this.logger.log(
        `[discover.tier_import] [end] durationMs=${Date.now() - startedAt} lists=${record.lists} ratings=${record.ratings} series=${record.series} - tier import completed`,
      );
      return this.importStatus(true, record);
    } catch (error) {
      const errorClass = error instanceof Error ? error.name : 'UnknownError';
      const message = error instanceof BadRequestException ? error.message : 'Tier import could not be stored';
      this.logger.warn(
        `[discover.tier_import] [fail] durationMs=${Date.now() - startedAt} errorClass=${sanitizeLogValue(errorClass)} error="${sanitizeLogValue(message)}" - tier import failed`,
      );
      throw error;
    } finally {
      this.importing = false;
    }
  }
}
