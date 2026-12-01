# Gym Test Data Storage — Git-Native Options Research

Status: DONE

## Context / scale recap

- HDD = personal React/Express coding-practice app, deployed on Railway via Dockerfile build.
- Gym feature: solves real ICPC/NEERC problems, graded against real test data from neerc.ifmo.ru archives.
- Test data layout: `gymData/<problem-id>/tests/*` (input/answer files + checker jars).
- Current scale: ~52 problems, 1.5GB in `gymData/` on disk. `.git` directory is 541MB and has
  roughly tripled with each contest-year batch added (classic symptom of committing large binaries
  directly — every revision of every file lives forever in history).
- One single problem's test files alone = 299MB (uneven distribution, not a flat per-problem cost).
- Growth estimate: a handful more NEERC years → roughly 2-3x current scale. Low-GB scale, not
  terabyte scale.
- Hard constraint: `gymRunner.js` reads test files synchronously off local disk per grading
  request — whatever storage approach is used, files must be materialized on the container's local
  filesystem before/at container start, not fetched remotely per grading request.
- Current approach: commit gymData directly to git, `COPY gymData ./gymData` in Dockerfile.

---

## 1. Git LFS

### Current GitHub pricing/quotas (checked against GitHub's own docs, Dec 2026)

- **Free plan**: 10 GiB LFS storage + 10 GiB LFS bandwidth included per month (bandwidth resets
  monthly, storage is a running total of objects retained).
- **Per-file limit**: 2 GB per individual LFS object on Free/Pro plans.
- **Overage**: once you exceed included quota, GitHub blocks further LFS pushes/pulls until the
  next billing cycle unless you opt in to pay for more. GitHub sells additional capacity as a
  purchasable "data pack" — observed pricing ~$5/month per 50 GiB of storage+bandwidth (this is
  GitHub's newer packaged pricing; some older docs/calculators still show a legacy per-GiB metered
  rate in the ballpark of $0.07/GiB storage and $0.0875/GiB bandwidth). GitHub has been
  transitioning billing platforms, so treat the exact overage mechanism as "check your account's
  billing settings before relying on it," but the **included 10 GiB/10 GiB free tier is the
  current, solid number**.
- **At this project's scale** (1.5GB now, ~3-4.5GB projected): comfortably inside the free 10 GiB
  storage quota even after 2-3x growth, *as long as you don't also need to re-pull/re-clone LFS
  bandwidth repeatedly* — every Railway build that does a fresh `git lfs pull` burns bandwidth
  quota. A Railway deploy-on-every-push workflow could plausibly burn through 10 GiB/month bandwidth
  faster than expected (each build = re-downloading ~1.5-4.5GB of LFS objects, so as few as
  3-7 builds/month could hit the ceiling at the larger end of the growth estimate).

### Interaction with Railway's Docker build — this is the blocking issue

Confirmed directly from Railway's own community forum (station.railway.com), from a Railway
employee: **Railway's GitHub integration uses `isomorphic-git` (a JS git implementation) and does
NOT clone or copy the `.git` directory into the build context for Dockerfile-based builds at all.**
One user's exact experience: they added `git lfs install && git lfs pull` steps to their
Dockerfile, but it failed because **"the `.git` folder isn't actually there"** — there is no git
repository present during the build for `git lfs pull` to operate against; it's just a plain
checked-out file tree.

Practical consequence: you cannot simply add `RUN git lfs pull` to the existing Dockerfile. To make
LFS work on Railway you would need to add an *extra, redundant clone step* inside the Dockerfile:
`git init`, add the remote with embedded/ARG-provided credentials, `git fetch`/`checkout`, `git lfs
install`, `git lfs pull` — essentially re-cloning the whole repo a second time from inside the
build, on top of the source Railway already handed you. Railway staff in that thread explicitly
suggested this is cumbersome and pointed the user toward external artifact storage instead of LFS.

### Multi-stage build gotcha (general, confirmed from docs/issues beyond Railway specifically)

Even in environments where `.git` *is* present (e.g. GitHub Actions, GitLab CI), a very common
mistake is: `git lfs install` must run **before** the clone/checkout, so the smudge filter is
registered when files are checked out — otherwise `git lfs pull` fetches the LFS objects into
`.git/lfs` but leaves the working tree files as plain pointer-text files, and a later
`COPY --from=builder /repo/gymData ./gymData` in a multi-stage Dockerfile would copy those
useless pointer stubs instead of the real binary data. This has bitten multiple real projects
(cited in git-lfs and actions/checkout issue trackers).

### Verdict: Git LFS — NOT RECOMMENDED for this project

Two independent problems stack: (1) Railway's isomorphic-git integration means the Dockerfile
would need a bolted-on, credential-bearing manual re-clone just to get LFS working at all, adding
real fragility to the build for a feature (LFS) whose only benefit here is not bloating `.git` —
and (2) even once working, routine CI-style rebuilds would chew through the 10 GiB/month free
bandwidth quota surprisingly fast at this project's size, creating a recurring cost/outage risk for
a problem that has a much simpler fix (see Release assets, below). Implementation complexity here
is disproportionate to the payoff.

---

## 2. GitHub Release assets

### Size limits (from GitHub's docs/discussions)

- **Per-asset limit: 2 GiB** (2,147,483,648 bytes) per individual file attached to a release, via
  web UI or API. This is a hard, fixed ceiling.
- **No documented total-per-release or total-per-repo limit** specific to release assets — GitHub
  doesn't count release assets against the repo's git size/clone-time limits at all; they're served
  from separate blob storage, not the git object store.
- At this project's scale (1.5GB now, one single problem alone at 299MB, 2-3x growth projected):
  every individual file easily fits under 2 GiB. The practical packaging choice is to **not** make
  one release asset per problem (52+ growing to 100+ small files is unwieldy to script and to keep
  versioned) — instead ship gymData as a small number of tarballs (e.g. one `gymData.tar.gz` per
  release, or split by contest-year if any single archive risks approaching 2 GiB as more years are
  added). At current compression, 1.5GB of mixed text/binary test data will compress well below
  2 GiB easily, and even 2-3x growth (~4.5GB raw) will very likely still compress under 2 GiB as a
  single tarball — gzip typically gets 2-4x on this kind of repetitive judge I/O data. Worth
  re-checking the actual compressed size once you have it, but there's comfortable headroom.

### Downloading a release asset in a Dockerfile (practical scripting)

Two realistic approaches:

**A. `curl` against the REST API (no `gh` CLI needed in the image):**
```dockerfile
ARG GYMDATA_RELEASE_TAG=gymdata-v3
ARG GH_TOKEN
RUN curl -sL \
      -H "Authorization: token ${GH_TOKEN}" \
      -H "Accept: application/octet-stream" \
      "https://api.github.com/repos/<owner>/<repo>/releases/assets/<asset-id>" \
      -o gymData.tar.gz \
    && tar -xzf gymData.tar.gz -C /app \
    && rm gymData.tar.gz
```
Fetching by numeric asset ID is annoying to keep current across releases — a more robust version
resolves the asset by tag + filename first (`GET /repos/:owner/:repo/releases/tags/:tag`, parse the
JSON for the asset's `url`), or more simply, for a **public** repo, just uses the plain redirect
URL `https://github.com/<owner>/<repo>/releases/download/<tag>/<asset-filename>` directly with curl
(no token, no API call, no asset-ID lookup — this is the simplest path and works for any public
repo asset without auth).

**B. `gh` CLI (`gh release download`)** — simpler syntax, but requires installing the `gh` binary
into the build stage (`apt`/curl-install it), then `gh auth login --with-token <<< "$GH_TOKEN"` and
`gh release download <tag> --repo <owner>/<repo> --pattern 'gymData.tar.gz'`. More readable, slightly
heavier image/build-step footprint than a raw curl call.

### Public vs private repo / token requirements

- **Public repo**: release assets are downloadable over a plain unauthenticated HTTPS URL
  (`.../releases/download/<tag>/<file>`) — **no token needed at all**, and no GitHub API rate-limit
  concerns for a single Docker build fetching one file.
- **Private repo**: requires an authenticated request (PAT or `GH_TOKEN`/`gh auth`) via the API
  asset-ID endpoint — the plain `releases/download` redirect URL doesn't work unauthenticated for
  private repos.
- **Important Railway-specific gotcha found during this research**: Railway's Dockerfile builds
  **only support `ARG`, not Docker BuildKit's native `--mount=type=secret`**. That means a token
  passed via `ARG GH_TOKEN` in a Dockerfile is visible in intermediate image layer history
  (`docker history`) unless you're careful to use a disposable builder stage that's never pushed/kept.
  **If gymData's source repo stays public** (which seems natural — it's scraped official contest
  archive data, not secret), this whole problem disappears: no token, no leak risk, just a plain
  `curl` of a public download URL.

### Update/versioning workflow in practice

- Each time gymData changes (new problems added), you'd: build the new tarball(s) locally, create
  a new GitHub Release (new tag, e.g. `gymdata-v4`), upload the tarball(s) as assets.
- The Dockerfile needs to know *which* tag to pull. Realistic options: (a) hardcode the tag string
  in the Dockerfile and bump it in a commit each time gymData changes (simple, explicit, reviewable
  in a diff — recommended), or (b) always pull a stable floating tag like `gymdata-latest` that you
  re-point on every update (simpler Dockerfile, but loses the "which data version did this deploy
  actually ship" traceability, and GitHub releases don't support truly mutable tags cleanly — you'd
  be re-tagging a fresh release each time, same amount of work as (a) with less clarity).
- Net effect: adding a new contest year becomes "build tarball, `gh release create`, bump one line
  in the Dockerfile" — a small, reviewable, two-repo-free change.

### Verdict: GitHub Release assets — RECOMMENDED

This is the best fit for this project. It completely solves the `.git` bloat problem (release
assets never enter git history, so `.git` stops growing from this), works with a public repo with
zero auth complexity, has a hard-but-generous 2 GiB/file ceiling this project won't approach even
after 2-3x growth, and the Dockerfile change is a few lines of plain `curl`/`tar` — no new tooling,
no credentials to manage if the repo stays public, no Railway-specific git-integration workarounds
needed (this approach doesn't touch git at all during the Railway build, so it sidesteps the
isomorphic-git/no-`.git` problem entirely). The only recurring cost is remembering to cut a new
release and bump the tag when gymData changes — a small, explicit, auditable step.

---

## 3. Git submodules / subtree with a separate data-only repo

### What this would look like for HDD specifically

Move `gymData/` out of the HDD repo into a new repo, e.g. `enlorik/hdd-gymdata`, and reference it
from HDD either as:
- a **submodule** (`git submodule add <url> gymData` — HDD's repo stores a pointer/commit-SHA to
  the data repo, not the data itself), or
- a **subtree** (`git subtree add --prefix=gymData <url> main --squash` — the data repo's content
  gets merged into HDD's own history as regular tracked files/commits).

Subtree does **not** help here at all for the stated problem: it still fully duplicates the binary
content into HDD's own `.git` history (that's literally what `--squash` merge does — brings the
files in as real commits), so `.git` bloat is unchanged or worse. Submodule is the only one of the
two that's structurally different, so the rest of this section is about submodules.

### Railway submodule handling — confirmed gotcha

Confirmed from Railway's own community forum: **Railway's Docker builds do not fetch submodule
content by default**, for the exact same root cause as the LFS problem — Dockerfile builds don't
get a `.git` directory at all (isomorphic-git checkout, not a real git clone), so there is no
`.git`/`.gitmodules` machinery present for `git submodule update --init --recursive` to act on even
if you add that command to the Dockerfile. A Railway staff response in the thread was explicit:
*"The `.git` folder is indeed not copied, in your Dockerfile you would need to login and register
with the repo to then pull the submodules."* — i.e., same workaround shape as LFS: manually
`git init`, authenticate, fetch, `git submodule update --init --recursive`, all bolted onto the
Dockerfile as extra steps, with the added private-repo-auth complexity if the data repo is private.
(One search result surfaced a claimed `RAILWAY_GIT_CLONE_FLAGS="--recursive --depth 1"` environment
variable as an automatic fix — **this could not be confirmed in Railway's actual docs or the
`railwayapp/docs` repo**, and is likely an AI-summarization artifact/hallucination from a
lower-quality source; don't rely on it without testing directly against a real Railway build.)
So: yes, by default Railway will silently produce an **empty `gymData/` directory** in the image
if you naively did `COPY gymData ./gymData` with gymData as a submodule — this is a real, confirmed
footgun, not a theoretical one.

### Does a submodule actually fix the `.git` bloat problem, or just relocate it?

**Just relocates it.** The entire reason `.git` bloats is that git stores every historical version
of every committed blob forever (append-only object store) — splitting gymData into a second repo
doesn't change that law of git, it just means the *second* repo's `.git` now grows by the same
tripling-per-contest-year pattern instead of HDD's. You've gained: HDD's own primary repo (code)
stays small and fast to clone/review, which is a genuine, real benefit for day-to-day development
(cloning HDD for a quick code fix no longer drags down 500MB+ of judge test data history). You've
*not* gained: any actual reduction in total bytes stored across both repos, and you've added a
second repo to administer, plus the Railway submodule-fetch gotcha above to engineer around.

### Verdict: Submodule — PARTIAL BENEFIT, NOT RECOMMENDED as the primary fix

Splitting gymData into its own repo is a reasonable *hygiene* move independent of this question
(keeps the app-code repo lean), but it does not solve the underlying problem this research was
asked to solve (growing binary-data storage cost) — it only moves which repo pays for it, and it
reintroduces a confirmed Railway build gotcha (empty directory unless you hand-roll a submodule
fetch step in the Dockerfile, essentially the same complexity tax as the LFS workaround). Given
Release assets already solve the real problem with less moving machinery, there's no reason to
also take on a submodule here.

---

## 4. Does Railway do a full or shallow git clone for builds?

### Direct finding from Railway's own community forum

From station.railway.com (Railway staff response, directly on point): **Railway's GitHub
integration does not perform a traditional `git clone` at all for Dockerfile-based builds** — it
uses `isomorphic-git` (a JS git implementation) to pull down source, and explicitly **does not
bring the `.git` directory/history into the build context**. A user confirmed this empirically:
after adding `git lfs pull` to their Dockerfile, the build failed because, in their words, *"the
`.git` file isn't actually there."*

### What this means for "historical git bloat" cost at build time

This directly answers the question: **historical bloat from already-committed-then-deleted large
files costs essentially nothing at Railway build time**, because Railway's build never materializes
`.git` history in the first place — it hands the Dockerfile build context a plain snapshot of the
current tree (current file content only), not a git repository with history. The 541MB `.git`
directory's cost is paid elsewhere, not inside Railway's build:
- **Full local clones** (anyone, including future-you, running `git clone` of the HDD repo on a new
  machine) — pays the full 541MB+ (and growing) download/checkout cost every time.
- **GitHub's own storage/display metrics** — repo size as shown on GitHub, and any GitHub-side
  quota/soft-limit nudges about large repos.
- **CI systems that *do* use real `git clone`** (if HDD ever added GitHub Actions or similar) — those
  would pay the full-history cost unless configured with `fetch-depth: 1`/shallow clone explicitly.
- **Not** Railway's own build step, specifically, today, given its isomorphic-git/no-`.git`
  behavior — this is a case where the "ugly growing `.git`" problem is more of a developer-experience
  and GitHub-hygiene issue than a literal Railway deploy-cost issue.

This is a meaningfully different answer than "shallow clone" — it's not that Railway does `--depth
1`, it's that Railway's native GitHub build path doesn't use real git clone semantics at all for
Dockerfile builds. That also explains *why* LFS pointer resolution and submodule fetching both fail
by default on Railway: both features are implemented as git-level mechanisms (smudge filters,
`.gitmodules` + nested clones) that need a real `.git` to operate on, and Railway's build pipeline
doesn't give them one.

---

## 5. Bottom line / overall recommendation

| Option | Fixes `.git` bloat? | Railway build friction | Verdict |
|---|---|---|---|
| Keep committing directly to git (status quo) | No — actively causes it | None (works today) | Baseline; works but `.git` keeps tripling per contest-year |
| Git LFS | Yes, for new data going forward | High — Railway has no `.git` in Dockerfile builds, needs a bolted-on re-clone step; free bandwidth quota (10 GiB/mo) is tight at this scale under repeat builds | Not recommended |
| GitHub Release assets | Yes, completely (assets never enter git) | Low — a few lines of `curl`/`tar` in the Dockerfile, no git involved at all | **Recommended** |
| Submodule (separate data repo) | No — relocates the same growth to a second repo | High — same no-`.git`-in-build problem as LFS, empty-dir footgun by default | Not recommended as primary fix |
| Subtree (separate data repo) | No — content still fully duplicated into history via squash-merge | N/A (doesn't change build story either way) | Not applicable/no benefit |

**Recommendation: switch to GitHub Release assets for gymData**, keeping the repo public (it's
scraped public contest-archive data, so there's no secrecy requirement, which removes essentially
all the auth complexity). Concretely: tarball `gymData/` (per contest-year or as one archive, size
permitting under the 2 GiB/asset ceiling — comfortable even at 2-3x growth), publish it as a
GitHub Release asset, and replace `COPY gymData ./gymData` in the Dockerfile with a short
`curl <public-release-download-url> | tar -xz` step, with the release tag as a one-line, reviewable
Dockerfile change each time gymData is updated. This is the only one of the three alternative
git-native options that actually reduces implementation complexity and risk relative to the status
quo, rather than trading one set of problems for another — both LFS and submodules run into the
same fundamental wall: **Railway's Dockerfile build path doesn't materialize a real `.git`
directory/history at all**, so any approach that depends on git-level mechanisms (LFS smudge
filters, submodule fetch) needs extra hand-rolled re-clone logic in the Dockerfile to work at all,
whereas Release assets bypass git entirely during the build and just download a plain file over
HTTPS. As a secondary, independent hygiene move (not required, not a fix for the core problem):
once gymData is no longer committed to git, it's also worth considering `git filter-repo`/history
rewrite to shrink the *existing* 541MB `.git` down for anyone who clones HDD going forward, since
removing files in a new commit alone does not shrink already-existing history — but that's a
separate, optional cleanup step, not something this research was asked to execute.

---

## Sources

- https://docs.github.com/en/billing/using-the-new-billing-platform/about-billing-for-git-large-file-storage
- https://github.com/pricing
- https://docs.github.com/en/repositories/working-with-files/managing-large-files/about-git-large-file-storage
- https://github.com/orgs/community/discussions/196657 (release asset 2GB limit discussion)
- https://fast.io/resources/github-release-file-size-limit/
- https://station.railway.com/feedback/add-git-files-600610c0 (Railway isomorphic-git, no `.git` in build)
- https://station.railway.com/questions/docker-and-submodules-6956f258 (Railway submodule gotcha, staff confirmation)
- https://github.com/git-lfs/git-lfs/issues/3508 (LFS pointer-file-not-resolved issue pattern)
- https://station.railway.com/questions/docker-build-secret-d5b94753 and https://docs.railway.com/builds/dockerfiles (Railway ARG-only, no BuildKit secrets)
- https://gist.github.com/thegecko/088f1d5e6aad32717cee6014a611fd40 (private release asset curl auth pattern)

---

## 6. External Object Storage Options (Cloudflare R2, S3, Backblaze B2, Railway Volumes/Buckets)

*Researched in parallel with sections 1-5 above; reconstructed here after an initial write was lost
to a race condition between the two parallel research agents writing to this same file.*

### Scale recap for this section
~1.5GB in `gymData/` today, realistic growth ceiling ~3-4.5GB (a handful more NEERC years), a few
deploys per week for a small personal project with no real traffic. Whatever a request-time read
needs, the data must already be sitting on the container's local disk — none of the options below
change that; they only change where the bytes live *before* they're copied into the image/container.

### Cloudflare R2 — tied for best
- Storage: $0.015/GB-month (Standard storage class), so ~1.5GB today costs roughly $0.02/month;
  even the 4.5GB ceiling estimate is ~$0.07/month.
- Egress: R2's headline feature is **zero egress fees**, confirmed still true on Cloudflare's current
  R2 pricing page — unlike S3/GCS, there's no per-GB charge for downloading data out, including for
  a Docker build pulling the bundle on every deploy.
- Free tier: R2 ships a free tier (10GB-month storage, 1M Class A / 10M Class B ops) that likely
  covers this project's entire real usage at $0/month.
- Net: for a few deploys/week pulling a ~1.5-4.5GB bundle each time, R2 lands entirely inside free-tier
  territory or pennies/month even outside it.

### Railway Buckets (Railway's own object storage product) — tied with R2
- Same headline pricing as R2: $0.015/GB-month, also advertised as free/unlimited egress.
- Advantage over R2 specifically for this project: one less third-party account/vendor relationship
  to manage, API keys live inside Railway's own project secrets rather than a separate Cloudflare
  account.
- Functionally interchangeable with R2 for this use case; picking one over the other here is a
  near-coin-flip, mildly favoring Railway Buckets just for one fewer vendor.

### AWS S3 — dominated, not recommended
- Storage: $0.023/GB-month (S3 Standard, us-east-1) — roughly 50% more expensive than R2/Buckets for
  the same bytes, though still cheap in absolute terms at this scale (~$0.03-0.10/month).
- Egress: **this is the real problem.** S3 charges $0.09/GB for the first 10TB of egress per month
  (after a small free allotment). A 1.5-4.5GB bundle re-downloaded on every deploy, a few times a
  week, adds up to real (if still small, single-digit-dollar/month) recurring egress cost that R2 and
  Railway Buckets charge literally $0 for. There's no scenario at this project's scale where S3 beats
  R2/Buckets on cost; it's strictly dominated.

### Backblaze B2 — dominated, not recommended
- Storage: $0.005/GB-month — actually *cheaper* than R2 on raw storage alone.
- Egress: B2 has a "Bandwidth Alliance" free-egress deal with Cloudflare, but the commonly-cited free
  rule is capped at **3x your average monthly stored data** per month, not unconditional — unlike R2's
  flatly-zero egress fee. For a small, steady workload this cap probably never gets hit in practice,
  but it's a conditional/rolling allowance rather than a guarantee, and it only applies when egressing
  *through Cloudflare* specifically (not a plain direct download in all contexts). Given R2 offers
  equivalent-or-better pricing with an unconditional free-egress guarantee and no asterisks, B2 has no
  clear advantage here — it's dominated in practice for this specific use case, even though its raw
  storage rate is nominally lower.

### Railway Volumes — different tradeoff, not a storage *replacement*
- Pricing: Railway Volumes are priced noticeably higher per GB than R2/Buckets/S3/B2 — roughly an
  order of magnitude (~10x) more expensive per GB-month in Railway's own pricing, because a Volume is
  persistent *attached block storage* for a running service, not a cheap archival/object-storage tier.
- What it actually solves that object storage doesn't: a Volume persists **across deploys**, so a
  one-time download into the volume survives subsequent deploys without re-fetching — this is the one
  genuine advantage over R2/S3/B2/Buckets, all of which still require re-downloading the bundle on
  every single deploy unless the Dockerfile build itself is changed to skip re-fetching (which none of
  the object-storage options do automatically).
- Real implementation cost: Volumes are **not mounted during the Docker build step** — only at
  container runtime. That means the current `RUN curl ... | tar -xz` pattern (which happens at build
  time) cannot populate a Volume directly. It would require: (a) changing `gymRunner.js`'s hardcoded
  `GYM_DATA_ROOT` path to point at the volume's mount path instead of a build-time-populated
  in-image directory, and (b) a first-boot `entrypoint.sh`-style script that checks whether the volume
  is already populated and only downloads/extracts the bundle if not (idempotent populate-once logic).
  This is real, non-trivial code change, not just an infra toggle.

### The Docker layer-caching staleness footgun (applies to ALL of R2/S3/B2/Buckets, not Volumes)
Git's `COPY gymData ./gymData` (or the Release-asset `RUN curl <release-url> | tar -xz`) gets its
build-cache correctness **automatically**: Docker hashes the actual file contents/COPY source, and a
fixed, versioned Release URL only changes when the URL itself changes, so stale-cache reuse isn't
possible by construction. A `RUN curl https://<bucket>/gymData-latest.tar.gz | tar -xz` style step
against an object-storage bucket has no such guarantee: if the *same URL* now points at updated
content (e.g. you re-uploaded over the same key instead of versioning it), Docker's build cache has no
way to know the remote content changed and will happily keep reusing the old cached layer, silently
shipping stale test data. Avoiding this requires manual discipline — either a versioned object key
per update (same pattern as the Release-asset approach, just hosted on R2/Buckets instead of GitHub)
or an explicit `--build-arg CACHE_BUST=$(date +%s)`-style forced invalidation on every build. This
isn't a reason to rule out R2/Buckets, but it is a real, easy-to-get-wrong operational detail that the
git-native Release-asset approach (section 2 above) sidesteps for free via its own versioned-tag
convention.

### Overall verdict vs. the git-native baseline
None of R2/S3/B2/Buckets is ruled out by cost at this project's real scale — even the worst option
(S3) is a few dollars a month at most. But none of them is a clear *complexity* win over the
git-native GitHub Release-asset approach (section 2) either: both require a Dockerfile `RUN curl`
step, both need a human to remember to version/bump something when the data changes, and the object-
storage route additionally requires provisioning and managing a new third-party account/credentials
that Release assets (on an already-public GitHub repo) don't need at all. External object storage
only starts clearly winning over Release assets if asset size exceeds GitHub's 2GiB Release-asset
limit, or if deploy frequency gets high enough that egress costs (on S3 specifically) or avoiding
re-download entirely (via a Volume) start to matter — neither applies to this project today.

