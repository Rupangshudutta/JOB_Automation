-- Search copy of the jobs. D1 stays the master, so this table can be dropped and filled again at any time.
create extension if not exists vector;
create table if not exists job_search (
  id text primary key, source text not null, title text not null, company text not null, location text,
  work_mode text not null, in_india boolean not null, international boolean not null,
  skills text[] not null default '{}', experience_min int, posted_at timestamptz,
  opening text not null,                       -- first 1,500 characters: what the vector is made from
  text_hash text not null,                     -- a new vector is made only when this changes
  fts tsvector generated always as (
    setweight(to_tsvector('english', title), 'A') || setweight(to_tsvector('english', opening), 'C')) stored,
  embedding vector(256)
);
create index if not exists job_search_fts on job_search using gin (fts);
alter table job_search enable row level security;   -- no policies: nobody but the server's own key can read it

create or replace function search_jobs(
  q_words text,            -- 'quote | cash | consultant | cpq' (built by the Worker, letters and digits only)
  q_vector vector(256),
  q_india boolean, q_international boolean, q_modes text[], q_not_sources text[], q_since timestamptz,
  q_skills text[], q_limit int default 100
) returns table (id text, title text, company text, skills text[], experience_min int, posted_at timestamptz,
                 excerpt text, meaning real, skills_shared int, fused real)
language sql stable as $$
  with allowed as materialized (          -- 1. the checkboxes, before any ranking
    select j.id, j.fts, 1 - (j.embedding <=> q_vector) as meaning
    from job_search j
    where ((q_india and j.in_india) or (q_international and j.international))
      and j.work_mode = any (q_modes) and j.source <> all (q_not_sources)
      and (q_since is null or j.posted_at is null or j.posted_at >= q_since)
  ),
  words as (                              -- 2. the word list
    select a.id, row_number() over (order by ts_rank_cd(a.fts, to_tsquery('english', q_words)) desc) as pos
    from allowed a where a.fts @@ to_tsquery('english', q_words)
    order by pos limit 200
  ),
  sense as (                              -- 3. the meaning list
    select a.id, row_number() over (order by a.meaning desc) as pos
    from allowed a where a.meaning is not null
    order by pos limit 200
  )
  select j.id, j.title, j.company, j.skills, j.experience_min, j.posted_at, left(j.opening, 280),
         a.meaning::real,                 -- exact for every job, also those found by words only
         (select count(*)::int from unnest(j.skills) s where s = any (q_skills)),
         (coalesce(1.0 / (60 + w.pos), 0) + coalesce(1.0 / (60 + m.pos), 0))::real as fused
  from words w full join sense m using (id)
  join allowed a on a.id = coalesce(w.id, m.id)
  join job_search j on j.id = a.id
  order by fused desc limit q_limit          -- 4. rank fusion; the Worker then gives the score you see
$$;

-- Only the Worker's server key may read or call anything here.
revoke execute on function search_jobs from public;
do $$ begin
  if exists (select from pg_roles where rolname = 'service_role') then
    revoke execute on function search_jobs from anon, authenticated;
    grant execute on function search_jobs to service_role;
    grant select, insert, update, delete on job_search to service_role;
  end if;
end $$;
