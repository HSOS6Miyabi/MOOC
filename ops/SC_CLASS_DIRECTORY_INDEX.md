# SmartCourse class directory ordered index

`20261220204701_class_directory_order.sql` adds a single nonunique partial index for the default order of the nondeleted class directory. It does not change authorization, filter matching, response data, counts or pagination.

Run through SQLx; the migration file deliberately contains only one statement and does not open a transaction. If an interrupted concurrent build leaves its exact index behind and the version is not in `_sqlx_migrations`, verify its definition and that no build is active. As a DBA, drop that exact leftover outside a transaction with `DROP INDEX CONCURRENTLY classes_directory_created_id_idx`, and then rerun the same migration. Do not change the ledger manually or drop an unrelated same-name index.
