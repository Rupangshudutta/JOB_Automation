# Search check

Does a change to the search give better results, or only different ones? This runs today's search and the search by words and meaning on two fixed test sets, and prints both.

| File | What it holds |
|---|---|
| `cases.mjs` | The jobs, the searches, and which jobs are right for each search. Set 1 is used to choose the weights, set 2 only to check them |
| `texts.mjs` | The text the model reads for a job and for a search |
| `embed.mjs` | Asks Workers AI for the vectors. Needs a Cloudflare token that may use Workers AI |
| `schema.sql` | The search table and the one search function, for Postgres with pgvector |
| `run.mjs` | Runs both searches and marks them |

GitHub Actions runs it on a pull request that changes this folder. On your own machine, with `psql` and an empty Postgres that has pgvector:

```
node search-check/embed.mjs
node search-check/run.mjs
```

The marks are Claude's own judgement on a small set of jobs, many of them made up. They can show that a change is a bad idea. They cannot prove that the live results are good.
