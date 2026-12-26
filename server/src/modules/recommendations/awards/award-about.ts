import type { DiscoverAward, DiscoverAwardId } from '@bookorbit/types';

export const AWARD_ABOUT: Record<DiscoverAwardId, NonNullable<DiscoverAward['about']>> = {
  hugo: {
    summary: 'Voted by science fiction fans at the yearly World Science Fiction Convention.',
    details:
      "Given since 1953 and named after Hugo Gernsback, who founded the magazine Amazing Stories. Anyone who buys a Worldcon membership can nominate and vote, which makes it the best known readers' award in the genre. Winners lean towards popular, widely read books.",
  },
  nebula: {
    summary: 'Chosen by working science fiction and fantasy writers.',
    details:
      'Given since 1966 by the Science Fiction and Fantasy Writers Association. Its members, mostly published authors, nominate and vote, so it shows what writers rated that year. It is presented the year after the books came out.',
  },
  clarke: {
    summary: "A jury's pick of the best science fiction novel published in the UK.",
    details:
      'Founded in 1987 with a gift from Arthur C. Clarke. A small jury drawn from British science fiction groups reads every novel submitted. It tends to favour ambitious, literary science fiction.',
  },
  world_fantasy: {
    summary: "A jury's pick of the year's best fantasy novel.",
    details:
      'Given at the World Fantasy Convention since 1975. A panel of judges picks the winner from a shortlist that also includes books voted for by convention members. It leans towards literary and darker fantasy.',
  },
  booker: {
    summary: "The UK's best known prize for a novel written in English.",
    details:
      'Running since 1969 and open to novels in English published in the UK or Ireland. A new panel of judges each year picks a longlist, a shortlist and one winner. Mostly literary fiction, with the occasional speculative book.',
  },
  womens_prize: {
    summary: "A UK prize for the year's best novel in English by a woman.",
    details:
      'First given in 1996 and judged each year by a new panel of women. Any novel in English by a woman and published in the UK can be entered. Mostly literary fiction, with some speculative books.',
  },
  locus_sf: {
    summary: 'Voted by readers of Locus, the science fiction and fantasy trade magazine.',
    details:
      "Locus has run its readers' poll since 1971. Anyone can vote, and subscribers' votes count double. It has separate novel awards for science fiction, fantasy, horror, first novels and young adult; this one is for science fiction.",
  },
  locus_fantasy: {
    summary: 'Voted by readers of Locus, the science fiction and fantasy trade magazine.',
    details:
      "Locus has run its readers' poll since 1971. Anyone can vote, and subscribers' votes count double. It has separate novel awards for science fiction, fantasy, horror, first novels and young adult; this one is for fantasy.",
  },
  national_book: {
    summary: "A judged prize for the year's best fiction by an American author.",
    details:
      'Given by the National Book Foundation since 1950. A panel of five writers and critics names a longlist, five finalists and a winner each autumn. Mostly literary fiction, with an eye for new voices.',
  },
  pulitzer: {
    summary: 'The best known American prize for a novel, given by Columbia University.',
    details:
      'Awarded since 1918 for distinguished fiction by an American author, preferably about American life. A jury recommends finalists, and the Pulitzer board picks the winner and sometimes gives no award at all. Finalists have been named since 1980.',
  },
  edgar: {
    summary: "The Mystery Writers of America's prize for the year's best crime novel.",
    details:
      'Named after Edgar Allan Poe and given since 1954. Committees of mystery writers read the hardcover novels by American authors published that year and pick a shortlist and a winner. It covers detective, suspense and thriller fiction.',
  },
  stoker: {
    summary: "The Horror Writers Association's award for the best horror novel.",
    details:
      'Given since 1987 and named after Bram Stoker, the author of Dracula. Members of the association recommend books, a jury adds its picks to the ballot, and members vote on the winner. It is presented the year after the books came out.',
  },
  bsfa: {
    summary: 'Voted by members of the British Science Fiction Association.',
    details:
      'Given since 1970 for a science fiction or fantasy novel first published in the UK the year before. Members nominate and vote, so it reflects what British fans read. It is often given to the same books as the Clarke Award, but by vote rather than by jury.',
  },
  rita: {
    summary: 'The Romance Writers of America award, given in many romance categories until 2019.',
    details:
      'Given from 1982 to 2019, with one winner for each kind of romance, such as historical, contemporary, paranormal and romantic suspense. Romance writers judged the entries. It ended after a dispute over diversity, and its successor, the Vivian, was given only once.',
  },
  audie_year: {
    summary: "The Audies' top prize: the year's best audiobook in any genre.",
    details:
      'Given since 2004 by the Audio Publishers Association, whose Audie Awards began in 1996. Judges listen to the entries and name finalists and a winner, so the award weighs the narration and production as well as the book.',
  },
  audie_fiction: {
    summary: "The Audie Award for the year's best general fiction audiobook.",
    details:
      'Given since 1996 by the Audio Publishers Association. Judges listen to the entries and name finalists and a winner, so the award weighs the narration and production as well as the book.',
  },
  audie_fantasy: {
    summary: "The Audie Award for the year's best fantasy audiobook.",
    details:
      'Given since 2012 by the Audio Publishers Association. Judges listen to the entries and name finalists and a winner, so the award weighs the narration and production as well as the book.',
  },
  audie_sf: {
    summary: "The Audie Award for the year's best science fiction audiobook.",
    details:
      'Given since 2003 by the Audio Publishers Association. Judges listen to the entries and name finalists and a winner, so the award weighs the narration and production as well as the book.',
  },
  audie_mystery: {
    summary: "The Audie Award for the year's best mystery audiobook.",
    details:
      'Given since 1997 by the Audio Publishers Association. Judges listen to the entries and name finalists and a winner, so the award weighs the narration and production as well as the book.',
  },
  audie_thriller: {
    summary: "The Audie Award for the year's best thriller or suspense audiobook.",
    details:
      'Given since 2007 by the Audio Publishers Association. Judges listen to the entries and name finalists and a winner, so the award weighs the narration and production as well as the book.',
  },
  audie_romance: {
    summary: "The Audie Award for the year's best romance audiobook.",
    details:
      'Given since 2005 by the Audio Publishers Association. Judges listen to the entries and name finalists and a winner, so the award weighs the narration and production as well as the book.',
  },
  audie_history: {
    summary: "The Audie Award for the year's best history or biography audiobook.",
    details:
      'Given under this name since 2015, when it took over from older history and biography categories, by the Audio Publishers Association. Judges listen to the entries and name finalists and a winner, so the award weighs the narration and production as well as the book.',
  },
};
