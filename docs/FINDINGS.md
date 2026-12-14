# Findings so far

**A snapshot from 13 December 2026, not a study.** Eleven runs of the effect
check over five days, on one Windows PC behind one home connection, with 34
personas switched on (the 32 from the catalog and two written by a local
model). Everything below comes from the app's own readings, and anyone with
the app and a few days of patience can take the same kind.

## In short

- **For 8 of the 34 personas, the adverts shown to the persona's browser
  profile were about its interest more often than the adverts shown to a clean
  profile on the same pages.** The difference held from run to run: ahead in 8
  to 11 runs out of 10 or 11, behind in none, and beyond doubt even after
  allowing for 34 personas being checked at once.
- **Most of that was the personas' own sites following them around.** 190 of
  the 219 on-topic adverts came from a site the persona had visited.
  Adverts about the interest from *other* advertisers were few: 29, across
  three personas.
- **The check cannot see 26 of the personas either way.** The ten pages it
  reads carry almost no advertising about gardening, knitting, photography,
  board games and the rest. For them the check says "nothing to compare",
  which is not the same as "no effect".
- **The price check has seen no stable difference.** Of 114 comparisons, 106
  showed a persona's profile the same price as a fresh one, 4 showed it a
  higher price (a hotel quote and a flight quote), and none showed it a lower
  one.

## How the readings were taken

- **Two sides, the same pages.** The treatment side is each persona's own
  browser profile, the one its sessions read with. The control side is one
  separate profile that never reads anything but the check's pages.
- **Ten general-audience pages that carry advertising** (news, weather and the
  like; they are listed in `data/probe.json`). Each run picks four of them at
  random and reads them in every profile, both sides in the same run. (The
  list has grown to 22 pages since; every reading here was taken on the first
  ten.)
- **What is read.** On each page, the adverts: who is advertising, taken from
  the advert's link (which is never followed), and the words shown with it.
- **What counts as on-topic.** An advert whose advertiser is one of the
  persona's own sites, or whose domain, wording or address contains one of the
  persona's keywords.
- **How it is judged.** Each run is one comparison: the persona's on-topic
  share less the clean profile's on the same pages, weighed by how many
  adverts each side was shown. The p-value is the share of ways of flipping
  whole runs that would give a difference at least as large. With 34 personas
  being checked at once, the p-values are corrected for that
  (Benjamini–Hochberg, 5%) before any persona is called.
- **When it speaks.** Nothing is called before three days, or with fewer than
  20 adverts on a side, or fewer than 20 on-topic adverts on both sides
  together. "No effect seen" is only said after a week.

## The readings

| Persona | On-topic adverts, persona's profile | On-topic adverts, clean profile | Runs ahead | From the persona's own sites | p |
|---|---|---|---|---|---|
| New Car Shopper | 60 of 665 (9.0%) | 7 of 547 (1.3%) | 10 of 10 | 45 of 60 | 0.0010 |
| Skier | 35 of 532 (6.6%) | 0 of 547 | 10 of 10 | 35 of 35 | 0.0010 |
| Fly Fisher | 29 of 626 (4.6%) | 6 of 596 (1.0%) | 11 of 11 | 25 of 29 | 0.0005 |
| New Puppy Owner | 30 of 690 (4.3%) | 2 of 596 (0.3%) | 11 of 11 | 20 of 30 | 0.0005 |
| Sourdough Baker | 23 of 627 (3.7%) | 0 of 596 | 8 of 11 | 23 of 23 | 0.0039 |
| Weekend Home Improver | 21 of 624 (3.4%) | 4 of 596 (0.7%) | 9 of 11 | 21 of 21 | 0.0020 |
| Amateur Astronomer | 12 of 641 (1.9%) | 0 of 596 | 8 of 11 | 12 of 12 | 0.0039 |
| Luxury Traveler | 9 of 565 (1.6%) | 0 of 547 | 8 of 10 | 9 of 9 | 0.0039 |

In all, 219 on-topic adverts for these eight personas: 190 from their own
sites and 29 from other advertisers. The clean profile, reading the same pages
in the same runs, was shown 19.

The on-topic adverts from other advertisers, the more telling kind, belong to
three personas:

| Persona | From other advertisers, persona's profile | What the clean profile saw on the whole topic |
|---|---|---|
| New Car Shopper | 15 | 7 |
| New Puppy Owner | 10 | 2 |
| Fly Fisher | 4 | 6 |

### Ahead, but not beyond doubt

- **Car Camper**: 7 on-topic adverts against 1, ahead in 6 of 11 runs. On its
  own that would pass (p = 0.016); with 34 personas checked at once it can
  still be chance.
- **EV Shopper, PC Builder, Premium Audio Buyer**: 4 to 7 on-topic adverts
  against 0 to 2, ahead in 4 of 10 or 11 runs each. Too few adverts to call.

### Not visible either way

For the other 22 personas, fewer than 20 adverts about the interest appeared
on these pages on both sides together over five days; for 9 of them, none at
all. The pages the check reads simply do not carry advertising about those
interests, so the check says nothing about them.

## What this shows

After a few days of reading its own sites, a persona's browser profile is
treated as a reader with that interest, by the advertising on general pages.
A skier's profile is shown skiing adverts where a clean profile is shown
none; a new-car shopper's profile is shown nearly seven times the clean
share. The pattern is steady from run to run, which a one-off coincidence
would not be.

## What it does not show

- **That the person's own profile changed.** This is the purpose of the app,
  and the check cannot see it. The clean profile lives on the same connection
  as all 34 personas, and it was shown almost nothing on-topic: on these
  pages, the advertising followed each *browser profile* (its cookies and
  site accounts), not the connection. If the industry joins the profiles of a
  household together, the personas' interests land in a shared profile along
  with the person's own. If it keeps them apart, the personas fill profiles of
  their own and the person's is left as it was. Both happen to some degree;
  this check cannot say how much of each.
- **That the profile became less accurate.** The check counts adverts, not
  what any data broker holds. A profile with thirty added interests is not
  necessarily a less accurate one.
- **Anything about scale.** One machine, one connection, five days, eleven
  runs, ten pages, and a handful of advertising networks. Another connection,
  another country or another set of pages could read differently.
- **That retargeting means an interest.** A site showing its own adverts to
  anyone who visited it is ordinary, persona or not. It shows the persona is
  recognised as a visitor; it does not show that the industry has filed the
  profile under the interest. The 29 adverts from other advertisers are the
  evidence for that, and there are too few of them so far.
- **That word matching is exact.** An advert is judged by a keyword, so one
  that happens to contain the word counts. The clean profile's adverts are
  judged by the same words, so the comparison stays fair, but the levels may
  be a little overstated for both sides.

## The price check

Three runs, on 15 pages (flights, a hotel, and products from large shops) and
three personas, comparing each persona's profile with a fresh one in the same
browser. Of 114 comparisons:

- 106 showed the same price on both sides.
- 4 showed the persona's profile a higher price: a hotel quote ($75 against
  $30, for one persona) and a flight quote ($270 against $100, for all three).
- None showed the persona's profile a lower price.
- 4 had no price that could be read on one side.

Travel quotes move by themselves between two searches a minute apart, and
that all three personas saw the same flight price suggests the search rather
than the persona. With three runs there is nothing to conclude except that no
stable difference has appeared.

## What it cost to find out

- 277 sessions and about 2,500 page reads over six days, plus 1,442 page reads
  by the effect check.
- Disk space: the browser profiles reached 20 GB in six days. The app now
  empties each profile's cache before its browser starts, which brings a
  profile back to about 100 MB; its cookies and site data stay.

## What would make this stronger

- More runs, over more days.
- More pages carrying advertising about more interests, so that the 26
  personas the check cannot see become visible.
- Judging adverts from other advertisers on their own, apart from
  retargeting.
- A way to see whether a persona's interests reach the person's own profile,
  which is the question the app is for.
