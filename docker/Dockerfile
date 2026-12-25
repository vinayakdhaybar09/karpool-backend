# PostgreSQL 18 with PostGIS, for the test database on your own Mac.
# The official postgis/postgis image has no Apple Silicon version, so build it from
# the official postgres image, which does.
FROM postgres:18
RUN apt-get update \
 && apt-get install -y --no-install-recommends postgresql-18-postgis-3 \
 && rm -rf /var/lib/apt/lists/*
