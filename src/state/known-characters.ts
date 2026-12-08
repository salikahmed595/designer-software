/**
 * A small, curated list of existing franchises and characters (fan art) for the AI-colour route's intake check.
 * Owner rule 2026-12-05: fan art is drawn by the designer on the hand-made route. This list is a second net under the
 * designer's tick box and the phrase check in orchestration.ts, never the only one. Easy to extend: add lowercase names.
 * Names that are also everyday words or common first names (link, elsa, levi, ash…) are left out on purpose.
 */
export const KNOWN_FRANCHISES: readonly string[] = [
  'dragon ball', 'dbz', 'naruto', 'boruto', 'one piece', 'bleach', 'pokemon', 'pokémon', 'digimon', 'demon slayer', 'kimetsu no yaiba',
  'jujutsu kaisen', 'my hero academia', 'boku no hero', 'attack on titan', 'shingeki no kyojin', 'chainsaw man', 'spy x family',
  'death note', 'hunter x hunter', 'fullmetal alchemist', 'evangelion', 'sailor moon', 'jojo', 'one punch man', 'tokyo ghoul',
  'genshin impact', 'honkai', 'zenless zone zero', 'league of legends', 'valorant', 'overwatch', 'fortnite', 'minecraft', 'roblox',
  'among us', 'final fantasy', 'zelda', 'super mario', 'nintendo', 'sonic the hedgehog', 'street fighter', 'mortal kombat',
  'elden ring', 'dark souls', 'the witcher', 'cyberpunk 2077', 'apex legends', 'hollow knight', 'undertale', 'five nights at freddy',
  'fnaf', 'hello kitty', 'sanrio', 'marvel', 'avengers', 'dc comics', 'star wars', 'harry potter', 'disney', 'pixar', 'dreamworks',
  'spongebob', 'the simpsons', 'rick and morty', 'gravity falls', 'avatar the last airbender', 'arcane', 'godzilla', 'hololive', 'nijisanji',
];

export const KNOWN_CHARACTERS: readonly string[] = [
  'goku', 'vegeta', 'gohan', 'frieza', 'sasuke', 'kakashi', 'itachi', 'hinata hyuga', 'luffy', 'zoro', 'ichigo kurosaki',
  'pikachu', 'charizard', 'eevee', 'mewtwo', 'tanjiro', 'nezuko', 'zenitsu', 'gojo', 'sukuna', 'deku', 'bakugo', 'todoroki',
  'eren yeager', 'mikasa', 'denji', 'makima', 'anya forger', 'light yagami', 'gon freecss', 'killua', 'edward elric',
  'asuka langley', 'rei ayanami', 'saitama', 'kirby', 'mario', 'luigi', 'princess peach', 'bowser', 'yoshi', 'sonic',
  'master chief', 'kratos', 'lara croft', 'geralt', 'cloud strife', 'sephiroth', 'hatsune miku', 'mickey mouse', 'minnie mouse',
  'spider-man', 'spiderman', 'batman', 'superman', 'wonder woman', 'iron man', 'deadpool', 'wolverine', 'harley quinn',
  'darth vader', 'baby yoda', 'grogu', 'shrek', 'garfield', 'snoopy', 'totoro',
];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[\s-]+/g, '[\\s-]*');
const PATTERN = new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${[...KNOWN_FRANCHISES, ...KNOWN_CHARACTERS].map(escape).join('|')})(?=$|[^\\p{L}\\p{N}])`, 'iu');

/** True when the text names a franchise or character on the list (whole words, any case, spaces or hyphens). */
export function namesKnownCharacter(text: string): boolean {
  return PATTERN.test(text);
}
