# Scraper: check, stop, start, restart

Run these on the VM. Copy one block at a time.

The scraper is one supervisor (`run.py scrapers`) that starts, for each source enabled in `config/scrapers.yaml`, a **daemon** (finds listings) and a **listener** (fetches each listing and sends it to the API). A source that keeps crashing is stopped on its own; the others keep running. Stopping and starting is safe: the current run continues from its checkpoint, and unfinished work is retried from SQS.

---

## 1. Is it running?

```bash
pgrep -af "run.py"
```

**Running** = `run.py scrapers` plus two lines per enabled source, e.g. `run.py baanknet listener` and `run.py baanknet daemon` (and `run.py c1bankeauction listener` / `daemon` when C1 is on).
**Stopped** = no output.

---

## 2. Check the logs

Live (press `Ctrl+C` to leave — the scraper keeps running):

```bash
tail -f /home/auctra/auctra/auctra-scrapers/logs/scrapers.log
```

Healthy log lines look like:

- `Processing propertyDetailId=... clientRunId=...` — a listing is being fetched
- `Ingestion assets complete ...` — its photos/documents are done
- `Deleting SQS message for cancelled run ...` — leftover from an old run, dropped (normal)

Recent errors only:

```bash
grep -E "ERROR|Traceback" /home/auctra/auctra/auctra-scrapers/logs/scrapers.log | tail -20
```

---

## 3. Confirm it is really working

**a) The run's progress time is recent** (should be within the last few minutes):

```bash
cd /home/auctra/auctra/auctra-scrapers && f=$(ls -t output/*/checkpoints/*.json output/checkpoints/*.json 2>/dev/null | head -1) && echo "$f" && grep -oE '"(status|processingProgressAt|discoveredCount|lastAcceptedBatchSequence)": *[^,}]*' "$f"
```

**b) The API is receiving batches** (`last_batch_ist` recent, `received_count` growing):

```bash
cd /home/auctra/auctra/auctra-api && docker compose exec postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT status, started_at AT TIME ZONE '"'"'Asia/Kolkata'"'"' AS started_ist, last_batch_at AT TIME ZONE '"'"'Asia/Kolkata'"'"' AS last_batch_ist, received_count, valid_count, invalid_count FROM crawl_runs ORDER BY started_at DESC LIMIT 3;"'
```

| `status` | Meaning |
|---|---|
| `RECEIVING` | Run in progress — good |
| `COMPLETED` | Run finished — good; a new run starts afterwards |
| `FAILED` | Run stopped — check the log (section 2) |

---

## 4. Stop

```bash
pkill -TERM -f "run.py"
```

Wait until it has stopped (up to 5 minutes; the listener finishes its current listing first):

```bash
for i in $(seq 60); do pgrep -f "run.py" >/dev/null || break; sleep 5; done; pgrep -af "run.py" || echo "STOPPED"
```

If it still shows processes after that, force it (unfinished work is retried from SQS, nothing is lost):

```bash
pkill -KILL -f "run.py"; sleep 2; pgrep -af "run.py" || echo "STOPPED"
```

---

## 5. Start

Only start when section 1 shows **no output** — never run two copies.

```bash
cd /home/auctra/auctra/auctra-scrapers && mkdir -p logs && nohup .venv/bin/python run.py scrapers >> logs/scrapers.log 2>&1 &
```

Then confirm (should show 3 lines):

```bash
sleep 10; pgrep -af "run.py"
```

---

## 6. Restart (e.g. after `git pull`)

```bash
cd /home/auctra/auctra/auctra-scrapers && git pull && git log --oneline -1
```

Then do **4. Stop**, **5. Start**, and **3. Confirm** in that order.

---

## Notes

- After a restart, the log should show the same `clientRunId` as before — the run resumed, it did not start over.
- `receiveCount=2` on a listing right after a restart is normal: SQS re-delivered the listing that was interrupted.
- This setup does not survive a VM reboot. After a reboot, run section 5.
