# Lead enrichment agent

Turn a list of public company domains into a JSON array of company profiles with source links. Playwright renders pages in Chromium. Qwen2.5-3B-Instruct runs locally through llama.cpp and generates schema-constrained JSON. No paid API or account is required.

[Sample results](output.json) · [Terminal walkthrough](walkthrough.mp4) · [Tests](tests/test_agent.py)

## Quick start

Use Python 3.11 or 3.12. Allow about 4 GB of free disk space for the model, browser and dependencies. An 8 GB RAM machine is recommended. The commands below use a POSIX shell.

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
python -m pip install --only-binary=llama-cpp-python --extra-index-url https://abetlen.github.io/llama-cpp-python/whl/cpu -r requirements.txt
python -m playwright install chromium
cp .env.example .env
python download_model.py
python -m enrich postman.com supabase.com vapi.ai --output runs/leads.json
```

On Windows, use `py -3.12 -m venv .venv`, then `.venv\Scripts\Activate.ps1` and `Copy-Item .env.example .env` in PowerShell. On a Linux host missing browser libraries, use `python -m playwright install --with-deps chromium`. If a CPU wheel is unavailable for your platform, install a C++ compiler and CMake, then run `python -m pip install -r requirements.txt` to compile locally.

The download helper retrieves the [official 4-bit GGUF](https://huggingface.co/Qwen/Qwen2.5-3B-Instruct-GGUF) and checks its SHA-256 before moving it into place. The weights are about 2.1 GB and subject to the model's license. Repeating the command verifies an existing file. A CPU-only run can take several minutes per domain.

### Configuration

Keep real API keys in your environment or a local `.env` file. Leave `.env.example` blank for secrets because it is public. The CLI loads `.env` from the project directory. Shell variables take precedence. The defaults work after the quick start.

| Variable | Purpose |
| --- | --- |
| `MODEL_PATH` | Local GGUF file. Defaults to `models/qwen2.5-3b-instruct-q4_k_m.gguf`. Use `--model PATH` to override. |
| `MODEL_THREADS` | CPU thread count for prompt evaluation and generation. Defaults to 2. Try 1 on a resource-constrained VM. |
| `CHROMIUM_PATH` | Optional executable path for installed Chromium. Leave unset for Playwright's bundled version. |

For a fresh three-company run, use `python -m enrich postman.com supabase.com vapi.ai`. This replaces `output.json`. Set `--output` to preserve the included sample. Use `--max-pages 4` for a shorter crawl. The default is seven URL attempts per domain, with a permitted range of 1–15.

### Replay a crawl

Add `--snapshots runs/pages` to save the rendered text, profile cards and addresses locally. Subsequent runs with the same directory reuse those captures, saving browser work while still running the LLM. Use a fresh directory or omit the option to refresh. A cached run can only use the pages already saved. Treat these files as trusted local data and keep them private.

The [sample](output.json) uses seven previously rendered pages per domain. The recorded development run used a separate recovery and title check on saved pages. The current CLI includes both checks automatically. The original crawls used Playwright and system Chromium. The replay used one model thread. Site changes, browser timing, CPU differences and model versions may affect the results. For privacy and size, the repository excludes raw crawl snapshots and model weights.

```bash
python -m enrich postman.com supabase.com vapi.ai --snapshots runs/pages
```

To recheck founder titles in an existing result, use the saved pages from that run. The audit is idempotent for these title matches. Add `--retry` to run the local model for any missing overview using product snippets alone.

```bash
python -m enrich.audit output.json --snapshots runs/pages --output audited.json
```

## How a record is built

1. **Discover.** The browser starts at the HTTPS homepage. A priority queue ranks company, team, contact, funding announcement, support and pricing links. The queue is reconsidered after every page, so a company page can lead to a founder's post. Only the supplied host and its subdomains are considered for new pages. Fragments, tracking queries and duplicate paths are discarded.
2. **Reduce.** The rendered DOM yields links, mail addresses and LinkedIn profile cards before navigation is stripped. Only selected product snippets, leadership passages, at most 25 email candidates and six profile cards enter the model context. Raw HTML never enters the prompt.
3. **Extract.** A Pydantic schema constrains local decoding. The model gets 450 output tokens within a 4,096-token context. The two overview sentences are validated separately. Invalid output triggers one corrective attempt. If validation still fails, the agent retries a smaller schema with only product evidence and a 190-token output budget. The contact and title checks still use rendered pages. Usage includes every returned completion.
4. **Check.** The agent reconciles addresses against observed same-domain emails and restores missed contacts. A leadership entry needs a name and role terms near each other in a qualifying passage. The agent accepts a personal LinkedIn link only when one unique on-page link matches. A first-name-only card also needs a profile slug that matches the full name after punctuation is removed. It never constructs profile URLs from names. A final check looks for explicit title badges like “Full Name CTO/Co-Founder” on press and team pages. The check also recognizes named executive co-founders in blog bylines.
5. **Save.** Each completed domain is checkpointed by replacing the JSON file atomically. A browser worker has a 110-second wall-clock limit. The parent retains pages already received. A navigation timeout is retried once. A 404 skips that page. A challenge, 403 or 429 stops further crawling for the company. Extraction errors preserve collected contacts. The CLI exits with code 1 after the full batch if any overview is missing.

### Reading the output

Each object includes `domain`, `company_overview`, `target_audience`, `contact_points`, `leadership` and `confidence`. Each accepted person has a `source_url`, and `contact_sources` maps each address to its first observed page. The `sources` list contains successfully parsed pages. Review `warnings` before importing a record.

| Status | Meaning |
| --- | --- |
| `ok` | Valid profile with at least one email and leader, and no warnings. |
| `partial` | At least one usable page, with a missing field, an extraction failure or a warning. |
| `failed` | Invalid domain or no usable pages. The batch continues. |

Confidence is an estimate of completeness. It has no statistical calibration. The output uses the lower of the model's estimate and an evidence cap. The cap starts at 0.50 and adds 0.10 for multiple pages, 0.15 for a contact, 0.15 for a supported leader and 0.10 when all accepted leaders have a linked personal profile. Product-only recovery starts at 0.70 and retains the warnings from the full extraction. Failed extraction scores zero. Local inference incurs $0 in model API fees. Token counts come from llama.cpp. Electricity and hardware costs are excluded.

## Optional LinkedIn search

To search externally for founders who lack profile links, set `TAVILY_API_KEY` in `.env` and run the following command. This sends founder names and company labels to Tavily and may consume search credits. External search charges are separate from the local model usage.

```bash
python -m enrich.search output.json > candidates.json
```

The search keeps only personal LinkedIn results that mention both the full name and company label. Treat them as candidates for manual review. It leaves the source JSON unchanged. Authentication errors and rate limits stop further queries. The test uses a mock transport, and the included sample uses only first-party pages.

### Sample review notes

- **Postman**. The press page lists three co-founders with titles. Two of their profile links could be tied to a name.
- **Supabase**. The full schema failed validation. The smaller retry produced the overview and audience. The executive byline on the Series F announcement supplied one verified leader. The warnings and token counts include the recovery.
- **Vapi**. The site advertised early access to a self-improvement feature. The model inferred how the feature works from limited text. Treat that sentence as unverified and check product availability before relying on it. The pages showed a support address but did not substantiate a leadership title.

The recorded run saved checkpoints after each domain. The recovery command processed a two-record checkpoint while the third domain was running. The final array combines those two audited records with the Vapi record from the completed batch. No company-specific overrides were applied.

## QA and limitations

```bash
python -m unittest discover -s tests -v
```

The offline suite requires Chromium but no model weights. It renders a JavaScript fixture and tests domain validation, ranking, HTTP errors, challenge handling, hallucinated contacts, strict schema validation, retries, and a mixed-success batch. For a live smoke test, run the quick start and compare the names and contacts with their source pages. Site content and inferred wording may change between runs.

Use a trusted list of public domains on a machine with appropriate network isolation. This CLI is not designed as an untrusted URL service. It consults robots.txt for queued pages, skips obvious access walls and never signs in. The crawler favors English URLs and a bounded set of path patterns. A delayed widget, an image-only contact, a different language or a deeper page may be missed. Nearby role terms can still be ambiguous. Summaries and audience descriptions are model inferences and should be reviewed. Missing evidence is represented by empty lists or nulls. The default run makes no external people-search requests.

The walkthrough is a replay of terminal captures with compressed waits and synthetic narration.
