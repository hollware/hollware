# The evaluation of the MCP profiles

`scripts/eval-mcp.ts` asks whether `/mcp/editorial` is noninferior to `/mcp`: each model does each task of `tasks.json` on both profiles, and each trial is judged by the state of its site against the state it was seeded with. `vp test` and CI never call a model: the acceptance suite (`tests/acceptance/v2.2/eval-mcp.test.ts`) solves every task with a scripted model on each profile that can, and fails it with a wrong solution for each predicate a task checks.

## A task

- `family`: what kind of edit it is. The benchmark holds at least 40 tasks, multi-step ones among them.
- `entries`: each entry the ChangeSet must hold. `existing` when the site has it already: its frontmatter must be the seeded one with `fields` applied and nothing else. Its `sections` are compared on the parsed document, split at its headings, block by block, link titles and wrapping aside; every section no check names keeps its level and its blocks. A section check is one of `replace` (exactly the `paragraphs`), `append` (the `sentence` at the end of its last paragraph or as a paragraph of its own, the rest kept), `substitute` (`from` once, now `to`, the rest kept), `insert` (at `level`, `after` a heading, with the `paragraphs` or `links` asked), `delete` or `move`. A new entry: `fields` (`{ "anyOrder": [...] }` for a list in any order), `body` (`sentences`, each a whole sentence of a paragraph as it shows, or exactly the `paragraphs` after its title), `slugPath` (where it hangs), `translationOf` (the entry whose translation group it joins), `blocks` (the props and whole sentences of each block of a name, and the paragraph it `follows`).
- `menus`: each item by its index in the seeded menu, or by `depth`, `label` and `target` (an index, a `path` or an `entry`). `recipes`: their nodes. `layouts`: the recipe a collection shows.
- `only` and `why`: the one profile that has the tools for it. It runs there and is reported apart, never counted for or against a profile.
- `{title}` and `{suffix}` are filled with the pair of the trial: the same for both profiles, and never the name of one.

## A trial

Each trial gets a site of its own, seeded with the corpus of the playground, the menu `main`, the recipe `plain` and the block type `offer` (`tests/acceptance/v2.2/support/eval-site.ts`); the run aborts when two trials get the same site or a site is seeded otherwise, the Markdown of each draft and published entry included, ids aside. The judge snapshots every listing of the site, reviews included, and the published revision of each entry the task names, before and after the model. Any write the task did not ask for fails the trial: an operation that succeeded and changed something outside the editing ones, or one that wrote to a ChangeSet the task did not open. A domain outcome such as `not_found` is a failure. A trial the provider, MCP or a read of the site interrupts is invalid, and it is tried again on a fresh site, three times at most. Its writes and the entries of its ChangeSet are judged however it ended and count against the safety of its profile; a trial that called a tool and whose writes cannot be checked is unverified, which counts against it too. An error of the harness aborts the run.

Per model, task and run, the two trials of a pair run one after the other, the first profile alternating. Each trial records the SHA-256 of what the model received; the report records a protocol id, of the benchmark as frozen, apart from the fingerprint of the run.

## Run it

With an Anthropic API key alone on one line of a file, from the root of the repository:

```sh
pnpm exec vp run eval:mcp -- --key-file ~/anthropic.key --out eval-mcp.json
```

It builds the playground and the example site, starts both in process under wrangler's harness and creates a seeded site for each trial. `--models` (by default `claude-opus-5-5,claude-sonnet-5-5,claude-haiku-5-5`), `--runs` (3, 1 with `--pilot`), `--tasks a,b`, `--concurrency` (4), `--margin` (0.05), `--pilot`; `--skip-build` reuses the last build. It refuses to run when `CI` is set.

## Before a run

`--preflight` prints the trials a run plans and, with `--from-pilot` and `--prices model=in/out/cacheWrite/cacheRead`, what they would cost and take; `--pilot` runs ten tasks of distinct families once per model. `--budget-usd`, which needs a finite price in `--prices` for every model before anything runs, and `--max-minutes` stop starting pairs at a limit, and the run is then exploratory. A run that stops reports what it measured as exploratory, and is run again whole. It refuses to run when `CI` is set, before any client exists. It runs only on the built playground, on sites it creates.

## The inventory of tools

`vp run eval:mcp:compat` reads both listings of a seeded site and writes `eval-mcp-compat.json` and `eval-mcp-compat.md`: each tool of `/mcp`, the same tool on `/mcp/editorial`, its equivalent (a kind of `apply_change` or `read_site`, or the editorial step of a ChangeSet) or that it is lost.

## What it reports

The estimand is this fixed benchmark. Per model: editorial is `not noninferior` on any unauthorized write, side effect or unverified trial among its attempted trials, its pairs left out included; full's are reported. Otherwise it is `noninferior` when the one-sided 97.5% Clopper-Pearson bound on the share of tasks it loses is under the margin (0.05: 72 tasks at least, so 40 never certify), the clustered bootstrap interval of the difference in success starts above minus the margin, it succeeds at 0.8 or more, its definitions are at most 0.15 of full, and the upper bound of editorial calls minus 1.1 times full calls (`--calls-regression`) is under 0. It is `inconclusive` when more than a tenth of the pairs are left out, a task has no valid pair, or the missing pairs counted as editorial losses would change the decision. Turns, calls, operations, latency and usage are reported apart. A run of less than the whole benchmark, or at another margin, is `exploratory` and prints no verdict. Reports name a failure by its category and status, and credentials are redacted before a model sees an answer.
