import { describe, expect, it } from 'vitest';
import { structureProblems, type StructureReport } from './quality';

/** Flow diagram step 10: the structure check before Gate 4 (groups, no compound paths, no clipping masks). */
const clean: StructureReport = { compoundPaths: 0, clipping: 0, layers: ['Artwork'], groups: ['Background', 'Character', '03 Color'], generic: [] };

describe('structure check of the hand-off file', () => {
  it('passes a file with one named group per asset and no compound paths or clipping masks', () => {
    expect(structureProblems(clean, ['Background', 'Character'])).toEqual([]);
  });

  it('asks to redraw compound paths and remove clipping masks, with the counts', () => {
    const p = structureProblems({ ...clean, compoundPaths: 3, clipping: 1 }, ['Background']);
    expect(p).toHaveLength(2);
    expect(p[0]).toMatch(/3 compound paths/);
    expect(p[1]).toMatch(/1 clipping mask/);
  });

  it('finds an asset without its own named group (names match case-insensitively; a layer of that name counts)', () => {
    expect(structureProblems({ ...clean, layers: ['Title'] }, ['background', 'Title', 'Logo'])).toEqual([
      expect.stringMatching(/no group named "Logo"/),
    ]);
  });

  it('flags generic layer and group names', () => {
    const p = structureProblems({ ...clean, generic: ['layer Layer 1', 'group (unnamed) on layer Artwork'] }, []);
    expect(p).toEqual([expect.stringMatching(/generic names: layer Layer 1, group \(unnamed\) on layer Artwork/)]);
  });
});
