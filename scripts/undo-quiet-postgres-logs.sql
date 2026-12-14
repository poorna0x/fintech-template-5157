-- Undo the 2026-12-14 log ingest change on postgres and authenticator.
-- Before it: no per-role log_statement (server file value was ddl),
-- and log_lock_waits came from the server file (on).
-- RESET only these two parameters. Do not use RESET ALL.

alter role postgres reset log_statement;
alter role postgres reset log_lock_waits;
alter role authenticator reset log_statement;
alter role authenticator reset log_lock_waits;
