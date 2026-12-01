# Prep doc: public property search on Postgres

Plain-language explanation. Technical details: [PUBLIC_SEARCH_POSTGRES_GUIDE.md](./PUBLIC_SEARCH_POSTGRES_GUIDE.md).

---

## 1. What changed, in one paragraph

The client web app shows a list of properties up for auction. Users can search ("flat in andheri"),
filter (city, price, type…), sort (by auction date or price) and scroll page by page. That list used
to come from **Elasticsearch (ES)**, a separate search server that needed a copy of every property.
It now comes from **Postgres**, the database we already have. ES is no longer used for properties:
nothing reads it, nothing writes to it. The app sees the same response as before.

---

## 2. How a search works now

Example: `q=flat andheri`, `city=Mumbai`, `sort=price_asc`.

```
1. API receives the request and checks the parameters
2. Postgres finds properties that are:
     - published
     - have a current auction
     - in Mumbai
     - contain "flat" OR "andheri" in title, address, locality or city
3. Postgres counts the matches (up to 10,000)        → "total"
4. Postgres sorts them by price and takes 21 ids     → 20 for this page, 1 to know there is more
5. Prisma loads those 20 properties                  → the cards
6. API returns the cards, the total and a bookmark (nextCursor) for the next page
```

Before, steps 2–4 ran in ES and Postgres only loaded the rows. If ES had an old copy, the list was
wrong until someone ran a repair script. Now there is no copy, so there is nothing to go stale.

---

## 3. Six ideas you need

### 3.1 Index = the index at the back of a book
Without it, finding "Pune" means reading every page. With it, you jump to the right pages.
- **B-tree** index: "equal to", "greater than", "sorted by" (price, date).
- **GIN** index: "which rows contain this word / value" (search words, amenities).

### 3.2 Search words
Each property's title, address, locality and city are split into words and stored:
```
"3 BHK Flat in Andheri West, Mumbai"  →  3, bhk, flat, in, andheri, west, mumbai
```
That list is the `search_text` column. A search looks words up in it with a GIN index. It is filled
automatically whenever the title or address changes.

### 3.3 Typos
The `pg_trgm` extension compares words by their 3-letter pieces, so "hydrabad" finds "Hyderabad"
and "kotrud" finds "Kothrud". ES never did this. Different names ("Bangalore" vs "Bengaluru") are
not typos and do not match; that needs a synonym list later.

### 3.4 Bookmark paging (cursor)
"Give me 20 rows after this one" instead of "skip 980 rows". Page 50 is as fast as page 1. The API
returns `nextCursor` with each page and the app sends it back for the next page.

### 3.5 Current auction
One property can have several auctions. The card shows one: the valid one (scheduled, open or
closed) that starts latest. "Sort by price" means the price of that auction.

### 3.6 Trigger
A small program inside the database that runs by itself when a table changes. We use two:
- when an auction changes → copy the current auction's id, date and price onto the property;
- when a title or address changes → refresh the property's search words.
No API code has to remember to do this, and it happens in the same save.

---

## 4. The problem we solved

Price and date are on the `auctions` table, but the list shows `properties`. Working out every
property's current auction on each request took **0.5–1 second per page** on 300,000 properties.

ES avoided this because its copy already had the price and date on each property. We did the same
in Postgres: three columns on `properties`, kept correct by the trigger. Result: **a few
milliseconds per page**.

The second problem: counting results for common words ("3 bhk flat") was slow (168 ms) because the
search words were rebuilt for every row while counting. Storing them (`search_text`) fixed it
(about 25 ms, faster than ES at 42 ms).

---

## 5. What is in the code

| Part | What it does |
|---|---|
| Migration `…_public_search_postgres` | current-auction columns, auction trigger, indexes, `pg_trgm` |
| Migration `…_public_search_text_column` | `search_text` column, its trigger and index |
| `publicPropertySearchQuery.ts` | turns the filters into SQL conditions and sort order |
| `publicPropertySearch.dao.ts` | runs the count and page queries, loads the rows |
| `publicPropertyList.service.ts` | the list: paging, choosing the query plan, errors |
| `pairCatalogueBinding.ts` | ignores the new columns when checking an approved property hasn't changed |
| Removed | the ES list code, the ES property index, its sync on publish and `npm run index:properties` |

---

## 6. Tricky cases

1. Several auctions: always the same one the old code would show.
2. All auctions cancelled: the property leaves the list immediately.
3. No start date: shown last, in both date sorts.
4. Equal prices or dates: a second sort key (the property id) keeps paging exact.
5. Rare filters with no results: we count first, and when matches are few we use a query plan that
   does not scan the whole table (1.4 s → 3.5 ms).
6. Strange input (`q=!!!`, very long text, Hindi): cleaned, limited to 10 words, always sent as
   safe parameters.
7. A wrong bookmark: `400 INVALID_CURSOR`.
8. Database too slow: stopped after 3 seconds, `503 SEARCH_UNAVAILABLE`.

---

## 7. Questions you may be asked

**Why raw SQL? We use Prisma.**
Prisma cannot express text search, typo matching or bookmark paging on these values. One query is SQL,
kept in one file, with every value passed as a parameter (no SQL injection). Loading the rows is
normal Prisma.

**Isn't a trigger hidden magic?**
It is the safest place: auctions are saved from three places in the code plus scripts, and a trigger
cannot be forgotten. It runs in the same save, so the list is never out of date. Tested in 16
scenarios plus the HTTP tests.

**Does it slow down saving?**
About 0.3–0.7 ms per auction change, measured. Ingestion saves a few thousand a day.

**Is it as fast as ES?**
Measured on 300,000 properties: equal or faster for every search we tried (table in the guide).
Not yet measured: many users at once and millions of properties.

**Will it scale?**
Finding a page stays fast as data grows (it stops after 20 rows). Counting is the part that grows,
and it stops at 10,000. More users: add read replicas; search already reads from the replica.

**When would we need ES (or a search extension) again?**
For "best match first" ranking, synonyms and stemming, or many live facet counts over millions of
rows. The current list needs none of these.

**What if something goes wrong?**
There is no index to repair: the list reads the same tables the admin writes. If a property is
missing, check that it is `ACTIVE` and has a `current_auction_id`.

---

## 8. Words used

| Word | Meaning |
|---|---|
| ES | Elasticsearch, the search server used before |
| Index | lookup structure that makes a query fast |
| GIN / B-tree | index types: "contains" vs "equal/range/sort" |
| `tsvector` | Postgres's stored list of search words (`search_text`) |
| `pg_trgm` | Postgres add-on for typo matching |
| Cursor / keyset | paging with a bookmark |
| Trigger | database code that runs automatically when a table changes |
| Current auction | the one auction a card shows |
| Migration | SQL file that changes the database structure |
| Replica | read-only copy of the database for heavy reads |
| Drift | `schema.prisma` and the database disagree; Prisma then "fixes" it, sometimes by dropping things |
