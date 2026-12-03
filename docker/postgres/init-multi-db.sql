-- ============================================================================
-- Smart LMS — Multi-Database Initialization (smart_lms + gitea_db)
-- Executed automatically by postgres:16-alpine on initial volume creation
-- ============================================================================

SELECT 'CREATE DATABASE smart_lms'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'smart_lms')\gexec

SELECT 'CREATE DATABASE gitea_db'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'gitea_db')\gexec
