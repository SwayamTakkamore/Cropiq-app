# 7/12 specimens

25 two-page 7/12 extracts (सातबारा उतारा) for demonstrating the claim flow.
Generate with `python3 scripts/make-712-samples.py --count 25`.

## Format

Follows a real signed extract from the Maharashtra land-records portal:
**Village Form VII** (rights) with the sub-classified area block, khata
holders, assessment, pot kharaba and other rights, then **Village Form XII**
(the crop register) with its sixteen numbered columns. Page size 216 × 345 mm,
as the portal issues.

## What is real

Everything that identifies the land and its holder, read from the Umred
cadastral import for one real parcel:

- village name and census code
- gat / survey number
- area and pot kharaba
- khata number
- **the holder's name as the record holds it for that gat number**

All 25 resolve to a genuine Umred parcel, and all 25 name the person the
record actually lists for it. That consistency is the point: upload the
extract, and the app finds the same ground and the same name the revenue
department has.

Holders were invented in an earlier version, which meant every specimen
contradicted the parcel it named — the gat number resolved to real land held
by someone else entirely. Anything checking the name against the record saw a
mismatch on all 25.

Only individual holders are used. A large share of Umred's parcels belong to
the state, the forest department, a tank, a road or Western Coalfields; those
are genuine records but not farmers, so the generator filters them out.

## What is generated

The cadastral export does not carry these, so they are synthesised from a
fixed seed:

- the crop-register entries on page two
- mutation numbers, tenure class and assessment
- irrigated/dry split

## Handle as real data

These carry real people's names against real land. A 7/12 extract is a public
record — anyone can request one for a survey number, which is why the taluka
is downloadable at all — but that makes them public, not free of consequence.
They are demo fixtures: do not publish them, and do not put them anywhere the
repository's own data-handling rules would not allow the cadastral import to
go.

Every page carries a specimen mark. These are not government documents and
must not be presented as genuine ones.

## Using them

For the name check to pass, the demo account's name must match the holder on
the extract. The generator prints every holder as it runs.

Extraction note: `pdftotext` splits Devanagari conjuncts across glyph runs, so
a holder like `बाळकृष्णा` reads back as `बाळकृ ष्णा`. The name matcher
compares despaced forms as well and scores these ≥0.91 against a 0.80
threshold, so it is handled — but a raw string comparison against the record
will show five of the 25 as differing.
