-- Absher (أبشر) — Local PostgreSQL Multi-DB Bootstrap
-- Executed automatically once by the official postgres image when PGDATA is empty.
-- `core_db` is created automatically via POSTGRES_DB in docker-compose.yml.

-- Isolated service databases (DB-per-Service: zero cross-DB foreign keys or SQL joins)
CREATE DATABASE payments_db;
CREATE DATABASE notifications_db;

-- Isolated test databases for Vitest/Supertest suites (safe TRUNCATE ... CASCADE)
CREATE DATABASE core_test;
CREATE DATABASE payments_test;
CREATE DATABASE notifications_test;
