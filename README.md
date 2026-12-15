# kickinDATA

An open metadata index, refreshed every 6 hours, of components that AI coding agents can use: MCP servers, agent skills, plugins, subagents, hooks, slash commands, rule files, CLIs and public APIs. It is a source of [Kickinpon](https://kickinpon.com/), published so anyone can read, reuse or check it. Authors can submit their own components (below).

## Submit your component

Open an issue with the **Submit a component** form: a public GitHub repository and its type (`mcp_server`, `skill`, `plugin`, `subagent`, `hook`, `prompt`, `doc`, `cli`). Anyone can submit; whether the issue author owns the repository is recorded as a fact. No e-mail address is collected. When Kickinpon lists the component, a comment with its link is added to the issue and GitHub notifies you.

One automated check closes a submission, with the rule id, when its text or the repository's name, description or topics contain a term from `config/ban-risk.json` (content that could break GitHub's terms), when it is not a public GitHub repository, or when the repository was already submitted. Nothing else is checked or graded.

## Data

**Facts only.** Every field comes from an official source API or the submission form. No file contents (READMEs, SKILL.md and so on) are stored here, and nothing is ranked or judged.

## What is in `data/`

| File | What |
| --- | --- |
| `data/harvest.json` | The latest harvest (format below) |
| `data/registry/registry-NNN.json` | Every server in the Official MCP Registry (latest version), 5,000 per file, sorted by name, e-mail addresses replaced by `[email]` |
| `data/submissions.json` | Accepted submissions: repo, type, issue number, `by_owner`, time |
| `data/known-repos.txt` | Every GitHub repo any harvest has fetched in full; they are refreshed every run |
| `data/known-registry-names.txt` | Every Official MCP Registry server name any harvest has published |

`harvest.json` fields:

- `fetched_at`, `mode` (`full`: whole Registry read; `incremental`: Registry servers updated after `since`), `refresh` (`all`: facts of every repo fetched again; `new`: only repos not in the previous harvest, the rest carried over)
- `search_hits`: GitHub repos with one of the topics in `config/topics.json` and at least `min_stars` stars
- `registry`: Official MCP Registry servers (latest version) whose GitHub repo has at least `min_stars` stars or whose name is in `known-registry-names.txt`. Install info (`packages`, `remotes`) is kept as the Registry gives it, with e-mail addresses replaced by `[email]` (in every field)
- `repos`: GitHub repo facts by lower-case `owner/repo` (stars, forks, watchers, open issues + PRs, licence SPDX id, dates, archived, fork, topics, latest stable and pre-release). `null` = the repo is gone or not public
- `curated_registry`: latest version and first publication date of the Registry servers in `config/curated.json`
- `submissions`: the accepted submissions; their repos are always in `repos`, whatever their stars
- `apis`: rows of the public-apis category tables, and name, provider, version, dates, link and categories from the APIs.guru directory

## Sources and licences

| Source | How | Licence of the data |
| --- | --- | --- |
| GitHub | Official REST search + GraphQL API | Facts about public repositories; repo descriptions are their owners' one-line text |
| [Official MCP Registry](https://registry.modelcontextprotocol.io/) | Official API `/v0.1`, about one request per second | CC0 |
| [public-apis/public-apis](https://github.com/public-apis/public-apis) | The README's category tables | MIT, Copyright (c) 2022 public-apis |
| [APIs.guru](https://apis.guru/) | Official `/v2/list.json`; API definitions and descriptions are not copied | CC0 directory |

Not affiliated with GitHub, the Official MCP Registry, public-apis or APIs.guru. The code in this repository is MIT (see `LICENSE`).

## How it runs

`.github/workflows/harvest.yml` runs every 6 hours (00:00, 06:00, 12:00, 18:00 UTC): `npm test`, then `node scripts/harvest.ts`, then commits `data/`. The Monday 00:00 run is full (whole Registry, every repo's facts refreshed); the other runs add new items only. A failed run commits nothing and the previous harvest stays. Run it yourself with Node 22.18+ and a GitHub token:

```sh
GITHUB_TOKEN=<token> node scripts/harvest.ts [--full|--refresh|--new]
```

No dependencies. `npm test` runs offline tests against fake APIs.

## Changing what is harvested

- Topics and the star threshold: `config/topics.json`
- Always-fetched curated repos and Registry names: `config/curated.json`
- A repo or Registry name that must stay refreshed: add a line to `data/known-repos.txt` or `data/known-registry-names.txt`

Items here are not listed on Kickinpon automatically: they are tidied and reviewed first, and only then listed. When the shape of `data/harvest.json` changes, `harvestFormat` changes.

## 中文说明

kickinDATA 是 [Kickinpon](https://kickinpon.com/) 的来源之一：每 6 小时从官方接口抓取 agent 可用组件（MCP 服务、技能、插件、子代理、钩子、斜杠命令、规则文件、CLI、公开 API）的元数据，发布在 `data/`。只有事实，没有任何文件全文，不排序、不评判。每天 UTC 0、6、12、18 点自动运行（周一 0 点全量刷新，其余只加新条目）；GitHub 收 100 星以上，官方 MCP Registry 全部收录（`data/registry/`）；这里的条目不会自动进入 Kickinpon：先经过整理和审查，之后才收录。作者可以用 Issue 表单（Submit a component）提交自己的公开 GitHub 仓库，不收邮箱；被 Kickinpon 收录后会在 issue 下留言，GitHub 自动通知作者。自动检查只关闭可能违反 GitHub 条款的提交（`config/ban-risk.json`）、不是公开 GitHub 仓库的提交和重复提交。代码采用 MIT 许可证。
