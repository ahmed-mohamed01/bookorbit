import { Global, Module, type Provider } from '@nestjs/common';
import { GLOBAL_MODULE_METADATA, MODULE_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';

import { DB } from '../../db';
import { BookRepository } from '../book/book.repository';
import { READ_ALOUD_SYNC_DEFAULT } from '../book/fork-read-aloud-sync-default';
import { READ_ALOUD_HOOKS } from '../read-aloud/read-aloud-hooks';
import { ReadAloudWorkerService } from '../read-aloud/read-aloud-worker.service';
import { EditionSyncReadAloudHooksService } from './edition-sync-read-aloud-hooks.service';
import { EditionSyncModule } from './edition-sync.module';
import { EditionSyncRepository } from './edition-sync.repository';

const hooksProvider = (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, EditionSyncModule) as Provider[]).find(
  (provider) => typeof provider === 'object' && 'provide' in provider && provider.provide === READ_ALOUD_HOOKS,
);

describe('EditionSyncModule wiring', () => {
  it('is global and exports the read-aloud hooks token', () => {
    expect(Reflect.getMetadata(GLOBAL_MODULE_METADATA, EditionSyncModule)).toBe(true);
    expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, EditionSyncModule)).toContain(READ_ALOUD_HOOKS);
    expect(hooksProvider).toEqual({ provide: READ_ALOUD_HOOKS, useExisting: EditionSyncReadAloudHooksService });
  });

  it("hands upstream's book repository the fork's default sync mode", async () => {
    const provider = (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, EditionSyncModule) as Provider[]).find(
      (entry) => typeof entry === 'object' && 'provide' in entry && entry.provide === READ_ALOUD_SYNC_DEFAULT,
    );
    expect(provider).toEqual({ provide: READ_ALOUD_SYNC_DEFAULT, useExisting: EditionSyncRepository });
    expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, EditionSyncModule)).toContain(READ_ALOUD_SYNC_DEFAULT);

    @Global()
    @Module({ providers: [EditionSyncRepository, provider!, { provide: DB, useValue: {} }], exports: [READ_ALOUD_SYNC_DEFAULT] })
    class DefaultHost {}

    @Module({ providers: [BookRepository, { provide: DB, useValue: {} }] })
    class Books {}

    const moduleRef = await Test.createTestingModule({ imports: [DefaultHost, Books] })
      .useMocker(() => undefined)
      .compile();
    const books = moduleRef.get(BookRepository);
    expect((books as unknown as { syncDefault: unknown }).syncDefault).toBe(moduleRef.get(EditionSyncRepository));
  });

  it('hands the dispatcher in another module the edition sync hooks', async () => {
    @Global()
    @Module({ providers: [EditionSyncReadAloudHooksService, hooksProvider!], exports: [READ_ALOUD_HOOKS] })
    class HooksHost {}

    @Module({ providers: [ReadAloudWorkerService] })
    class Dispatcher {}

    const moduleRef = await Test.createTestingModule({ imports: [HooksHost, Dispatcher] })
      .useMocker(() => ({}))
      .compile();
    const dispatcher = moduleRef.get(ReadAloudWorkerService);
    const hooks = (dispatcher as unknown as { hooks: unknown }).hooks;
    expect(hooks).toBeInstanceOf(EditionSyncReadAloudHooksService);
    expect(hooks).toBe(moduleRef.get(EditionSyncReadAloudHooksService));
  });
});
