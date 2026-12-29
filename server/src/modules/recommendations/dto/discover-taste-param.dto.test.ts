import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';

import { DiscoverTasteParamDto } from './discover-taste-param.dto';

describe('DiscoverTasteParamDto', () => {
  it('takes only the id of a taste', async () => {
    const errors = (id: unknown) => validate(plainToInstance(DiscoverTasteParamDto, { id }));
    expect(await errors('1b4e28ba-2fa1-4d2b-883f-0016d3cca427')).toEqual([]);
    for (const id of ['', '7', 'x'.repeat(5000), undefined]) expect(await errors(id)).toHaveLength(1);
  });
});
