# Lead enrichment agent

Describe your ideal customer to find matching companies, or turn a list of public company domains into a JSON array of company profiles with source links. Playwright renders pages in Chromium. Qwen2.5-3B-Instruct runs locally through llama.cpp and generates schema-constrained JSON. No paid API or account is required.

[Interactive demo](https://narendrathanda.github.io/lead-enrichment-agent/) · [Workflow](#project-workflow) · [Find leads](#find-companies-with-an-llm) · [FastAPI dashboard](#fastapi-dashboard) · [Sample results](output.json) · [Tests](tests)

On GitHub Pages, use **Find companies** to search by name, domain or keyword. Try `Stripe`, `infosys.com` or `Fintech India`. For an exact company or domain match, the site starts a contact lookup automatically. Select **Find contacts** on any other result. You can paste a public domain even if neither directory lists it.

The [GitHub Pages frontend](https://github.com/NarendraThanda/lead-enrichment-agent/tree/gh-pages) sends public domains to a [Cloudflare Worker](worker/worker.mjs). The Worker checks the homepage and contact page in parallel. It can follow an additional contact route and use [Jina Reader](https://r.jina.ai/) for JavaScript content. The browser can also use Jina Reader independently. A single 9.5-second deadline covers contact lookup after a company matches.

**AI pick** identifies the option selected by IBM Granite 4.0 H Micro through Workers AI. The model gets numbered contact types and email prefixes. Its output must reference an observed entry. Timeouts, invalid choices or rate limits leave the source-backed results available without a recommendation. **Saved** labels earlier observations from the current session or the bundled public sample. Click **Source** to check a published contact. A listing does not guarantee deliverability.

Select rows and export as JSON or CSV. Exports include lookup status, available contacts and source URLs. Wait for the lookup to finish before exporting. Rows you have not checked are marked `not_checked`. The browser keeps results in memory for the session. The Worker caches successful public results for up to one hour.

The browser sends submitted searches to Clearbit Autocomplete and searches the public [YC-OSS directory](https://yc-oss.github.io/api/) in memory. Use public search terms only. Results depend on directory coverage and availability. **Sample profiles** has the three saved enrichment results with contact sources and confidence scores. Follow the [quick start](#quick-start) to crawl new domains and run Qwen locally.

![Relay dashboard with sample results for Postman, Supabase and Vapi](ui/dashboard.png)

## Project workflow

Start with a customer description in **Find leads**, or go straight to **Enrichment** if you already know the domains.

```mermaid
flowchart TD
    A["Describe the ideal customer in the Tailwind dashboard"] --> B["FastAPI validates the search and starts a background job"]
    B --> C["Local Qwen writes two search phrases"]
    C --> D{"Selected source"}
    D -->|Default| E["Search the cached YC directory and apply filters"]
    D -->|Optional| F["Search the web via Tavily"]
    E --> G["Qwen ranks source records by ID"]
    F --> G
    G --> H["Review evidence and select companies"]
    H -->|Export shortlist| I["CSV"]
    H -->|Enrich selected| J["Validate domains and check public DNS"]
    K["Enter known domains"] --> J
    J --> L["Playwright renders each website and discovers subpages"]
    L --> M["Extract relevant text, contacts and profile links"]
    M --> N["Qwen generates a structured company profile"]
    N --> O["Pydantic validates fields and code checks supporting evidence"]
    O --> P["Save each result and update the dashboard"]
    P --> Q["Review sources, warnings and confidence"]
    Q --> R["Export JSON or CSV"]
```

**Example.** Enter `AI voice agents for healthcare` and choose **Find leads**. Review each company's description and source link. Select one company and choose **Enrich selected** to visit its website. If a page is blocked or the site publishes no email, the record shows the available evidence and any warnings. The batch continues with the next domain.

In a live test of this workflow, the search surfaced [Contour](https://trycontour.com/). Enriching it retrieved four pages, found two public email addresses and excluded unsupported leadership claims. The result was marked partial. Website content and rankings can change.

| Step | Implementation |
| --- | --- |
| Input, progress and export | [Tailwind UI](index.html) and [browser logic](ui/public/app.js) |
| Validation, background jobs and saved runs | [FastAPI](enrich/web.py) |
| Query generation, candidate retrieval and ranking | [Discovery](enrich/discover.py) |
| Dynamic browsing and link discovery | [Playwright crawler](enrich/crawl.py) |
| Text selection, Qwen inference and verification | [Extraction](enrich/extract.py), [schemas](enrich/schema.py) and [title checks](enrich/audit.py) |
| Per-domain processing, recovery and checkpoints | [Batch runner](enrich/__main__.py) and [recovery](enrich/recover.py) |

The project runs **Qwen2.5-3B-Instruct (Q4_K_M GGUF)** locally with `llama-cpp-python`. The model has three jobs. It writes search phrases, selects relevant company records and extracts profiles from website text. The directory or web provider supplies the candidate records. Playwright retrieves first-party evidence. Confidence describes profile completeness. It does not predict purchase intent.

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
```

Continue to the [dashboard](#fastapi-dashboard) or run the CLI directly.

```bash
python -m enrich postman.com supabase.com vapi.ai --output runs/leads.json
```

On Windows, use `py -3.12 -m venv .venv`, then `.venv\Scripts\Activate.ps1` and `Copy-Item .env.example .env` in PowerShell. On a Linux host missing browser libraries, use `python -m playwright install --with-deps chromium`. If a CPU wheel is unavailable for your platform, install a C++ compiler and CMake, then run `python -m pip install -r requirements.txt` to compile locally.

The download helper retrieves the [official 4-bit GGUF](https://huggingface.co/Qwen/Qwen2.5-3B-Instruct-GGUF) and checks its SHA-256 before moving it into place. The weights are about 2.1 GB and subject to the model's license. Repeating the command verifies an existing file. A CPU-only run can take several minutes per domain.

## Configuration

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

## FastAPI dashboard

Start Relay from the project root with your virtual environment active.

```bash
python -m uvicorn enrich.web:app --host 127.0.0.1 --port 8090
```

Open [the dashboard](http://127.0.0.1:8090/) or [the API docs](http://127.0.0.1:8090/docs). Once the Python dependencies are installed you can inspect and export the bundled sample without downloading the model. For live enrichment, install Chromium and download the model as shown above, then refresh the page.

1. Paste up to ten public company domains separated by spaces, commas or newlines. Adjust the page limit and choose **Run enrichment**.
2. Watch each domain progress from crawl to extraction. **Stop after current** lets the current company finish and skips pending domains.
3. Open a company to review the summary, audience, warnings, contact and leadership sources. Select rows and export JSON or CSV. With nothing selected the export includes every result in the current view. CSV stores nested fields as JSON strings.
4. Use **Run history** to reopen a batch or return to the sample. The sample reads the repository's `output.json`, so use `--output runs/leads.json` for separate CLI runs.

The server saves each run under `runs/web/`, which Git ignores. The list displays the 50 most recently updated runs. A restart marks unfinished runs as interrupted and preserves completed records. To clear saved runs, stop the server and remove the corresponding JSON files from that directory.

### Find companies with an LLM

Open [Find leads](http://127.0.0.1:8090/#find) and describe the company you want, for example **AI voice agents for healthcare**. Select a result limit and, in directory mode, optionally enter a city or country and require a current hiring flag. Click **Find leads**. No domain list is needed.

1. Qwen2.5-3B-Instruct generates two search phrases from the brief. The dashboard shows both phrases so you can check the interpretation.
2. The default search uses the public [YC company directory via YC-OSS](https://yc-oss.github.io/api/companies/all.json). It fetches the directory on first use and caches it in `runs/web/cache/` for a day. If refresh fails, it uses the last available copy. Your query stays local. Only records marked active or public with a usable domain and source link qualify. This covers a subset of companies, and directory data can be outdated.
3. The app compares the original request and the two generated phrases against descriptions, names, tags and locations. It favors coverage of search terms and gives uncommon words more weight. Qwen reviews up to 12 candidates against the original request and returns a ranked list of IDs. Invalid IDs and duplicates are dropped. Company names, evidence and URLs come from the retrieved records. Match quality can vary, especially for very specific criteria.
4. Review the links and uncheck unwanted companies. **CSV** downloads the selected leads. **Enrich selected** starts the regular seven-page enrichment workflow for those domains to look for public contact details and leadership. The latest search stays in memory until the next search or restart. Enrichment runs are saved separately.

For a wider search, set `TAVILY_API_KEY` in your local `.env`, restart the server and select **Web via Tavily**. This sends Qwen's generated phrases to Tavily and may consume credits. The phrases may contain details from your brief. Directory filters are unavailable in this mode. Web snippets may describe third-party sites. Verify each domain before enrichment.

The same feature is available from FastAPI.

```bash
curl -X POST http://127.0.0.1:8090/api/searches \
  -H 'Content-Type: application/json' -H 'X-Relay-Client: dashboard' \
  -d '{"query":"Fintech startups","location":"India","hiring":false,"limit":5,"source":"directory"}'
```

Use the returned `id` to poll `GET /api/searches/{id}` until the status is `complete` or `failed`. The response includes `queries`, `matches` and model token usage for both steps. Searches and enrichment share one local model. HTTP 409 means another job is using it. A CPU search may take a few minutes.

### Local API

```bash
curl -X POST http://127.0.0.1:8090/api/runs \
  -H 'Content-Type: application/json' -H 'X-Relay-Client: dashboard' \
  -d '{"domains":["postman.com","supabase.com","vapi.ai"],"max_pages":7}'
```

The response is HTTP 202 with an `id`. Poll `GET /api/runs/{id}` for the current stage, batch status and completed results. A completed batch may contain failed domains. Use `POST /api/runs/{id}/stop` with the same client header to request a stop. `GET /api/runs` reports recent runs and model availability. `GET /api/sample` returns the sample profiles.

Use **one Uvicorn worker**. It runs one batch at a time, with HTTP 409 for concurrent starts and 503 for a missing model. This is a single-user app without login. Keep it on localhost or a private, authenticated network. The custom header blocks ordinary cross-site form submissions. It does not authenticate clients. Only submit trusted public domains. Initial DNS checks cannot prevent every redirect or third-party browser request.

### Editing the interface

FastAPI serves the page, JavaScript, font, icons and compiled Tailwind CSS locally. Node.js is needed only to rebuild the stylesheet. With Node.js 22 or newer, run `npm ci` and then `npm run build` after changing `ui/styles.css` or the HTML and JavaScript in `ui/public/`. Commit the generated `ui/public/app.css` alongside your changes. See [asset licenses](ui/licenses) for Inter, Lucide and Simple Icons.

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

The offline suite requires Chromium but no model weights. It renders a JavaScript fixture and tests domain validation, ranking, HTTP errors, challenge handling, hallucinated contacts, strict schema validation, retries, and a mixed-success batch. Dashboard tests cover validation, private DNS responses, concurrency, cancellation, persisted runs and access to static files. For a live smoke test, run the CLI or start a dashboard batch and compare the names and contacts with their source pages. Site content and inferred wording may change between runs.

Use a trusted list of public domains on a machine with appropriate network isolation. This CLI is not designed as an untrusted URL service. It consults robots.txt for queued pages, skips obvious access walls and never signs in. The crawler favors English URLs and a bounded set of path patterns. A delayed widget, an image-only contact, a different language or a deeper page may be missed. Nearby role terms can still be ambiguous. Summaries and audience descriptions are model inferences and should be reviewed. Missing evidence is represented by empty lists or nulls. The default run makes no external people-search requests.
