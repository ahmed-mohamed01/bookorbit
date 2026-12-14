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
};
