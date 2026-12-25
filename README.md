# kickinDATA

An open metadata index, refreshed every 6 hours, of components that AI coding agents can use: MCP servers, agent skills, plugins, subagents, hooks, slash commands, rule files, CLIs and public APIs. It is a source of [Kickinpon](https://kickinpon.com/), published so anyone can read, reuse or check it. Authors can submit their own components (below).

About Kickinpon, as the site states it (copied from kickinpon.com by a scheduled job):

<!-- kickinpon:about_short -->
Helps agents improve how their users use AI: AI use review, tool library, ready-made workflows.
<!-- /kickinpon:about_short -->

<!-- kickinpon:counts -->
Kickinpon lists 17,000+ components, 7,000+ of them with a prepared card, and 160 ready-made workflows.
<!-- /kickinpon:counts -->

## Submit your component

Open an issue with the **Submit a component** form: a public GitHub repository and its type (`mcp_server`, `skill`, `plugin`, `subagent`, `hook`, `prompt`, `doc`, `cli`). Anyone can submit; whether the issue author owns the repository is recorded as a fact. No e-mail address is collected. When Kickinpon lists the component, a comment with its link is added to the issue and GitHub notifies you.

One automated check (`src/submission.ts`) runs on every submission issue when it is opened, edited or reopened. It closes the issue with a comment that names the rule id in these cases:

| Rule id | When |
| --- | --- |
| a rule id from `config/ban-risk.json` | The issue title or text, or the repository's name, description or topics, contain a term from `config/ban-risk.json` (content that could break GitHub's terms) |
| `not-a-github-repo` | The Repository field is not `owner/repo` or a `github.com` link |
| `unknown-type` | The Type field is not one of the types listed above |
| `not-public` | GitHub's API does not return the repository, or reports it as private or disabled |
| `duplicate` | The repository is already in `data/submissions.json` from another issue |

The check applies no other rule and assigns no grade. An accepted submission is stored in `data/submissions.json` with five fields: `repo`, `type`, `issue` (the issue number), `by_owner` (whether the issue author's login is the repository owner's login) and `submitted_at` (the time of the check). The issue text is not stored. When an edited issue is no longer accepted, its entry is removed from `data/submissions.json`.

## Data

**Facts only.** Every field comes from an official source API or the submission form. No file contents (READMEs, the body of a SKILL.md and so on) are stored here; of a skill file only the `name` and `description` front matter lines are copied (`data/bundles/top-skills.json`). Nothing is ranked or judged: `rank` there is the position in skills.sh's own list.

## What is in `data/`

| File | What |
| --- | --- |
| `data/harvest.json` | The latest harvest (format below) |
| `data/registry/registry-NNN.json` | Every server in the Official MCP Registry (latest version), 5,000 per file, sorted by name, e-mail addresses replaced by `[email]` |
| `data/submissions.json` | Accepted submissions: `repo`, `type`, `issue`, `by_owner`, `submitted_at` |
| `data/known-repos.txt` | Every GitHub repo any harvest has fetched in full. They are in `repos` of every harvest; their facts are fetched again on `full` and `refresh` runs and carried over from the previous harvest on `new` runs |
| `data/bundles/link-lists.json` | Link lists (format `kickindata-link-lists/1`): each repository of the Kickinpon library whose root README links at least 20 GitHub repositories, the commit that was read, and the `owner/repo` names it links (`linked`). No README text is stored. Every linked repository was added to `data/known-repos.txt` on 2026-12-23, so the harvest fetches its facts, whatever its stars. `not_added` lists the linked repositories left out because their name contains a term from `config/ban-risk.json`, with the rule id and the term |
| `data/bundles/top-skills.json` | Frequently installed skills (format `kickindata-top-skills/1`): the first 12,000 skill pages in the order [skills.sh](https://www.skills.sh/) lists them in its two skill sitemap files (most installed first; install counts are not copied), read on 2026-12-23. One entry per skill: `rank` (position in that list), `repo`, `skill` (the skills.sh slug), `skills_sh` (its page), `path`, `commit`, `url` (the `SKILL.md` at that commit), `name` and `description` (the two front matter lines of that file, read as YAML so the value is what the author wrote, e-mail addresses replaced by `[email]`; `front_matter: "not_valid_yaml"` marks the two files whose front matter is not valid YAML, where the lines were read as plain text). `matched_by` says how the file was found: `folder_name`, `frontmatter_name`, `folder_and_name`, `only_skill_in_repo`, `several_paths_shortest` (the same skill sits at several paths; the shortest is given, the rest in `other_paths`). Skills whose file was not found in the repository, or whose repository could not be read, are not listed. `not_added` lists the skills left out because the repository, slug, name or description contains a term from `config/ban-risk.json` |
| `data/known-registry-names.txt` | Every Official MCP Registry server name any harvest has published |
| `data/prices/api-prices.json` | Prices of model APIs copied from two open-licensed public price tables (format below) |

`harvest.json` fields:

- `fetched_at`, `mode` (`full`: whole Registry read; `incremental`: Registry servers updated after `since`), `refresh` (`all`: facts of every repo fetched again; `new`: only repos not in the previous harvest, the rest carried over)
- `search_hits`: GitHub repos with one of the topics in `config/topics.json` and at least `min_stars` stars
- `registry`: Official MCP Registry servers (latest version) whose GitHub repo has at least `min_stars` stars or whose name is in `known-registry-names.txt`. Install info (`packages`, `remotes`) is kept as the Registry gives it, with e-mail addresses replaced by `[email]` (in every field)
- `repos`: GitHub repo facts by lower-case `owner/repo` (stars, forks, watchers, open issues + PRs, licence SPDX id, dates, archived, fork, topics, latest stable and pre-release). `null` = the repo is gone or not public
- `curated_registry`: latest version and first publication date of the Registry servers in `config/curated.json`
- `submissions`: the accepted submissions; their repos are always in `repos`, whatever their stars
- `apis`: rows of the public-apis category tables, and name, provider, version, dates, link and categories from the APIs.guru directory

`data/prices/api-prices.json` fields (format `kickindata-prices/1`):

- `sources`: for each price table its repository, licence, licence link and the date the licence was checked, the commit that was read, the read time, and counts (`entries`, `priced`, `no_price`, `not_a_model`)
- `records`: one per priced entry of a table. `source`, `key` (the entry's own key in the table), `vendor`, `model`, `prices` (each number the entry gives: `item` is where it sits in the entry, `amount`, `currency`, `unit`, and for models.dev overrides the table's own `when` condition), `base_model` (models.dev only, where the entry has one: the maker and the model's own name, copied as it is), `multipliers` (models.dev only, copied as they are), `url` (the source file at the commit that was read), `commit`, `fetched_at`
- Nothing is filtered by vendor or price, ranked or compared. Entries without a price are counted in `sources[].stats.no_price`. When the two tables price the same model differently, both records are there, each with its own link. The tables are community-maintained second-hand data and can differ from a vendor's own page
- A table whose content did not change keeps its previous commit and read time, so the file changes only when a price changes

## Sources and licences

| Source | How | Licence of the data |
| --- | --- | --- |
| GitHub | Official REST search + GraphQL API | Facts about public repositories; repo descriptions are their owners' one-line text |
| [Official MCP Registry](https://registry.modelcontextprotocol.io/) | Official API `/v0.1`, about one request per second | CC0 |
| [public-apis/public-apis](https://github.com/public-apis/public-apis) | The README's category tables | MIT, Copyright (c) 2022 public-apis |
| [skills.sh](https://www.skills.sh/) | The public sitemap files, read once on 2026-12-23 | Its terms describe it as a directory of third-party skills that stay their authors' property under the licences in their repositories; only the list order and page links are used |
| [APIs.guru](https://apis.guru/) | Official `/v2/list.json`; API definitions and descriptions are not copied | CC0 directory |
| [LiteLLM](https://github.com/BerriAI/litellm) price table | `model_prices_and_context_window.json` at the branch head, read from GitHub | MIT, Copyright (c) 2023 Berri AI |
| [models.dev](https://github.com/anomalyco/models.dev) | The `providers/` TOML files at the branch head, read from GitHub by a shallow clone | MIT, Copyright (c) 2025 models.dev |

Not affiliated with GitHub, skills.sh, the Official MCP Registry, public-apis, APIs.guru, LiteLLM or models.dev. Vendor websites are not read for prices: only the two open-licensed tables above (`config/price-sources.json`). The code in this repository is MIT (see `LICENSE`).

## How it runs

`.github/workflows/harvest.yml` runs every 6 hours (00:00, 06:00, 12:00, 18:00 UTC): `npm ci`, `npm test`, then `node scripts/harvest.ts`, then `node scripts/prices.ts` (the price tables; if this step fails, the previous price file stays and the harvest is still committed), then a check that `data/harvest.json` parses, then `npm run check:data` (the e-mail address test, on the files the harvest just wrote), then it commits `data/`. The Monday 00:00 run is `full`: the whole Registry is read and every repo's facts are fetched again. The other scheduled runs are `new`: every topic is searched, the Registry is read for servers updated since two days before the previous harvest, facts are fetched only for repos that are not in the previous harvest, and the facts of the other repos are carried over unchanged until the next `full` or `refresh` run. A manual `refresh` run fetches every repo's facts again and reads the Registry like a `new` run. Without a previous harvest a run is always `full`. A failed step commits nothing and the previous harvest stays. Run it yourself with Node 22.18+ and a GitHub token:

```sh
GITHUB_TOKEN=<token> node scripts/harvest.ts [--full|--refresh|--new]
```

No dependencies. `npm test` runs offline tests against fake APIs. `npm run check:data` runs only the test that looks for e-mail addresses in the files under `data/`.

## Changing what is harvested

- Topics and the star threshold: `config/topics.json`
- Always-fetched curated repos and Registry names: `config/curated.json`
- A repo or Registry name that must stay in every harvest: add a line to `data/known-repos.txt` or `data/known-registry-names.txt`

Items here are not listed on Kickinpon automatically: they are tidied and reviewed first, and only then listed. When the shape of `data/harvest.json` changes, `harvestFormat` changes.

## 中文说明

kickinDATA 是 [Kickinpon](https://kickinpon.com/) 的来源之一：每 6 小时从官方接口抓取 agent 可用组件（MCP 服务、技能、插件、子代理、钩子、斜杠命令、规则文件、CLI、公开 API）的元数据，发布在 `data/`。只有事实，没有任何文件全文，不排序、不评判。每天 UTC 0、6、12、18 点自动运行（周一 0 点全量刷新；其余只抓新仓库的事实，已有仓库的事实沿用上一次的结果）；GitHub 收 100 星以上，官方 MCP Registry 全部收录（`data/registry/`）；这里的条目不会自动进入 Kickinpon：先经过整理和审查，之后才收录。作者可以用 Issue 表单（Submit a component）提交自己的公开 GitHub 仓库，不收邮箱；被 Kickinpon 收录后会在 issue 下留言，GitHub 自动通知作者。自动检查在这几种情况下关闭提交：命中 `config/ban-risk.json` 里的词（可能违反 GitHub 条款的内容）、仓库一栏不是 GitHub 仓库（`not-a-github-repo`）、类型不在列表里（`unknown-type`）、仓库不存在或不公开（`not-public`）、重复提交（`duplicate`）。通过的提交保存五个字段：`repo`、`type`、`issue`、`by_owner`、`submitted_at`。代码采用 MIT 许可证。
