import { describe, expect, it, vi } from 'vitest';

import { AudiobookshelfReadUndoParticipant, precedesUndoneRead } from './audiobookshelf-read-undo.participant';

describe('precedesUndoneRead', () => {
  it.each([
    ['nothing was undone', { isFinished: true, finishedAt: 1, lastUpdate: 1 }, null, false],
    ['an old finish with a newer update time', { isFinished: true, finishedAt: 10, lastUpdate: 99 }, 20, true],
    ['a later finish', { isFinished: true, finishedAt: 21, lastUpdate: 21 }, 20, false],
    ['an undated finish, by its update time', { isFinished: true, finishedAt: null, lastUpdate: 20 }, 20, true],
    ['progress up to then', { isFinished: false, finishedAt: null, lastUpdate: 20 }, 20, true],
    ['later progress, though a finish is still dated', { isFinished: false, finishedAt: 10, lastUpdate: 21 }, 20, false],
  ])('%s', (_name, mp, undoneAt, expected) => {
    expect(precedesUndoneRead(mp, undoneAt)).toBe(expected);
  });
});

it('registers itself with the undo', () => {
  const register = vi.fn();
  const participant = new AudiobookshelfReadUndoParticipant({ register } as never);

  participant.onModuleInit();

  expect(register).toHaveBeenCalledExactlyOnceWith(participant);
});
