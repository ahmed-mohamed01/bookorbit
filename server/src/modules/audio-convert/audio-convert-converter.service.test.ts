import { ForbiddenException } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { FileLockService } from '../../common/services/file-lock.service';
import { SelfWriteRegistry } from '../../common/services/self-write-registry.service';
import { audioToolsConfig, storageConfig } from '../../config/config';
import { BookCoverStore } from '../book-cover-store/book-cover-store.service';
import { FileWriteRepository } from '../file-write/file-write.repository';
import { MetadataService } from '../metadata/metadata.service';
import { PathService } from '../path/path.service';
import { AudioConvertConverterService } from './audio-convert-converter.service';
import { AudioConvertRepository } from './audio-convert.repository';
import type { AudioConvertJobRow, AudioConvertSettingsRow } from './schema/audio-convert.schema';

describe('AudioConvertConverterService library write policy', () => {
  async function setup() {
    const repo = {
      findBook: vi.fn().mockResolvedValue({ bookId: 9, libraryId: 2, folderPath: '/books/Title', status: 'present' }),
      findContentAudioFiles: vi.fn().mockResolvedValue([{ id: 1, format: 'mp3', absolutePath: '/books/Title/Track.mp3' }]),
      setWorkPaths: vi.fn(),
    };
    const paths = { beginFileWrites: vi.fn().mockRejectedValue(new ForbiddenException('This library is read-only.')) };
    const module = await Test.createTestingModule({
      providers: [
        AudioConvertConverterService,
        { provide: AudioConvertRepository, useValue: repo },
        { provide: PathService, useValue: paths },
        { provide: FileLockService, useValue: {} },
        { provide: BookCoverStore, useValue: {} },
        { provide: FileWriteRepository, useValue: {} },
        { provide: MetadataService, useValue: {} },
        { provide: SelfWriteRegistry, useValue: {} },
        { provide: audioToolsConfig.KEY, useValue: {} },
        { provide: storageConfig.KEY, useValue: {} },
      ],
    }).compile();
    return { service: module.get(AudioConvertConverterService), repo, paths };
  }

  it('rejects a read-only destination before preparing the conversion', async () => {
    const { service, repo, paths } = await setup();
    const job = { id: 'job', bookId: 9 } as AudioConvertJobRow;

    await expect(service.convert(job, {} as AudioConvertSettingsRow, new AbortController().signal, {} as never)).rejects.toMatchObject({
      code: 'folder_not_writable',
      message: 'This library is read-only.',
    });
    expect(paths.beginFileWrites).toHaveBeenCalledWith(
      ['/books/Title/Track.mp3', '/books/Title/.bookorbit-convert-job.m4b', '/books/Title/Track.m4b'],
      [2],
    );
    expect(repo.setWorkPaths).not.toHaveBeenCalled();
  });

  it('reports protected paths during interrupted recovery', async () => {
    const { service, paths } = await setup();
    const finalPath = '/books/Title/Track.m4b';
    const job = { bookId: 9, workPaths: { phase: 'swapping', finalPath } } as AudioConvertJobRow;

    await expect(service.recoverInterrupted(job)).resolves.toEqual({
      status: 'failed',
      message: 'Conversion recovery could not modify the library: This library is read-only.',
    });
    expect(paths.beginFileWrites).toHaveBeenCalledWith([finalPath]);
  });
});
