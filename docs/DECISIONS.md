# Decisions

## Native local services

The uploaded PRD is preserved verbatim. It has a section 5 and no section 5.1. Its packaging row and several phase prompts reference container tooling. The direct project rules override those passages: use native PostgreSQL 16 with PostGIS and Redis 7, with PostgreSQL databases `dispatch` and `dispatch_test` and Redis databases 0 and 1. The user authorized proceeding on the existing PostgreSQL 17.12 and PostGIS 3.5.2 instance. PostgreSQL 16 remains the CI target. The local workspace uses ports 55432 and 56379.
