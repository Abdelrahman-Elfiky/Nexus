# Can Nexus receive personal health data? (from the code, 2027-01-01)

Facts: a customer can add any CSV (`src/csv-ingest.mjs`: up to 2 MB, 50,000 rows, 100 columns, cells cut to 2,000 characters; column names must be plain identifiers). Nothing inspects, classifies or blocks content (no health/PII filter exists anywhere in `src/`). Accepted rows are stored in plain JSON files under `data/sources/` (no application-level encryption) and pending proposals keep the CSV text in the store until decided or expired (24 h). So health data **can** be uploaded, processed and retained if a customer chooses to put it in a CSV.

Where it can travel: only on the customer's phone/server; to Anthropic only when the customer has turned external sharing on and allowed the tier that sends data files (`propose_*` carries the CSV text Claude already holds from the customer's own conversation; `user_source_list` never returns values; the in-app assistant can read values only with the higher tiers).

Therefore "No" is not a defensible flat answer. The portal's honest options are **Yes** or **Other / depends on configuration**. Recommended: "Other / depends on configuration", with the notes: customers upload arbitrary CSVs; the service does not screen content; data is stored unencrypted on the operator's server; health data reaches Anthropic only with the customer's explicit sharing consent.

Implications if you answer Yes (or if reviewers treat it as Yes): expect a stricter review; you would be expected to state safeguards. Safeguards that do not exist today and would be the real fixes: encryption at rest for `data/sources/` and proposal CSV text; an upload notice in the app telling customers not to upload regulated health data (the privacy policy now says so); a retention limit on decided data; a documented deletion path (exists: account deletion). None are implemented; I have not implemented them because they change storage and are beyond this task.

This is a legal declaration: it is yours to make.
