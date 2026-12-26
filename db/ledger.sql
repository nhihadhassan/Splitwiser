-- FairShare's ledger in Postgres. Safe to run again.
-- Its own schema, because some hosts publish everything in "public" through a web API.
create schema if not exists fairshare;

-- The ledger as it is now. One row; `json` keeps it exactly as it was written.
create table if not exists fairshare.ledger (
  only_row boolean primary key default true check (only_row),
  revision integer not null,
  envelope json not null
);

-- Every change ever saved, in order. Starting from a "start" row and applying
-- the commands after it gives the ledger again.
create table if not exists fairshare.changes (
  revision integer primary key,
  change_id text,
  kind text not null,
  person_id text,
  saved_at bigint not null,
  -- The command that was applied; for "start", the whole ledger.
  detail json not null
);

create or replace function fairshare.keep_history() returns trigger language plpgsql as $$
begin
  raise exception 'The history of changes is never edited.';
end $$;

create or replace trigger keep_history before update or delete or truncate on fairshare.changes
  for each statement execute function fairshare.keep_history();
