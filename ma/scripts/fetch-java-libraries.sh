#!/usr/bin/env bash
# Downloads every Java library CI uses (the CLJS compile, our backend tests and
# the uberjar build) without running anything.
#
# Maven Central answers GitHub's shared machines with "429 Too Many Requests"
# when they download too much, which failed builds on 2026-11-27 and
# 2026-12-09. A pull request can only reuse libraries saved by its own runs (or
# by ma-main, whose release runs build nothing), so every new pull request
# downloads them all. They come from Google's mirror of Maven Central (the same
# files, served from Google Cloud Storage), with waits that outlast a rate
# limit; the checks job then saves them for the pull request's uberjar job.

set -uo pipefail

# Maven Central's libraries from Google's mirror; Clojars stays as deps.edn has it.
mirror='{:mvn/repos {"central" {:url "https://maven-central.storage-download.googleapis.com/maven2/"}}}'

for wait in 30 60 120 stop; do
  clojure -Sdeps "${mirror}" -P -M:cljs &&
    clojure -Sdeps "${mirror}" -P -X:dev:ci:oss:oss-dev:test &&
    clojure -Sdeps "${mirror}" -P -X:drivers:build:build/all &&
    exit 0
  if [ "${wait}" = stop ]; then
    echo "::error::Could not fetch the Java libraries after 4 attempts."
    exit 1
  fi
  echo "::warning::Fetching the Java libraries failed; trying again in ${wait}s."
  sleep "${wait}"
done
