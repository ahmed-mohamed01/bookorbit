import { vi } from 'vitest';
import { createCapturingDb } from '../../../common/test-utils/capture-sql-db';
import { BookRequestBatchRepository } from './book-request-batch.repository';

describe('BookRequestBatchRepository.summaries', () => {
  it('rolls every request up in one grouped query', async () => {
    const { db, queries } = createCapturingDb();

    await new BookRequestBatchRepository(db as never).summaries([3, 4, 3]);

    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('group by "book_request_batch_units"."request_id"');
    expect(queries[0].params).toEqual(expect.arrayContaining([3, 4]));
    expect(queries[0].sql).toContain("in ('in_dock', 'filed')");
    expect(queries[0].sql).toContain("= 'filed'");
    expect(queries[0].sql).toContain("= 'discarded'");
    expect(queries[0].sql).toContain("= 'failed'");
  });

  it('asks nothing for an empty page', async () => {
    const { db, queries } = createCapturingDb();

    await expect(new BookRequestBatchRepository(db as never).summaries([])).resolves.toEqual(new Map());
    expect(queries).toHaveLength(0);
  });
});

describe('BookRequestBatchRepository.findKinds', () => {
  it('reads kinds for the unique ids in one query', async () => {
    const { db, queries } = createCapturingDb();

    await new BookRequestBatchRepository(db as never).findKinds([8, 8, 9]);

    expect(queries).toHaveLength(1);
    expect(queries[0].params).toEqual([8, 9]);
  });
});

describe('BookRequestBatchRepository.resetUnitsForRetry', () => {
  it('keeps discarded units unchanged, sending failed units with a live dock row to placing and the rest to waiting', async () => {
    const { db, queries } = createCapturingDb();

    await new BookRequestBatchRepository(db as never).resetUnitsForRetry(21);

    const updates = queries.filter((query) => query.sql.startsWith('update "book_request_batch_units"'));
    expect(updates).toHaveLength(2);
    for (const query of updates) {
      expect(query.sql).toMatch(/"book_request_batch_units"\."request_id" = \$\d+ and "book_request_batch_units"\."status" = \$\d+/);
      expect(query.params.slice(-2)).toEqual([21, 'failed']);
    }
    expect(updates[0].params).toContain('placing');
    expect(updates[0].sql).toContain('exists (select 1 from "book_dock_files"');
    expect(updates[1].params).toContain('waiting');
  });
});

describe('BookRequestBatchRepository.cancelIfAllDiscarded', () => {
  it('only cancels the available request when its batch has units and none remain undiscarded', async () => {
    const { db, queries } = createCapturingDb();

    await new BookRequestBatchRepository(db as never).cancelIfAllDiscarded(21);

    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toMatch(/exists \(select .* from "book_request_batch_units".*not exists \(select .* from "book_request_batch_units"/);
    expect(queries[0].params.slice(-5)).toEqual([21, 'available', 21, 21, 'discarded']);
    expect(queries[0].params).toContain('cancelled');
  });
});

describe('BookRequestBatchRepository.discardUnitAndCancelIfAllDiscarded', () => {
  it('locks the request and settles both rows in one transaction', async () => {
    const { db, queries } = createCapturingDb();

    await new BookRequestBatchRepository(db as never).discardUnitAndCancelIfAllDiscarded(3, 21);

    expect(queries.map((query) => query.sql)).toEqual([
      'begin',
      expect.stringMatching(/^select .* from "book_requests" .* for no key update$/),
      expect.stringMatching(/^update "book_request_batch_units" .* returning "id"$/),
      expect.stringMatching(/^update "book_requests" .* not exists /),
      'commit',
    ]);
    expect(queries[1].params).toEqual([21]);
    expect(queries[2].params).toEqual(expect.arrayContaining(['discarded', null, 3]));
    expect(queries[3].params.slice(-5)).toEqual([21, 'available', 21, 21, 'discarded']);
    expect(queries[3].params).toContain('cancelled');
  });
});

describe('BookRequestBatchRepository.findUnitByDockFileId', () => {
  it('looks a unit up by its dock file id', async () => {
    const { db, queries } = createCapturingDb();

    await new BookRequestBatchRepository(db as never).findUnitByDockFileId(5);

    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('"book_dock_file_id" = $1');
    expect(queries[0].params).toEqual(expect.arrayContaining([5]));
  });
});

describe('BookRequestBatchRepository.updateUnit', () => {
  it('placement does not overwrite a filed or discarded unit', async () => {
    const { db, queries } = createCapturingDb();
    const repository = new BookRequestBatchRepository(db as never);
    await repository.markFiled(3, 8);
    await repository.updateUnit(3, { status: 'in_dock', bookDockFileId: 1 });

    expect(queries).toHaveLength(2);
    expect(queries[0].params).toContain('filed');
    const placement = queries[1];
    expect(placement.sql).toContain('"book_request_batch_units"."status" in (');
    expect(placement.params.slice(-3)).toEqual([3, 'waiting', 'placing']);
  });

  it('reports whether the placing claim changed a row', async () => {
    const returning = vi
      .fn()
      .mockResolvedValueOnce([{ id: 3 }])
      .mockResolvedValueOnce([]);
    const db = { update: () => ({ set: () => ({ where: () => ({ returning }) }) }) };
    const repository = new BookRequestBatchRepository(db as never);

    await expect(repository.updateUnit(3, { status: 'placing' })).resolves.toBe(true);
    await expect(repository.updateUnit(3, { status: 'placing' })).resolves.toBe(false);
    expect(returning).toHaveBeenCalledWith({ id: expect.anything() });
  });
});

describe('BookRequestBatchRepository.findUnitsAwaitingDockFiles', () => {
  it('reads only units still placing or in the dock, in one query', async () => {
    const { db, queries } = createCapturingDb();

    await new BookRequestBatchRepository(db as never).findUnitsAwaitingDockFiles([5, 6]);

    expect(queries).toHaveLength(1);
    expect(queries[0].params).toEqual(expect.arrayContaining([5, 6, 'placing', 'in_dock']));
  });

  it('asks nothing for no files', async () => {
    const { db, queries } = createCapturingDb();

    await expect(new BookRequestBatchRepository(db as never).findUnitsAwaitingDockFiles([])).resolves.toEqual([]);
    expect(queries).toHaveLength(0);
  });
});
