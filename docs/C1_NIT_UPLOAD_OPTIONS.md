# C1 NIT upload: two options for review

**Decision (21 Oct 2026): Option A, approved by Anusha.** Built in `scrapers/sources/c1_bankeauction/assets.py` and `RecordAssetUploader.store_document_bytes`.

## The problem

Each C1 auction has a "View NIT Documents" link. It is a **zip** holding 1–5 PDFs (sale notice,
newspaper pages, corrigenda). We want those PDFs in Auctra as NOTICE documents.

The C1 code can already:

- download the zip, sending the auction's detail page as `Referer` (`C1Scraper.fetch_notice`);
- open the zip and keep only real PDFs of 25 MB or less (`documents.extract_notice_pdfs`).

What's missing is **uploading those PDFs to Auctra**.

`RecordAssetUploader.upload_record_assets` can't do it as it is, because it assumes:


| Assumption                                           | C1                                         |
| ---------------------------------------------------- | ------------------------------------------ |
| 1 link = 1 file                                      | 1 zip link = several PDFs                  |
| The same headers for every record (`source_headers`) | The Referer is different for every auction |


If we pass the zip link to it today, it downloads the zip without our Referer, gets
`Invalid: Unauthorize Access`, and uploads nothing.

The part that actually stores bytes in Auctra (mint → PUT to S3 → complete) is already in the uploader as
the **private** `_upload_bytes`. Both options reuse it. They differ only in **who does the
glue work**.

---



## Option A: public "store bytes" method; C1 does the glue



### Shared code change (`ingestion/assets/uploader.py`)

Add one public method that wraps the existing private one. Nothing else changes.

```python
def store_document_bytes(
    self,
    data: bytes,
    *,
    record_key: str,
    filename: str,
    mime_type: str = "application/pdf",
    source_url: str | None = None,
) -> StoredAssetRef:
    return self._upload_bytes(
        data,
        asset_kind="DOCUMENT",
        record_key=record_key,
        original_filename=filename,
        mime_type=mime_type,
        source_url=source_url,
    )
```



### C1 code (worker)

```python
def upload_assets(auction, row, *, uploader, scraper, record_key):
    zip_docs = [d for d in auction.documents if d.source_url.endswith(".zip")]
    # upload_record_assets replaces auction.documents, so take the zips out first
    auction.documents = [d for d in auction.documents if d not in zip_docs]

    notices = []
    for doc in zip_docs:
        try:
            bundle = scraper.fetch_notice(doc.source_url, row.product_id)
        except ScrapeError as exc:
            logger.warning("NIT skipped recordKey=%s error=%s", record_key, exc)
            continue
        for f in bundle.files:
            storage = uploader.store_document_bytes(
                f.data, record_key=record_key, filename=f.filename, source_url=doc.source_url
            )
            notices.append(DocumentRef(
                document_type="NOTICE",
                source_url=doc.source_url,
                source_document_id=f"{doc.source_url}#{f.filename}",
                original_filename=f.filename,
                storage_filename=f.filename,
                mime_type="application/pdf",
                storage=storage,
            ))

    auction = uploader.upload_record_assets(auction, record_key=record_key)  # any other files
    auction.documents += notices
    return auction
```



### Pros

- Smallest change to shared code: one new method, and existing behaviour is untouched.
- Easy to read: everything about C1 is in the C1 folder.
- Quickest to ship.



### Cons

- **The glue must be repeated for every new source** that has zips or needs per-record headers. That
is about 40 lines each time, and each copy can end up behaving a bit differently.
- The rule "a failed file is skipped, the auction continues" and its log messages live in C1
instead of next to the same rule in the uploader.
- It's easy to get wrong: the zips must be taken out *before* `upload_record_assets` runs (it replaces
`auction.documents`), and the notices added back afterwards. Forgetting this either loses the
notices or sends the zip link to the default path, which fails.

---



## Option B: optional "resolver" hook in the uploader; C1 only says how to get files

A **resolver** is a small function a source passes in. For each document on the record, the uploader
asks it: "do you want to fetch this one yourself?"

- It returns **None**, meaning "no, download it the normal way". The current path runs.
- It returns **a list of files**, meaning "here are the files". The uploader stores each one and
creates a DocumentRef for each.
- It **raises** `ScrapeError`, meaning "this document failed". The uploader skips that document with a
warning, and the auction continues.



### Shared code change (`ingestion/assets/uploader.py`)

```python
@dataclass(frozen=True)
class FetchedFile:
    filename: str
    data: bytes
    mime_type: str


DocumentResolver = Callable[[DocumentRef], "list[FetchedFile] | None"]


def upload_record_assets(self, auction, *, record_key, snapshot_body=None, resolver=None):
    resolved, normal = self._resolve_documents(auction.documents, record_key, resolver)
    prepared = self._prepare_documents(normal, record_key=record_key)   # unchanged from here
    ...
    auction.documents = uploaded_documents + resolved
    ...


def _resolve_documents(self, documents, record_key, resolver):
    if resolver is None:
        return [], documents                      # BAANKNET: exactly today's behaviour
    resolved, normal = [], []
    for doc in documents:
        try:
            files = resolver(doc)
        except ScrapeError as exc:
            self._logger.warning(
                "Skipping document recordKey=%s url=%s error=%s "
                "(property continues without this file)",
                record_key, redact_url(doc.source_url), exc,
            )
            continue
        if files is None:
            normal.append(doc)
            continue
        for f in files:
            storage = self._upload_bytes(
                f.data,
                asset_kind="DOCUMENT",
                record_key=record_key,
                original_filename=f.filename,
                mime_type=f.mime_type,
                source_url=doc.source_url,
            )
            resolved.append(DocumentRef(
                document_type=doc.document_type,
                source_url=doc.source_url,
                source_document_id=f"{doc.source_document_id}#{f.filename}",
                original_filename=f.filename,
                storage_filename=f.filename,
                mime_type=f.mime_type,
                storage=storage,
            ))
    return resolved, normal
```

Also, `extract_notice_pdfs` moves from `scrapers/sources/c1_bankeauction/documents.py` to shared
`utils/zip_documents.py`, since it has nothing C1-specific in it.

### C1 code (worker)

```python
def nit_resolver(scraper, product_id):
    def resolve(doc):
        if not doc.source_url.endswith(".zip"):
            return None
        bundle = scraper.fetch_notice(doc.source_url, product_id)   # Referer + unzip
        return [FetchedFile(f.filename, f.data, "application/pdf") for f in bundle.files]
    return resolve


auction = uploader.upload_record_assets(
    auction, record_key=record_key, resolver=nit_resolver(scraper, row.product_id)
)
```



### Pros

- **New sources write only "how to get the files"**:
  - plain links need no code;
  - cookie/Referer/token sources need about 5 lines;
  - zip sources use the shared zip helper.
- Storing, size limits, checksum reuse, logging and "skip the file, not the auction" stay in **one
place**, so all sources behave the same.
- **BAANKNET is untouched.** It doesn't pass a resolver, so `_resolve_documents` returns everything
to the existing path.
- No ordering trap in the worker: the uploader puts normal and resolved documents together itself.



### Cons

- A bigger change to shared code (about 60 lines plus tests) that every source depends on, so it
needs a careful review.
- One more concept ("resolver") to understand when reading the uploader.
- Resolved files skip the HEAD/ETag lookup, so a zip is downloaded again on every run. Auctra still
sees the same checksum and **doesn't store it twice**, so only download time is wasted. A small
cache in the C1 resolver (zip link → files) avoids downloading the same zip twice in one run. We
could add ETag-based reuse later if needed.

---



## Same in both options

- An error from Auctra while storing (mint/PUT/complete) is **not** swallowed. The record fails and is
retried, exactly as today.
- A blocked or broken zip skips only the notices. The auction is still sent.
- Each PDF becomes its own NOTICE document. The zip itself is never uploaded.
- Only PDFs of 25 MB or less (Auctra's document limit) are uploaded.



## Side by side


|                                              | Option A              | Option B                                    |
| -------------------------------------------- | --------------------- | ------------------------------------------- |
| Change to shared uploader                    | 1 small public method | Optional `resolver` parameter + helper      |
| Risk to BAANKNET                             | None                  | None (no resolver means the same code path) |
| C1 code                                      | ~40 lines of glue     | ~10-line resolver                           |
| Each future source with zips/special headers | Repeats the glue      | Writes a small resolver                     |
| Where the failure rules live                 | In every source       | In the uploader only                        |
| Effort now                                   | Lower                 | A bit higher                                |


**Recommendation: Option B**, because more sources are planned. Option A is fine if we want C1 out
quickly and are happy to refactor into B when the second source with this need arrives.

## Tests planned (either option)

- A zip with 3 PDFs → 3 NOTICE documents with storage set; the zip link is never uploaded.
- A blocked zip (`Unauthorize Access`) → no notices, the auction still goes through, a warning is logged.
- Option B only: with no resolver, `upload_record_assets` makes exactly the same calls as before
(a regression guard for BAANKNET).

