/** Test fixture: a small anatomy library (the real mouth file does not exist yet). */
import type { AnatomyLibrary, AnatomyPack } from './anatomy';

export const pack = (name: string, card = `- ${name} card rule`, defects = `- ${name} defect? (yes = defect)`): AnatomyPack => ({ name, card, defects, sourceSha: 'a'.repeat(64) });

export const FIXTURE: AnatomyLibrary = {
  packs: Object.fromEntries(['mouth-teeth-tongue', 'reptiles-amphibians', 'kaiju-godzilla', 'stylisation-ladder', 'head-face-eyes', 'hands', 'legs-weight-balance', 'feet-toes-footwear', 'canines', 'dragons']
    .map((n) => [n, pack(n, n === 'mouth-teeth-tongue' ? '- Teeth follow one row\n- Tongue sits behind the lower teeth' : undefined, n === 'mouth-teeth-tongue' ? '- Teeth differ in size or spacing with no pattern (yes = defect)' : undefined)])),
  parts: {
    mouth: ['mouth-teeth-tongue'], teeth: ['mouth-teeth-tongue'], tongue: ['mouth-teeth-tongue'], jaw: ['mouth-teeth-tongue'],
    eye: ['head-face-eyes'], brow: ['head-face-eyes'], hand: ['hands'], paw: ['hands'], leg: ['legs-weight-balance', 'feet-toes-footwear'], feet: ['legs-weight-balance', 'feet-toes-footwear'],
  },
  species: { godzilla: ['kaiju-godzilla'], kaiju: ['kaiju-godzilla'], lizard: ['reptiles-amphibians'], dog: ['canines'], fox: ['canines'], dragon: ['dragons'] },
  ladder: 'stylisation-ladder',
};

